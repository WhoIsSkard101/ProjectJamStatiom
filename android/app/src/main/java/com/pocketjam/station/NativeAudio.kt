package com.pocketjam.station

/** The C++ audio engine (Oboe / AAudio). See app/src/main/cpp/Engine.h. */
object NativeAudio {
    init {
        System.loadLibrary("pjsaudio")
    }

    external fun start(): Boolean
    external fun stop()
    external fun setBufferBursts(bursts: Int)
    external fun sampleRate(): Int
    external fun latencyInfo(): String
    external fun state(): String

    external fun loadSample(id: String, left: FloatArray, right: FloatArray?, sampleRate: Float)
    external fun hasSample(id: String): Boolean

    external fun setPadSample(pad: Int, id: String)
    external fun trigger(pad: Int, offsetSec: Double, forceOneShot: Boolean)
    external fun stopPad(pad: Int, releaseSec: Float)
    external fun setPadRange(pad: Int, startSec: Double, endSec: Double, loop: Boolean)
    external fun setPadRate(pad: Int, target: Double, rampSec: Double)
    external fun setPadKnobs(
        pad: Int, attack: Float, release: Float, pitchRatio: Float,
        filter: Float, delay: Float, level: Float, vinyl: Float,
    )
    external fun setProjectBpm(bpm: Float)
    external fun setMasterVolume(volume: Float)
    external fun stopAll()

    external fun looperRecordToggle()
    external fun looperPlayToggle()
    external fun looperOverdub(on: Boolean, compFrames: Int)
    external fun looperClear()
    external fun looperLoadTake(left: FloatArray, right: FloatArray?)
    external fun writeTakeWav(path: String): Boolean

    external fun createPlugin(type: String): Long
    external fun destroyPlugin(handle: Long)
    external fun setPluginParam(handle: Long, index: Int, value: Float)
    external fun setChain(handles: LongArray)
}
