// Pocket Jam Station native audio engine (Oboe / AAudio).
//
// Threads:
//  - "UI thread": every call from Kotlin (the WebView's JavaBridge thread).
//    It may allocate; it talks to the audio thread only through commands.
//  - Audio thread: Oboe's data callback. Never allocates, locks or frees.
//    Pointers it lets go of are sent back on the retire queue and freed by
//    the UI thread.
//
// Signal flow (same as the web version):
//   pad voices -> pitch shifter -> filter -> level [+ delay] -> pad bus
//   pad bus -> plugin chain -> (overdub tap) -> mix bus <- looper playback
//   mix bus (record tap) -> master volume -> output (level meter)
#pragma once

#include <oboe/Oboe.h>

#include <atomic>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "Dsp.h"
#include "SpscQueue.h"

namespace pjs {

constexpr int kPads = 8;
constexpr int kMaxChain = 8;
constexpr float kMaxLoopSeconds = 120.f;

struct Sample {
    std::vector<float> L, R;  // R empty for mono
    int frames = 0;
    float sampleRate = 48000.f;
    const float* right() const { return R.empty() ? L.data() : R.data(); }
};

struct Take {
    std::vector<float> L, R;
    int capacity = 0;
    explicit Take(int frames) : L(frames, 0.f), R(frames, 0.f), capacity(frames) {}
};

/** Built-in plugins, ported from the web versions in /plugins. */
struct Plugin {
    virtual ~Plugin() = default;
    virtual void setParam(int index, float value) = 0;
    virtual void process(float& l, float& r) = 0;
    virtual void prepare(float sr) { sampleRate = sr; }
    float sampleRate = 48000.f;
};

class Engine : public oboe::AudioStreamDataCallback, public oboe::AudioStreamErrorCallback {
public:
    Engine();
    ~Engine() override;

    // Stream lifecycle
    bool start();
    void stop();
    void setBufferBursts(int bursts);
    int sampleRate() const { return sampleRate_.load(); }
    std::string latencyInfo();

    // Samples
    void loadSample(const std::string& id, std::vector<float>&& L, std::vector<float>&& R, float sr);
    bool hasSample(const std::string& id);

    // Pads
    void setPadSample(int pad, const std::string& id);  // "" clears
    void trigger(int pad, double offsetSec, bool forceOneShot);
    void stopPad(int pad, float releaseSec);
    void setPadRange(int pad, double startSec, double endSec, bool loop);
    void setPadRate(int pad, double target, double rampSec);
    void setPadKnobs(int pad, float attack, float release, float pitchRatio, float filter, float delay,
                     float level, float vinyl);
    void setProjectBpm(float bpm);
    void setMasterVolume(float v);
    void stopAll();

    // Looper
    void looperRecordToggle();
    void looperPlayToggle();
    void looperOverdub(bool on, int compFrames);
    void looperClear();
    void looperLoadTake(std::vector<float>&& L, std::vector<float>&& R);
    bool writeTakeWav(const std::string& path);

    // Plugins
    long createPlugin(const std::string& type);
    void destroyPlugin(long handle);
    void setPluginParam(long handle, int index, float value);
    void setChain(const std::vector<long>& handles);

    /** Snapshot of playback state for the UI, as JSON. Also frees retired memory. */
    std::string state();

    // Oboe callbacks
    oboe::DataCallbackResult onAudioReady(oboe::AudioStream* stream, void* audioData, int32_t numFrames) override;
    void onErrorAfterClose(oboe::AudioStream* stream, oboe::Result error) override;

private:
    enum CmdType {
        kSetSample, kTrigger, kStop, kSetRange, kSetRate, kSetKnobs, kSetBpm, kMasterVol, kStopAll,
        kLoopRec, kLoopPlay, kLoopOverdub, kLoopClear, kLoopSetTake, kLoopSetRecBuf,
        kSetChain, kPluginParam, kRetire
    };
    struct Cmd {
        int type = 0;
        int pad = 0;
        double a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0;
        void* ptr = nullptr;
        void* chain[kMaxChain] = {};
    };
    enum RetireKind { kRetireTake, kRetirePlugin };
    struct Retired {
        int kind = 0;
        void* ptr = nullptr;
    };

    struct Voice {
        bool active = false;
        double pos = 0;  // frames into the sample
        double start = 0, end = 0;
        bool loop = false;
        float env = 0;
        int stage = 0;  // 0 attack, 1 sustain, 2 release
        float attackInc = 1, releaseDec = 1;
    };

    struct Pad {
        const Sample* sample = nullptr;
        Voice voices[2];
        int cur = 0;
        double startSec = 0, endSec = 0;
        bool loop = false;
        double rate = 1, rateTarget = 1, rateStep = 0;
        int rampLeft = 0;
        float attack = 0.002f, release = 0.06f, pitchRatio = 1, filter = 0, delay = 0, vinyl = 1;
        Smoothed level;
        float filterFreq = 22000, filterTarget = 22000;
        bool filterHigh = false, filterOn = false;
        Biquad biquad;
        PitchShifter shifter;
        DelayLine delayLine;
        Smoothed delaySend, feedback;
    };

    bool openStream();
    void send(const Cmd& c);
    void retire(int kind, void* ptr);
    void handle(const Cmd& c);
    void startVoice(Pad& p, double offsetSec, bool forceOneShot);
    void releaseVoice(Voice& v, float seconds);
    void finishRecording(bool play);
    void updateFilter(Pad& p);
    void renderPad(Pad& p, float& outL, float& outR);

    std::mutex streamLock_;
    std::shared_ptr<oboe::AudioStream> stream_;
    int bursts_ = 2;
    std::atomic<int> sampleRate_{48000};
    std::atomic<int> xruns_{0};

    SpscQueue<Cmd, 1024> commands_;
    SpscQueue<Retired, 256> retired_;
    std::mutex sendLock_;

    // UI-thread state
    std::map<std::string, std::unique_ptr<Sample>> samples_;
    std::map<long, Plugin*> plugins_;
    long nextPluginHandle_ = 1;
    std::atomic<Take*> takeView_{nullptr};  // for WAV export (read on UI thread)
    std::atomic<int> recCapacity_{0};

    // Audio-thread state
    Pad pads_[kPads];
    float projectBpm_ = 120;
    Smoothed masterVol_;
    Plugin* chain_[kMaxChain] = {};
    int chainLen_ = 0;
    Take* take_ = nullptr;
    Take* recBuf_ = nullptr;
    int takeLen_ = 0;
    int recLen_ = 0;
    int loopPos_ = 0;
    int looperState_ = 0;  // 0 empty, 1 recording, 2 stopped, 3 playing
    bool overdub_ = false;
    bool overdubCounted_ = false;
    int compFrames_ = 0;
    int layers_ = 0;

    // Published to the UI thread
    std::atomic<bool> padPlaying_[kPads];
    std::atomic<float> padPos_[kPads];
    std::atomic<int> pubLooperState_{0}, pubLayers_{0}, pubTakeLen_{0}, pubLoopPos_{0}, pubRecLen_{0};
    std::atomic<bool> pubOverdub_{false};
    std::atomic<float> pubRms_{0}, pubPeak_{0};
};

}  // namespace pjs
