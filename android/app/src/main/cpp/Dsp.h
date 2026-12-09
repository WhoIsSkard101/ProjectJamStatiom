// Small DSP building blocks, all allocation-free once constructed.
#pragma once
#include <algorithm>
#include <cmath>
#include <vector>

namespace pjs {

constexpr float kPi = 3.14159265358979f;

inline float flushDenormal(float x) { return std::fabs(x) < 1e-20f ? 0.f : x; }

/** RBJ biquad, transposed direct form II, stereo. */
struct Biquad {
    float b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    float zL1 = 0, zL2 = 0, zR1 = 0, zR2 = 0;

    void setLowpass(float freq, float q, float sr) { set(freq, q, sr, false); }
    void setHighpass(float freq, float q, float sr) { set(freq, q, sr, true); }

    void set(float freq, float q, float sr, bool high) {
        freq = std::clamp(freq, 10.f, sr * 0.49f);
        const float w = 2.f * kPi * freq / sr;
        const float cw = std::cos(w), sw = std::sin(w);
        const float alpha = sw / (2.f * q);
        const float a0 = 1.f + alpha;
        if (high) {
            b0 = (1.f + cw) / 2.f / a0;
            b1 = -(1.f + cw) / a0;
        } else {
            b0 = (1.f - cw) / 2.f / a0;
            b1 = (1.f - cw) / a0;
        }
        b2 = b0;
        a1 = -2.f * cw / a0;
        a2 = (1.f - alpha) / a0;
    }

    inline void process(float& l, float& r) {
        const float yl = b0 * l + zL1;
        zL1 = flushDenormal(b1 * l - a1 * yl + zL2);
        zL2 = flushDenormal(b2 * l - a2 * yl);
        const float yr = b0 * r + zR1;
        zR1 = flushDenormal(b1 * r - a1 * yr + zR2);
        zR2 = flushDenormal(b2 * r - a2 * yr);
        l = yl;
        r = yr;
    }

    void reset() { zL1 = zL2 = zR1 = zR2 = 0; }
};

/**
 * Pitch shift without a speed change: two read heads sweep a short delay line,
 * crossfaded with complementary Hann windows (same algorithm as the web
 * version's AudioWorklet). Grainy by design; bypassed at ratio 1.
 */
struct PitchShifter {
    std::vector<float> bufL, bufR;
    int size = 0, mask = 0, write = 0, window = 0;
    double phase = 0;

    void init(float sr) {
        window = (int)std::lround(sr * 0.05f);
        size = 1;
        while (size < window * 2 + 4) size <<= 1;
        mask = size - 1;
        bufL.assign(size, 0.f);
        bufR.assign(size, 0.f);
    }

    inline float read(const std::vector<float>& b, double pos) const {
        const int i = (int)std::floor(pos);
        const float frac = (float)(pos - i);
        const float a = b[i & mask];
        const float c = b[(i + 1) & mask];
        return a + (c - a) * frac;
    }

    inline void process(float& l, float& r, float ratio) {
        bufL[write] = l;
        bufR[write] = r;
        if (std::fabs(ratio - 1.f) > 1e-4f) {
            const double p1 = phase;
            const double p2 = std::fmod(phase + 0.5, 1.0);
            const float s1 = std::sin(kPi * (float)p1), s2 = std::sin(kPi * (float)p2);
            const float g1 = s1 * s1, g2 = s2 * s2;
            const double r1 = write - p1 * window - 1 + size;
            const double r2 = write - p2 * window - 1 + size;
            l = read(bufL, r1) * g1 + read(bufL, r2) * g2;
            r = read(bufR, r1) * g1 + read(bufR, r2) * g2;
            phase += (1.0 - ratio) / window;
            phase -= std::floor(phase);
        }
        write = (write + 1) & mask;
    }
};

/** Stereo delay line with a smoothly moving, fractional delay time. */
struct DelayLine {
    std::vector<float> bufL, bufR;
    int size = 0, mask = 0, write = 0;
    float time = 1000.f;   // current delay in frames (slewed)
    float target = 1000.f; // wanted delay in frames

    void init(float sr, float maxSeconds) {
        size = 1;
        while (size < (int)(sr * maxSeconds) + 4) size <<= 1;
        mask = size - 1;
        bufL.assign(size, 0.f);
        bufR.assign(size, 0.f);
    }

    inline void readAt(float& l, float& r) const {
        const float pos = (float)write - time + (float)size;
        const int i = (int)pos;
        const float f = pos - (float)i;
        l = bufL[i & mask] + (bufL[(i + 1) & mask] - bufL[i & mask]) * f;
        r = bufR[i & mask] + (bufR[(i + 1) & mask] - bufR[i & mask]) * f;
    }

    inline void writeAndAdvance(float l, float r) {
        bufL[write] = flushDenormal(l);
        bufR[write] = flushDenormal(r);
        write = (write + 1) & mask;
        time += (target - time) * 0.0005f;
    }

    void clear() {
        std::fill(bufL.begin(), bufL.end(), 0.f);
        std::fill(bufR.begin(), bufR.end(), 0.f);
    }
};

/** One-pole smoother for parameters. */
struct Smoothed {
    float value = 0, target = 0, coeff = 0.002f;
    void snap(float v) { value = target = v; }
    inline float next() {
        value += (target - value) * coeff;
        return value;
    }
};

/** Cubic Hermite interpolation of a sample buffer at a fractional position. */
inline float hermite(const float* d, int frames, double pos) {
    const int i = (int)pos;
    const float t = (float)(pos - i);
    const float xm1 = d[i > 0 ? i - 1 : 0];
    const float x0 = d[i];
    const float x1 = d[i + 1 < frames ? i + 1 : frames - 1];
    const float x2 = d[i + 2 < frames ? i + 2 : frames - 1];
    const float c = (x1 - xm1) * 0.5f;
    const float v = x0 - x1;
    const float w = c + v;
    const float a = w + v + (x2 - x0) * 0.5f;
    const float b = w + a;
    return ((((a * t) - b) * t + c) * t + x0);
}

}  // namespace pjs
