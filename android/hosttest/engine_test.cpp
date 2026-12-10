// Host-side tests for the native engine: drives Engine::onAudioReady directly
// and checks the audio that comes out. Build & run: ./run.sh
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

#include "Engine.h"

using pjs::Engine;

static int failures = 0;
#define CHECK(cond, ...)                                    \
    do {                                                    \
        if (cond) {                                         \
            std::printf("ok   ");                           \
        } else {                                            \
            std::printf("FAIL ");                           \
            failures++;                                     \
        }                                                   \
        std::printf(__VA_ARGS__);                           \
        std::printf("\n");                                  \
    } while (0)

constexpr int SR = 48000;

static std::vector<float> render(Engine& e, double seconds) {
    const int frames = (int)(seconds * SR);
    std::vector<float> out(frames * 2);
    for (int i = 0; i < frames; i += 192) {
        const int n = std::min(192, frames - i);
        e.onAudioReady(nullptr, out.data() + i * 2, n);
    }
    return out;
}

static double rms(const std::vector<float>& v) {
    double s = 0;
    for (float x : v) s += x * x;
    return std::sqrt(s / std::max<size_t>(1, v.size()));
}

static double freqOf(const std::vector<float>& v) {  // left channel zero crossings
    int zc = 0;
    for (size_t i = 2; i < v.size(); i += 2)
        if (v[i - 2] < 0 && v[i] >= 0) zc++;
    return zc / ((v.size() / 2.0) / SR);
}

// Parse "pads":[[playing,pos],...] for one pad.
static void padState(Engine& e, int pad, int& playing, double& pos) {
    std::string s = e.state();
    size_t p = s.find("\"pads\":[") + 8;
    for (int i = 0; i < pad; i++) p = s.find("],[", p) + 2;
    std::sscanf(s.c_str() + p, "[%d,%lf]", &playing, &pos);
}

static void looperState(Engine& e, int& st, int& od, double& pos, double& len, int& layers) {
    std::string s = e.state();
    double rec;
    std::sscanf(s.c_str() + s.find("\"looper\":[") + 10, "%d,%d,%lf,%lf,%d,%lf", &st, &od, &pos, &len, &layers, &rec);
}

static std::vector<float> sine(double hz, double seconds, float amp = 0.5f) {
    std::vector<float> v((size_t)(seconds * SR));
    for (size_t i = 0; i < v.size(); i++) v[i] = amp * (float)std::sin(2 * M_PI * hz * i / SR);
    return v;
}

int main() {
    Engine e;
    CHECK(e.start(), "stream opens");
    e.setMasterVolume(1.f);
    render(e, 0.1);  // let the master volume settle
    CHECK(rms(render(e, 0.1)) == 0, "silent with nothing playing");

    e.loadSample("sine", sine(440, 1.0), {}, SR);
    CHECK(e.hasSample("sine"), "sample registered");
    e.setPadSample(0, "sine");
    e.setPadRange(0, 0, 1.0, false);
    e.setPadKnobs(0, 0.002f, 0.05f, 1.f, 0.f, 0.f, 1.f, 1.f);

    // Tap: one-shot plays out
    e.trigger(0, -1, false);
    auto a = render(e, 0.2);
    CHECK(rms(a) > 0.3, "trigger makes sound (rms %.3f)", rms(a));
    CHECK(std::fabs(freqOf(a) - 440) < 10, "plays at original pitch (%.0f Hz)", freqOf(a));
    int playing;
    double pos;
    padState(e, 0, playing, pos);
    CHECK(playing == 1 && std::fabs(pos - 0.2) < 0.01, "state reports playing at 0.2 s (got %d, %.3f)", playing, pos);
    render(e, 0.9);
    padState(e, 0, playing, pos);
    CHECK(playing == 0, "one-shot stops at the end handle");
    CHECK(rms(render(e, 0.1)) < 1e-6, "silent after the one-shot");

    // Sync by repitch: rate 2 = twice the speed and an octave up
    e.setPadRate(0, 2.0, 0);
    e.trigger(0, -1, false);
    a = render(e, 0.25);
    padState(e, 0, playing, pos);
    CHECK(std::fabs(pos - 0.5) < 0.01, "rate 2 covers 0.5 s of sample in 0.25 s (%.3f)", pos);
    CHECK(std::fabs(freqOf(a) - 880) < 15, "repitch raises pitch with speed (%.0f Hz)", freqOf(a));
    e.stopPad(0, 0.01f);
    render(e, 0.05);

    // Glide: ramps the rate over time
    e.setPadRate(0, 1.0, 0);
    render(e, 0.01);
    e.setPadRate(0, 1.5, 1.0);
    e.setPadRange(0, 0, 1.0, true);
    e.trigger(0, -1, false);
    a = render(e, 0.1);
    double early = freqOf(a);
    render(e, 0.85);
    a = render(e, 0.1);
    double late = freqOf(a);
    CHECK(early < 480 && late > 640, "glide eases from 440 to 660 Hz (%.0f -> %.0f)", early, late);
    e.stopPad(0, 0.01f);
    render(e, 0.05);
    e.setPadRate(0, 1.0, 0);

    // Loop: stays within the loop points
    e.setPadRange(0, 0.2, 0.3, true);
    e.trigger(0, -1, false);
    render(e, 0.55);
    padState(e, 0, playing, pos);
    CHECK(playing == 1 && pos >= 0.2 && pos <= 0.3, "loop keeps playing inside 0.2-0.3 s (pos %.3f)", pos);

    // Loop toggled off live: plays out to the end handle and stops
    e.setPadRange(0, 0.2, 0.3, false);
    render(e, 0.15);
    padState(e, 0, playing, pos);
    CHECK(playing == 0, "loop turned off plays out and stops");

    // Hold release: stop with the release time
    e.setPadRange(0, 0, 1.0, true);
    e.trigger(0, -1, false);
    render(e, 0.1);
    e.stopPad(0, 0.05f);
    a = render(e, 0.03);
    CHECK(rms(a) > 0.01, "release tail is still sounding");
    render(e, 0.021);  // the rest of the 50 ms release
    a = render(e, 0.05);
    CHECK(rms(a) < 1e-6, "silent once the release time has passed");

    // Pitch knob without speed change (pitch shifter)
    e.setPadKnobs(0, 0.002f, 0.05f, 2.f, 0.f, 0.f, 1.f, 1.f);
    e.trigger(0, -1, false);
    render(e, 0.2);
    a = render(e, 0.3);
    padState(e, 0, playing, pos);
    CHECK(std::fabs(freqOf(a) - 880) < 20, "pitch knob +12 st: 880 Hz (%.0f)", freqOf(a));
    CHECK(std::fabs(pos - 0.5) < 0.02, "...without changing speed (pos %.3f)", pos);
    e.stopPad(0, 0.005f);
    render(e, 0.05);

    // Vinyl pitch: speed changes too
    e.setPadKnobs(0, 0.002f, 0.05f, 1.f, 0.f, 0.f, 1.f, 2.f);
    e.trigger(0, -1, false);
    render(e, 0.2);
    padState(e, 0, playing, pos);
    CHECK(std::fabs(pos - 0.4) < 0.02, "vinyl pitch doubles speed (pos %.3f)", pos);
    e.stopPad(0, 0.005f);
    render(e, 0.05);

    // Filter: low-pass knob cuts a high tone
    e.loadSample("hi", sine(8000, 1.0), {}, SR);
    e.setPadSample(1, "hi");
    e.setPadRange(1, 0, 1.0, true);
    e.setPadKnobs(1, 0.002f, 0.05f, 1.f, 0.f, 0.f, 1.f, 1.f);
    e.trigger(1, -1, false);
    double open = rms(render(e, 0.2));
    e.setPadKnobs(1, 0.002f, 0.05f, 1.f, -0.8f, 0.f, 1.f, 1.f);
    render(e, 0.1);
    double cut = rms(render(e, 0.2));
    CHECK(cut < open * 0.1, "low-pass filter cuts 8 kHz (%.3f -> %.4f)", open, cut);
    e.stopPad(1, 0.005f);
    render(e, 0.05);

    // Delay: echoes continue after the sound stops
    e.setPadKnobs(0, 0.002f, 0.01f, 1.f, 0.f, 0.6f, 1.f, 1.f);
    e.setProjectBpm(120);
    e.setPadRange(0, 0, 0.1, false);
    e.trigger(0, -1, false);
    render(e, 0.15);
    a = render(e, 0.4);
    CHECK(rms(a) > 0.02, "delay echoes after the sample ends (rms %.3f)", rms(a));
    e.setPadKnobs(0, 0.002f, 0.05f, 1.f, 0.f, 0.f, 1.f, 1.f);
    render(e, 3.0);  // let echoes die

    // Two pads at once, independently
    e.setPadRange(0, 0, 1.0, true);
    e.trigger(0, -1, false);
    e.trigger(1, -1, false);
    render(e, 0.1);
    int p0, p1;
    padState(e, 0, p0, pos);
    padState(e, 1, p1, pos);
    e.stopPad(1, 0.005f);
    render(e, 0.05);
    padState(e, 1, p1, pos);
    int p0b;
    padState(e, 0, p0b, pos);
    CHECK(p0 == 1 && p0b == 1 && p1 == 0, "stopping pad 2 leaves pad 1 playing");
    e.stopAll();
    render(e, 0.1);
    CHECK(rms(render(e, 0.05)) < 1e-6, "Stop All silences everything");

    // Looper: record 0.5 s of pad 1, close the loop, hear it back
    int st, od, layers;
    double lpos, len;
    e.looperRecordToggle();
    e.trigger(0, -1, false);
    render(e, 0.5);
    e.looperRecordToggle();  // finish -> play
    e.stopPad(0, 0.005f);
    render(e, 0.02);
    looperState(e, st, od, lpos, len, layers);
    CHECK(st == 3 && std::fabs(len - 0.5) < 0.01 && layers == 1, "record then close the loop: playing a 0.5 s take (%d, %.3f)", st, len);
    a = render(e, 0.4);
    CHECK(rms(a) > 0.2, "the take plays back (rms %.3f)", rms(a));
    double takeLevel = rms(render(e, 0.5));

    e.setPadKnobs(1, 0.002f, 0.05f, 1.f, 0.f, 0.f, 1.f, 1.f);  // filter open again
    // Overdub: play pad 2 over one pass, the take gets louder and gains a layer
    e.looperOverdub(true, 0);
    e.trigger(1, -1, false);
    render(e, 0.5);
    e.stopPad(1, 0.005f);
    e.looperOverdub(false, 0);
    render(e, 0.02);
    looperState(e, st, od, lpos, len, layers);
    CHECK(layers == 2 && od == 0, "overdub added a layer (%d)", layers);
    double after = rms(render(e, 0.5));
    CHECK(after > takeLevel * 1.2, "the take now holds both pads (rms %.3f -> %.3f)", takeLevel, after);

    // Save the take as WAV
    const char* path = "/tmp/pjs_host_take.wav";
    CHECK(e.writeTakeWav(path), "take written as WAV");
    FILE* f = std::fopen(path, "rb");
    std::fseek(f, 0, SEEK_END);
    long size = std::ftell(f);
    std::fclose(f);
    CHECK(size == 44 + (long)(0.5 * SR) * 4, "WAV size matches 0.5 s stereo 16-bit (%ld bytes)", size);

    // Play toggle stops; Stop All while looping
    e.looperPlayToggle();
    render(e, 0.02);
    looperState(e, st, od, lpos, len, layers);
    CHECK(st == 2, "play toggles the loop off");
    CHECK(rms(render(e, 0.1)) < 1e-6, "silent when the looper is stopped");

    // Load a take from outside
    e.looperLoadTake(sine(220, 0.25), {});
    render(e, 0.01);
    looperState(e, st, od, lpos, len, layers);
    CHECK(st == 2 && std::fabs(len - 0.25) < 0.001, "loaded take is ready (%.3f s)", len);
    e.looperPlayToggle();
    a = render(e, 0.2);
    CHECK(std::fabs(freqOf(a) - 220) < 10, "loaded take plays (%.0f Hz)", freqOf(a));
    e.looperClear();
    render(e, 0.01);
    looperState(e, st, od, lpos, len, layers);
    CHECK(st == 0, "clear empties the looper");

    // Record again after a loaded take (record buffer is reallocated)
    e.looperRecordToggle();
    e.trigger(0, -1, false);
    render(e, 0.3);
    e.looperRecordToggle();
    e.stopPad(0, 0.005f);
    render(e, 0.02);
    looperState(e, st, od, lpos, len, layers);
    CHECK(st == 3 && std::fabs(len - 0.3) < 0.01, "second recording works (%.3f s)", len);
    e.stopAll();
    render(e, 0.05);

    // Plugins in the chain
    long tape = e.createPlugin("tape-saturator");
    long lofi = e.createPlugin("lofi-crusher");
    CHECK(tape && lofi && !e.createPlugin("nope"), "built-in plugins exist, unknown ones don't");
    e.setPluginParam(tape, 0, 1.0f);
    e.setPluginParam(lofi, 0, 2.0f);
    e.setPluginParam(lofi, 2, 1.0f);
    e.setChain({tape, lofi});
    e.trigger(0, -1, false);
    a = render(e, 0.2);
    bool finite = true;
    for (float x : a) finite = finite && std::isfinite(x);
    CHECK(finite && rms(a) > 0.1, "plugin chain processes the pads (rms %.3f)", rms(a));
    e.setChain({});
    e.destroyPlugin(tape);
    e.destroyPlugin(lofi);
    render(e, 0.02);
    e.state();  // frees retired plugins
    e.stopAll();
    render(e, 0.05);

    // A sample at another rate plays at the right pitch (44.1 kHz file on a 48 kHz engine)
    std::vector<float> s441(44100);
    for (size_t i = 0; i < s441.size(); i++) s441[i] = 0.5f * (float)std::sin(2 * M_PI * 440 * i / 44100.0);
    e.loadSample("s441", std::move(s441), {}, 44100);
    e.setPadSample(2, "s441");
    e.setPadRange(2, 0, 1.0, true);
    e.setPadKnobs(2, 0.002f, 0.05f, 1.f, 0.f, 0.f, 1.f, 1.f);
    e.trigger(2, -1, false);
    a = render(e, 0.3);
    CHECK(std::fabs(freqOf(a) - 440) < 10, "44.1 kHz sample plays at 440 Hz on a 48 kHz engine (%.0f)", freqOf(a));

    // Stereo is kept: a hard-left sample stays on the left, through pitch, filter and delay.
    e.stopAll();
    render(e, 3.0);
    e.loadSample("left", sine(440, 1.0), std::vector<float>(SR, 0.f), SR);
    e.setPadSample(3, "left");
    e.setPadRange(3, 0, 1.0, true);
    e.setPadKnobs(3, 0.002f, 0.05f, 1.5f, -0.3f, 0.5f, 1.f, 1.f);
    e.trigger(3, -1, false);
    a = render(e, 0.5);
    {
        double l = 0, r = 0;
        for (size_t i = 0; i < a.size(); i += 2) { l += a[i] * a[i]; r += a[i + 1] * a[i + 1]; }
        CHECK(l > 1.0 && r < 1e-9, "hard-left sample stays left (L %.1f, R %.2g)", l, r);
    }
    e.stopAll();
    render(e, 3.0);

    std::printf("\n%s (%d failure%s)\n", failures ? "FAILED" : "ALL PASSED", failures, failures == 1 ? "" : "s");
    return failures ? 1 : 0;
}
