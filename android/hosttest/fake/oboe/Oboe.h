// Host-test stand-in for <oboe/Oboe.h>: just enough of Oboe's API for Engine.cpp
// to compile on Linux. The "stream" never runs; tests call onAudioReady directly.
#pragma once
#include <cstdint>
#include <memory>

namespace oboe {
enum class DataCallbackResult { Continue, Stop };
enum class Result { OK, ErrorDisconnected, ErrorInternal };
enum class Direction { Output, Input };
enum class PerformanceMode { None, LowLatency };
enum class SharingMode { Exclusive, Shared };
enum class AudioFormat { Float, I16 };
enum class AudioApi { Unspecified, OpenSLES, AAudio };
enum class Usage { Media, Game };
enum class ContentType { Music };
enum ChannelCount { Mono = 1, Stereo = 2 };

inline const char* convertToText(Result r) { return r == Result::OK ? "OK" : "Error"; }
inline const char* convertToText(AudioApi) { return "Fake"; }

template <typename T>
struct ResultWithValue {
    T v{};
    bool ok = true;
    explicit operator bool() const { return ok; }
    T value() const { return v; }
};

class AudioStream;
class AudioStreamDataCallback {
public:
    virtual ~AudioStreamDataCallback() = default;
    virtual DataCallbackResult onAudioReady(AudioStream*, void*, int32_t) = 0;
};
class AudioStreamErrorCallback {
public:
    virtual ~AudioStreamErrorCallback() = default;
    virtual void onErrorAfterClose(AudioStream*, Result) {}
};

class AudioStream {
public:
    int32_t getSampleRate() const { return 48000; }
    int32_t getFramesPerBurst() const { return 192; }
    Result setBufferSizeInFrames(int32_t n) { buffer = n; return Result::OK; }
    int32_t getBufferSizeInFrames() const { return buffer; }
    Result requestStart() { return Result::OK; }
    Result stop() { return Result::OK; }
    Result close() { return Result::OK; }
    SharingMode getSharingMode() const { return SharingMode::Exclusive; }
    AudioApi getAudioApi() const { return AudioApi::AAudio; }
    ResultWithValue<double> calculateLatencyMillis() { return {12.0, true}; }
    ResultWithValue<int32_t> getXRunCount() { return {0, true}; }
    int32_t buffer = 384;
};

class AudioStreamBuilder {
public:
    AudioStreamBuilder* setDirection(Direction) { return this; }
    AudioStreamBuilder* setPerformanceMode(PerformanceMode) { return this; }
    AudioStreamBuilder* setSharingMode(SharingMode) { return this; }
    AudioStreamBuilder* setFormat(AudioFormat) { return this; }
    AudioStreamBuilder* setChannelCount(int) { return this; }
    AudioStreamBuilder* setUsage(Usage) { return this; }
    AudioStreamBuilder* setContentType(ContentType) { return this; }
    AudioStreamBuilder* setDataCallback(AudioStreamDataCallback*) { return this; }
    AudioStreamBuilder* setErrorCallback(AudioStreamErrorCallback*) { return this; }
    Result openStream(std::shared_ptr<AudioStream>& s) {
        s = std::make_shared<AudioStream>();
        return Result::OK;
    }
};
}  // namespace oboe
