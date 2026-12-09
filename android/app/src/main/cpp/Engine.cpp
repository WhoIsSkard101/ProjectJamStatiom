#include "Engine.h"

#include <android/log.h>

#include <cstdio>
#include <cstring>

#define LOG_TAG "PJSAudio"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

namespace pjs {

// ---------------------------------------------------------------------------
// Built-in plugins (same DSP as plugins/tape-saturator.js and lofi-crusher.js)

struct TapeSaturator : Plugin {
    float drive = 0.35f, tone = 0.7f, output = 0.9f, k = 1, norm = 1;
    Biquad lp;
    TapeSaturator() { recompute(); }
    void prepare(float sr) override {
        Plugin::prepare(sr);
        recompute();
    }
    void recompute() {
        k = 1.f + drive * 12.f;
        norm = 1.f / std::tanh(k);
        lp.setLowpass(1500.f * std::pow(20000.f / 1500.f, tone), 0.707f, sampleRate);
    }
    void setParam(int i, float v) override {
        if (i == 0) drive = v;
        else if (i == 1) tone = v;
        else if (i == 2) output = v;
        recompute();
    }
    void process(float& l, float& r) override {
        const float pre = 1.f + drive;
        l = std::tanh(k * std::clamp(l * pre, -1.f, 1.f)) * norm;
        r = std::tanh(k * std::clamp(r * pre, -1.f, 1.f)) * norm;
        lp.process(l, r);
        l *= output;
        r *= output;
    }
};

struct LoFiCrusher : Plugin {
    float bits = 8, dark = 0.4f, mix = 0.5f, half = 128;
    Biquad lp;
    LoFiCrusher() { recompute(); }
    void prepare(float sr) override {
        Plugin::prepare(sr);
        recompute();
    }
    void recompute() {
        half = std::pow(2.f, std::round(bits)) / 2.f;
        lp.setLowpass(18000.f * std::pow(800.f / 18000.f, dark), 0.707f, sampleRate);
    }
    void setParam(int i, float v) override {
        if (i == 0) bits = v;
        else if (i == 1) dark = v;
        else if (i == 2) mix = v;
        recompute();
    }
    void process(float& l, float& r) override {
        float wl = std::round(std::clamp(l, -1.f, 1.f) * half) / half;
        float wr = std::round(std::clamp(r, -1.f, 1.f) * half) / half;
        lp.process(wl, wr);
        l = l * (1.f - mix) + wl * mix;
        r = r * (1.f - mix) + wr * mix;
    }
};

// ---------------------------------------------------------------------------

Engine::Engine() {
    for (int i = 0; i < kPads; i++) {
        padPlaying_[i].store(false);
        padPos_[i].store(-1.f);
        pads_[i].level.snap(1.f);
        pads_[i].delaySend.snap(0.f);
        pads_[i].feedback.snap(0.f);
    }
    masterVol_.snap(0.8f);
}

Engine::~Engine() {
    stop();
    delete take_;
    delete recBuf_;
    for (auto& [h, p] : plugins_) delete p;
}

bool Engine::openStream() {
    oboe::AudioStreamBuilder b;
    b.setDirection(oboe::Direction::Output)
        ->setPerformanceMode(oboe::PerformanceMode::LowLatency)
        ->setSharingMode(oboe::SharingMode::Exclusive)
        ->setFormat(oboe::AudioFormat::Float)
        ->setChannelCount(oboe::ChannelCount::Stereo)
        ->setUsage(oboe::Usage::Game)
        ->setContentType(oboe::ContentType::Music)
        ->setDataCallback(this)
        ->setErrorCallback(this);
    oboe::Result r = b.openStream(stream_);
    if (r != oboe::Result::OK) {
        LOGE("openStream failed: %s", oboe::convertToText(r));
        return false;
    }
    const int sr = stream_->getSampleRate();
    // The audio thread isn't running yet, so (re)sizing its buffers is safe here.
    if (sr != sampleRate_.load() || pads_[0].shifter.size == 0) {
        sampleRate_.store(sr);
        for (auto& p : pads_) {
            p.shifter.init((float)sr);
            p.delayLine.init((float)sr, 2.f);
            p.biquad.reset();
        }
        for (auto& [h, pl] : plugins_) pl->prepare((float)sr);
    }
    stream_->setBufferSizeInFrames(stream_->getFramesPerBurst() * bursts_);
    r = stream_->requestStart();
    LOGI("stream: %d Hz, burst %d, buffer %d, %s, %s", sr, stream_->getFramesPerBurst(),
         stream_->getBufferSizeInFrames(),
         stream_->getSharingMode() == oboe::SharingMode::Exclusive ? "exclusive" : "shared",
         oboe::convertToText(stream_->getAudioApi()));
    return r == oboe::Result::OK;
}

bool Engine::start() {
    std::lock_guard<std::mutex> lock(streamLock_);
    if (stream_) return true;
    return openStream();
}

void Engine::stop() {
    std::lock_guard<std::mutex> lock(streamLock_);
    if (stream_) {
        stream_->stop();
        stream_->close();
        stream_.reset();
    }
}

void Engine::onErrorAfterClose(oboe::AudioStream*, oboe::Result error) {
    // Headphones plugged/unplugged etc.: reopen on the new device.
    LOGI("stream closed: %s, reopening", oboe::convertToText(error));
    std::lock_guard<std::mutex> lock(streamLock_);
    stream_.reset();
    if (error == oboe::Result::ErrorDisconnected) openStream();
}

void Engine::setBufferBursts(int bursts) {
    std::lock_guard<std::mutex> lock(streamLock_);
    bursts_ = std::clamp(bursts, 1, 16);
    if (stream_) stream_->setBufferSizeInFrames(stream_->getFramesPerBurst() * bursts_);
}

std::string Engine::latencyInfo() {
    std::lock_guard<std::mutex> lock(streamLock_);
    if (!stream_) return "{\"running\":false}";
    double ms = -1;
    auto lat = stream_->calculateLatencyMillis();
    if (lat) ms = lat.value();
    const int burst = stream_->getFramesPerBurst();
    const int buf = stream_->getBufferSizeInFrames();
    const int sr = stream_->getSampleRate();
    if (ms < 0) ms = 1000.0 * buf / sr;  // fall back to the buffer length
    char out[320];
    snprintf(out, sizeof out,
             "{\"running\":true,\"api\":\"%s\",\"exclusive\":%s,\"sampleRate\":%d,\"burst\":%d,"
             "\"buffer\":%d,\"latencyMs\":%.1f,\"xruns\":%d}",
             stream_->getAudioApi() == oboe::AudioApi::AAudio ? "AAudio" : "OpenSL ES",
             stream_->getSharingMode() == oboe::SharingMode::Exclusive ? "true" : "false", sr, burst, buf, ms,
             stream_->getXRunCount().value());
    return out;
}

// ---------------------------------------------------------------------------
// UI-thread API

void Engine::send(const Cmd& c) {
    std::lock_guard<std::mutex> lock(sendLock_);
    if (!commands_.push(c)) LOGE("command queue full, dropped command %d", c.type);
}

void Engine::loadSample(const std::string& id, std::vector<float>&& L, std::vector<float>&& R, float sr) {
    if (samples_.count(id)) return;  // samples are immutable once loaded; pads may be playing them
    auto s = std::make_unique<Sample>();
    s->frames = (int)L.size();
    s->L = std::move(L);
    s->R = std::move(R);
    s->sampleRate = sr;
    samples_[id] = std::move(s);
}

bool Engine::hasSample(const std::string& id) { return samples_.count(id) > 0; }

void Engine::setPadSample(int pad, const std::string& id) {
    Cmd c;
    c.type = kSetSample;
    c.pad = pad;
    auto it = samples_.find(id);
    c.ptr = it == samples_.end() ? nullptr : it->second.get();
    send(c);
}

void Engine::trigger(int pad, double offsetSec, bool forceOneShot) {
    Cmd c;
    c.type = kTrigger;
    c.pad = pad;
    c.a = offsetSec;
    c.b = forceOneShot ? 1 : 0;
    send(c);
}

void Engine::stopPad(int pad, float releaseSec) {
    Cmd c;
    c.type = kStop;
    c.pad = pad;
    c.a = releaseSec;
    send(c);
}

void Engine::setPadRange(int pad, double startSec, double endSec, bool loop) {
    Cmd c;
    c.type = kSetRange;
    c.pad = pad;
    c.a = startSec;
    c.b = endSec;
    c.c = loop ? 1 : 0;
    send(c);
}

void Engine::setPadRate(int pad, double target, double rampSec) {
    Cmd c;
    c.type = kSetRate;
    c.pad = pad;
    c.a = target;
    c.b = rampSec;
    send(c);
}

void Engine::setPadKnobs(int pad, float attack, float release, float pitchRatio, float filter, float delay,
                         float level, float vinyl) {
    Cmd c;
    c.type = kSetKnobs;
    c.pad = pad;
    c.a = attack;
    c.b = release;
    c.c = pitchRatio;
    c.d = filter;
    c.e = delay;
    c.f = level;
    c.g = vinyl;
    send(c);
}

void Engine::setProjectBpm(float bpm) {
    Cmd c;
    c.type = kSetBpm;
    c.a = bpm;
    send(c);
}

void Engine::setMasterVolume(float v) {
    Cmd c;
    c.type = kMasterVol;
    c.a = v;
    send(c);
}

void Engine::stopAll() {
    Cmd c;
    c.type = kStopAll;
    send(c);
}

void Engine::looperRecordToggle() {
    // Make sure there is a full-size record buffer before recording starts.
    if (pubLooperState_.load() != 1 && recCapacity_.load() < (int)(kMaxLoopSeconds * sampleRate_.load())) {
        Cmd c;
        c.type = kLoopSetRecBuf;
        c.ptr = new Take((int)(kMaxLoopSeconds * sampleRate_.load()));
        recCapacity_.store(((Take*)c.ptr)->capacity);
        send(c);
    }
    Cmd c;
    c.type = kLoopRec;
    send(c);
}

void Engine::looperPlayToggle() {
    Cmd c;
    c.type = kLoopPlay;
    send(c);
}

void Engine::looperOverdub(bool on, int compFrames) {
    Cmd c;
    c.type = kLoopOverdub;
    c.a = on ? 1 : 0;
    c.b = compFrames;
    send(c);
}

void Engine::looperClear() {
    Cmd c;
    c.type = kLoopClear;
    send(c);
}

void Engine::looperLoadTake(std::vector<float>&& L, std::vector<float>&& R) {
    auto* t = new Take(0);
    t->L = std::move(L);
    t->R = R.empty() ? t->L : std::move(R);
    t->capacity = (int)t->L.size();
    Cmd c;
    c.type = kLoopSetTake;
    c.ptr = t;
    send(c);
}

bool Engine::writeTakeWav(const std::string& path) {
    Take* t = takeView_.load();
    const int frames = pubTakeLen_.load();
    if (!t || frames <= 0) return false;
    FILE* f = fopen(path.c_str(), "wb");
    if (!f) return false;
    const int sr = sampleRate_.load();
    const uint32_t dataSize = (uint32_t)frames * 4;
    auto u32 = [&](uint32_t v) { fwrite(&v, 4, 1, f); };
    auto u16 = [&](uint16_t v) { fwrite(&v, 2, 1, f); };
    fwrite("RIFF", 1, 4, f);
    u32(36 + dataSize);
    fwrite("WAVEfmt ", 1, 8, f);
    u32(16);
    u16(1);
    u16(2);
    u32(sr);
    u32(sr * 4);
    u16(4);
    u16(16);
    fwrite("data", 1, 4, f);
    u32(dataSize);
    std::vector<int16_t> block(4096 * 2);
    for (int i = 0; i < frames; i += 4096) {
        const int n = std::min(4096, frames - i);
        for (int j = 0; j < n; j++) {
            block[j * 2] = (int16_t)(std::clamp(t->L[i + j], -1.f, 1.f) * 32767.f);
            block[j * 2 + 1] = (int16_t)(std::clamp(t->R[i + j], -1.f, 1.f) * 32767.f);
        }
        fwrite(block.data(), 2, n * 2, f);
    }
    fclose(f);
    return true;
}

long Engine::createPlugin(const std::string& type) {
    Plugin* p = nullptr;
    if (type == "tape-saturator") p = new TapeSaturator();
    else if (type == "lofi-crusher") p = new LoFiCrusher();
    if (!p) return 0;
    p->prepare((float)sampleRate_.load());
    const long h = nextPluginHandle_++;
    plugins_[h] = p;
    return h;
}

void Engine::destroyPlugin(long handle) {
    auto it = plugins_.find(handle);
    if (it == plugins_.end()) return;
    // The caller has already taken it out of the chain; the audio thread echoes
    // it back on the retire queue once it's past any use, then it's freed.
    Cmd c;
    c.type = kRetire;
    c.ptr = it->second;
    c.pad = kRetirePlugin;
    plugins_.erase(it);
    send(c);
}

void Engine::setPluginParam(long handle, int index, float value) {
    auto it = plugins_.find(handle);
    if (it == plugins_.end()) return;
    Cmd c;
    c.type = kPluginParam;
    c.ptr = it->second;
    c.pad = index;
    c.a = value;
    send(c);
}

void Engine::setChain(const std::vector<long>& handles) {
    Cmd c;
    c.type = kSetChain;
    int n = 0;
    for (long h : handles) {
        auto it = plugins_.find(h);
        if (it != plugins_.end() && n < kMaxChain) c.chain[n++] = it->second;
    }
    c.pad = n;
    send(c);
}

std::string Engine::state() {
    // Free anything the audio thread has let go of.
    Retired r;
    while (retired_.pop(r)) {
        if (r.kind == kRetireTake) delete (Take*)r.ptr;
        else if (r.kind == kRetirePlugin) delete (Plugin*)r.ptr;
    }
    std::string s = "{\"pads\":[";
    char buf[96];
    for (int i = 0; i < kPads; i++) {
        snprintf(buf, sizeof buf, "%s[%d,%.4f]", i ? "," : "", padPlaying_[i].load() ? 1 : 0, padPos_[i].load());
        s += buf;
    }
    const float sr = (float)sampleRate_.load();
    snprintf(buf, sizeof buf, "],\"looper\":[%d,%d,%.4f,%.4f,%d,%.3f],", pubLooperState_.load(),
             pubOverdub_.load() ? 1 : 0, pubLoopPos_.load() / sr, pubTakeLen_.load() / sr, pubLayers_.load(),
             pubRecLen_.load() / sr);
    s += buf;
    snprintf(buf, sizeof buf, "\"level\":[%.5f,%.5f]}", pubRms_.load(), pubPeak_.load());
    s += buf;
    return s;
}

// ---------------------------------------------------------------------------
// Audio thread

void Engine::retire(int kind, void* ptr) {
    if (!ptr) return;
    Retired r;
    r.kind = kind;
    r.ptr = ptr;
    if (!retired_.push(r)) {
        // Queue full: keep it alive rather than free on the audio thread (a leak beats a glitch).
    }
}

void Engine::releaseVoice(Voice& v, float seconds) {
    if (!v.active) return;
    v.stage = 2;
    v.releaseDec = v.env / std::max(1.f, seconds * (float)sampleRate_.load());
    if (v.releaseDec <= 0) v.releaseDec = 1;
}

void Engine::startVoice(Pad& p, double offsetSec, bool forceOneShot) {
    const Sample* s = p.sample;
    if (!s || s->frames < 2) return;
    // Choke the current voice quickly; the new one goes in the other slot.
    releaseVoice(p.voices[p.cur], 0.004f);
    p.cur ^= 1;
    Voice& v = p.voices[p.cur];
    const double sr = s->sampleRate;
    const double maxF = s->frames - 1;
    double start = std::clamp(p.startSec * sr, 0.0, maxF);
    double end = p.endSec > p.startSec ? std::min(p.endSec * sr, maxF) : maxF;
    if (end - start < 8) end = std::min(maxF, start + 8);
    double offset = offsetSec >= 0 ? std::clamp(offsetSec * sr, 0.0, end - 1) : start;
    v.active = true;
    v.pos = offset;
    v.start = start;
    v.end = end;
    v.loop = p.loop && !forceOneShot;
    v.env = 0;
    v.stage = 0;
    v.attackInc = 1.f / std::max(1.f, std::max(0.002f, p.attack) * (float)sampleRate_.load());
}

void Engine::updateFilter(Pad& p) {
    // Bipolar knob: left sweeps a low-pass down, right sweeps a high-pass up, centre is open.
    const float v = p.filter;
    if (std::fabs(v) < 0.02f) {
        p.filterOn = false;
        return;
    }
    const bool high = v > 0;
    if (high != p.filterHigh || !p.filterOn) {
        p.filterFreq = high ? 20.f : 20000.f;
        p.biquad.reset();
    }
    p.filterOn = true;
    p.filterHigh = high;
    p.filterTarget = high ? 20.f * std::pow(6000.f / 20.f, v) : 20000.f * std::pow(60.f / 20000.f, -v);
}

void Engine::finishRecording(bool play) {
    if (recLen_ < sampleRate_.load() / 20) {  // under 50 ms: nothing worth keeping
        looperState_ = take_ && takeLen_ > 0 ? 2 : 0;
        return;
    }
    std::swap(take_, recBuf_);
    takeLen_ = recLen_;
    takeView_.store(take_);
    recCapacity_.store(recBuf_ ? recBuf_->capacity : 0);
    layers_ = 1;
    loopPos_ = 0;
    looperState_ = play ? 3 : 2;
}

void Engine::handle(const Cmd& c) {
    switch (c.type) {
        case kSetSample: {
            Pad& p = pads_[c.pad];
            p.voices[0].active = p.voices[1].active = false;
            p.sample = (const Sample*)c.ptr;
            break;
        }
        case kTrigger:
            startVoice(pads_[c.pad], c.a, c.b > 0.5);
            break;
        case kStop: {
            Pad& p = pads_[c.pad];
            releaseVoice(p.voices[p.cur], (float)c.a);
            break;
        }
        case kSetRange: {
            Pad& p = pads_[c.pad];
            p.startSec = c.a;
            p.endSec = c.b;
            const bool loop = c.c > 0.5;
            p.loop = loop;
            // Move a playing voice's loop points live, like a DJ controller.
            Voice& v = p.voices[p.cur];
            if (v.active && v.stage != 2 && p.sample) {
                const double sr = p.sample->sampleRate;
                const double maxF = p.sample->frames - 1;
                v.start = std::clamp(p.startSec * sr, 0.0, maxF);
                v.end = p.endSec > p.startSec ? std::min(p.endSec * sr, maxF) : maxF;
                if (v.end - v.start < 8) v.end = std::min(maxF, v.start + 8);
                v.loop = loop;
            }
            break;
        }
        case kSetRate: {
            Pad& p = pads_[c.pad];
            p.rateTarget = c.a;
            const int frames = (int)(c.b * sampleRate_.load());
            if (frames <= 1) {
                p.rate = c.a;
                p.rampLeft = 0;
            } else {
                p.rampLeft = frames;
                p.rateStep = (p.rateTarget - p.rate) / frames;
            }
            break;
        }
        case kSetKnobs: {
            Pad& p = pads_[c.pad];
            p.attack = (float)c.a;
            p.release = (float)c.b;
            p.pitchRatio = (float)c.c;
            p.filter = (float)c.d;
            p.delay = (float)c.e;
            p.level.target = (float)c.f;
            p.vinyl = (float)c.g;
            p.delaySend.target = p.delay * 0.8f;
            p.feedback.target = p.delay > 0 ? 0.2f + p.delay * 0.45f : 0.f;
            updateFilter(p);
            break;
        }
        case kSetBpm:
            projectBpm_ = (float)c.a;
            break;
        case kMasterVol:
            masterVol_.target = (float)c.a;
            break;
        case kStopAll:
            for (auto& p : pads_) releaseVoice(p.voices[p.cur], 0.03f);
            if (looperState_ == 1) finishRecording(false);
            if (looperState_ == 3) looperState_ = 2;
            overdub_ = false;
            break;
        case kLoopSetRecBuf:
            retire(kRetireTake, recBuf_);
            recBuf_ = (Take*)c.ptr;
            break;
        case kLoopRec:
            if (looperState_ == 1) {
                finishRecording(true);
            } else if (recBuf_) {
                overdub_ = false;
                recLen_ = 0;
                looperState_ = 1;  // recording again replaces the take
            }
            break;
        case kLoopPlay:
            if (looperState_ == 1) finishRecording(true);
            else if (looperState_ == 3) {
                looperState_ = 2;
                overdub_ = false;
            } else if (take_ && takeLen_ > 0) {
                loopPos_ = 0;
                looperState_ = 3;
            }
            break;
        case kLoopOverdub:
            overdub_ = c.a > 0.5;
            compFrames_ = (int)c.b;
            overdubCounted_ = false;
            break;
        case kLoopClear:
            if (looperState_ != 1) {
                looperState_ = 0;
                takeLen_ = 0;
                layers_ = 0;
                overdub_ = false;
            }
            break;
        case kLoopSetTake: {
            Take* t = (Take*)c.ptr;
            if (looperState_ == 1) {  // can't swap mid-recording: drop the new take
                retire(kRetireTake, t);
                break;
            }
            retire(kRetireTake, take_);
            take_ = t;
            takeLen_ = t->capacity;
            takeView_.store(take_);
            loopPos_ = 0;
            layers_ = 1;
            overdub_ = false;
            looperState_ = 2;
            break;
        }
        case kSetChain:
            chainLen_ = c.pad;
            for (int i = 0; i < kMaxChain; i++) chain_[i] = (Plugin*)c.chain[i];
            break;
        case kPluginParam:
            ((Plugin*)c.ptr)->setParam(c.pad, (float)c.a);
            break;
        case kRetire:
            retire(c.pad, c.ptr);
            break;
    }
}

void Engine::renderPad(Pad& p, float& outL, float& outR) {
    float l = 0, r = 0;
    if (p.rampLeft > 0) {
        p.rate += p.rateStep;
        if (--p.rampLeft == 0) p.rate = p.rateTarget;
    }
    const Sample* s = p.sample;
    if (s) {
        // Repitch: speed and pitch move together. Also corrects for the file's sample rate.
        const double step = p.rate * p.vinyl * (s->sampleRate / sampleRate_.load());
        for (Voice& v : p.voices) {
            if (!v.active) continue;
            const float gl = hermite(s->L.data(), s->frames, v.pos);
            const float gr = hermite(s->right(), s->frames, v.pos);
            if (v.stage == 0) {
                v.env += v.attackInc;
                if (v.env >= 1.f) {
                    v.env = 1.f;
                    v.stage = 1;
                }
            } else if (v.stage == 2) {
                v.env -= v.releaseDec;
                if (v.env <= 0.f) {
                    v.active = false;
                    continue;
                }
            }
            l += gl * v.env;
            r += gr * v.env;
            v.pos += step;
            if (v.pos >= v.end) {
                if (v.loop) v.pos = v.start + std::fmod(v.pos - v.start, std::max(1.0, v.end - v.start));
                else v.active = false;
            }
        }
    }
    p.shifter.process(l, r, p.pitchRatio);
    if (p.filterOn) p.biquad.process(l, r);
    const float level = p.level.next();
    l *= level;
    r *= level;
    float dl, dr;
    p.delayLine.readAt(dl, dr);
    const float send = p.delaySend.next();
    const float fb = p.feedback.next();
    p.delayLine.writeAndAdvance(l * send + dl * fb, r * send + dr * fb);
    outL += l + dl;
    outR += r + dr;
}

oboe::DataCallbackResult Engine::onAudioReady(oboe::AudioStream* stream, void* audioData, int32_t numFrames) {
    Cmd c;
    while (commands_.pop(c)) handle(c);

    const float sr = (float)sampleRate_.load();
    // Per-block parameter work: filter cutoff glide and delay time (dotted eighth at project BPM).
    const float delayFrames = std::min(1.95f * sr, 0.75f * 60.f / std::max(30.f, projectBpm_) * sr);
    for (auto& p : pads_) {
        p.delayLine.target = delayFrames;
        if (p.filterOn) {
            p.filterFreq += (p.filterTarget - p.filterFreq) * 0.3f;
            if (p.filterHigh) p.biquad.setHighpass(p.filterFreq, 0.9f, sr);
            else p.biquad.setLowpass(p.filterFreq, 0.9f, sr);
        }
    }

    float* out = static_cast<float*>(audioData);
    double sumSq = 0;
    float peak = 0;
    for (int n = 0; n < numFrames; n++) {
        float bl = 0, br = 0;
        for (auto& p : pads_) renderPad(p, bl, br);
        for (int i = 0; i < chainLen_; i++) chain_[i]->process(bl, br);

        float ml = bl, mr = br;
        if (looperState_ == 3 && take_ && takeLen_ > 0) {
            ml += take_->L[loopPos_];
            mr += take_->R[loopPos_];
            if (overdub_) {
                // You hear the loop late by the output latency and play along with it,
                // so the new layer is written that much earlier. Heard on the next pass.
                int w = loopPos_ - compFrames_;
                while (w < 0) w += takeLen_;
                w %= takeLen_;
                take_->L[w] += bl;
                take_->R[w] += br;
                if (!overdubCounted_ && (std::fabs(bl) > 1e-4f || std::fabs(br) > 1e-4f)) {
                    overdubCounted_ = true;
                    layers_++;
                }
            }
            if (++loopPos_ >= takeLen_) loopPos_ = 0;
        } else if (looperState_ == 1 && recBuf_) {
            if (recLen_ < recBuf_->capacity) {
                recBuf_->L[recLen_] = ml;
                recBuf_->R[recLen_] = mr;
                recLen_++;
            } else {
                finishRecording(true);  // hit the maximum loop length
            }
        }

        const float vol = masterVol_.next();
        float ol = std::clamp(ml * vol, -1.f, 1.f);
        float orr = std::clamp(mr * vol, -1.f, 1.f);
        out[n * 2] = ol;
        out[n * 2 + 1] = orr;
        sumSq += 0.5 * (ol * ol + orr * orr);
        peak = std::max(peak, std::max(std::fabs(ol), std::fabs(orr)));
    }

    // Publish state for the UI.
    for (int i = 0; i < kPads; i++) {
        Pad& p = pads_[i];
        const Voice& v = p.voices[p.cur];
        const bool playing = v.active && v.stage != 2;
        padPlaying_[i].store(playing, std::memory_order_relaxed);
        padPos_[i].store(v.active && p.sample ? (float)(v.pos / p.sample->sampleRate) : -1.f,
                         std::memory_order_relaxed);
    }
    pubLooperState_.store(looperState_);
    pubOverdub_.store(overdub_);
    pubLayers_.store(layers_);
    pubTakeLen_.store(takeLen_);
    pubLoopPos_.store(loopPos_);
    pubRecLen_.store(recLen_);
    pubRms_.store((float)std::sqrt(sumSq / std::max(1, numFrames)));
    pubPeak_.store(peak);
    (void)stream;
    return oboe::DataCallbackResult::Continue;
}

}  // namespace pjs
