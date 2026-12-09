// JNI bindings for com.pocketjam.station.NativeAudio.
#include <jni.h>

#include <memory>
#include <string>
#include <vector>

#include "Engine.h"

using pjs::Engine;

static std::unique_ptr<Engine> gEngine;

static Engine& eng() {
    if (!gEngine) gEngine = std::make_unique<Engine>();
    return *gEngine;
}

static std::string str(JNIEnv* env, jstring s) {
    if (!s) return {};
    const char* c = env->GetStringUTFChars(s, nullptr);
    std::string out(c);
    env->ReleaseStringUTFChars(s, c);
    return out;
}

static std::vector<float> floats(JNIEnv* env, jfloatArray a) {
    if (!a) return {};
    const jsize n = env->GetArrayLength(a);
    std::vector<float> v(n);
    env->GetFloatArrayRegion(a, 0, n, v.data());
    return v;
}

#define FN(name) Java_com_pocketjam_station_NativeAudio_##name

extern "C" {

JNIEXPORT jboolean JNICALL FN(start)(JNIEnv*, jobject) { return eng().start(); }
JNIEXPORT void JNICALL FN(stop)(JNIEnv*, jobject) { eng().stop(); }
JNIEXPORT void JNICALL FN(setBufferBursts)(JNIEnv*, jobject, jint n) { eng().setBufferBursts(n); }
JNIEXPORT jint JNICALL FN(sampleRate)(JNIEnv*, jobject) { return eng().sampleRate(); }
JNIEXPORT jstring JNICALL FN(latencyInfo)(JNIEnv* env, jobject) {
    return env->NewStringUTF(eng().latencyInfo().c_str());
}
JNIEXPORT jstring JNICALL FN(state)(JNIEnv* env, jobject) { return env->NewStringUTF(eng().state().c_str()); }

JNIEXPORT void JNICALL FN(loadSample)(JNIEnv* env, jobject, jstring id, jfloatArray l, jfloatArray r, jfloat sr) {
    eng().loadSample(str(env, id), floats(env, l), floats(env, r), sr);
}
JNIEXPORT jboolean JNICALL FN(hasSample)(JNIEnv* env, jobject, jstring id) { return eng().hasSample(str(env, id)); }

JNIEXPORT void JNICALL FN(setPadSample)(JNIEnv* env, jobject, jint pad, jstring id) {
    eng().setPadSample(pad, str(env, id));
}
JNIEXPORT void JNICALL FN(trigger)(JNIEnv*, jobject, jint pad, jdouble offset, jboolean oneShot) {
    eng().trigger(pad, offset, oneShot);
}
JNIEXPORT void JNICALL FN(stopPad)(JNIEnv*, jobject, jint pad, jfloat release) { eng().stopPad(pad, release); }
JNIEXPORT void JNICALL FN(setPadRange)(JNIEnv*, jobject, jint pad, jdouble s, jdouble e, jboolean loop) {
    eng().setPadRange(pad, s, e, loop);
}
JNIEXPORT void JNICALL FN(setPadRate)(JNIEnv*, jobject, jint pad, jdouble target, jdouble ramp) {
    eng().setPadRate(pad, target, ramp);
}
JNIEXPORT void JNICALL FN(setPadKnobs)(JNIEnv*, jobject, jint pad, jfloat attack, jfloat release, jfloat pitch,
                                        jfloat filter, jfloat delay, jfloat level, jfloat vinyl) {
    eng().setPadKnobs(pad, attack, release, pitch, filter, delay, level, vinyl);
}
JNIEXPORT void JNICALL FN(setProjectBpm)(JNIEnv*, jobject, jfloat bpm) { eng().setProjectBpm(bpm); }
JNIEXPORT void JNICALL FN(setMasterVolume)(JNIEnv*, jobject, jfloat v) { eng().setMasterVolume(v); }
JNIEXPORT void JNICALL FN(stopAll)(JNIEnv*, jobject) { eng().stopAll(); }

JNIEXPORT void JNICALL FN(looperRecordToggle)(JNIEnv*, jobject) { eng().looperRecordToggle(); }
JNIEXPORT void JNICALL FN(looperPlayToggle)(JNIEnv*, jobject) { eng().looperPlayToggle(); }
JNIEXPORT void JNICALL FN(looperOverdub)(JNIEnv*, jobject, jboolean on, jint comp) { eng().looperOverdub(on, comp); }
JNIEXPORT void JNICALL FN(looperClear)(JNIEnv*, jobject) { eng().looperClear(); }
JNIEXPORT void JNICALL FN(looperLoadTake)(JNIEnv* env, jobject, jfloatArray l, jfloatArray r) {
    eng().looperLoadTake(floats(env, l), floats(env, r));
}
JNIEXPORT jboolean JNICALL FN(writeTakeWav)(JNIEnv* env, jobject, jstring path) {
    return eng().writeTakeWav(str(env, path));
}

JNIEXPORT jlong JNICALL FN(createPlugin)(JNIEnv* env, jobject, jstring type) {
    return eng().createPlugin(str(env, type));
}
JNIEXPORT void JNICALL FN(destroyPlugin)(JNIEnv*, jobject, jlong h) { eng().destroyPlugin((long)h); }
JNIEXPORT void JNICALL FN(setPluginParam)(JNIEnv*, jobject, jlong h, jint i, jfloat v) {
    eng().setPluginParam((long)h, i, v);
}
JNIEXPORT void JNICALL FN(setChain)(JNIEnv* env, jobject, jlongArray handles) {
    std::vector<long> v;
    if (handles) {
        const jsize n = env->GetArrayLength(handles);
        std::vector<jlong> tmp(n);
        env->GetLongArrayRegion(handles, 0, n, tmp.data());
        for (jlong h : tmp) v.push_back((long)h);
    }
    eng().setChain(v);
}

}  // extern "C"
