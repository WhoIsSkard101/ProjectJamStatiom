package com.pocketjam.station

import android.util.Base64
import android.webkit.JavascriptInterface
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * What the web UI sees as `window.PJSNative`. Every method runs on the
 * WebView's JavaBridge thread, one call at a time.
 */
class JsBridge(private val activity: MainActivity) {

    private class Upload(val frames: Int, channels: Int, val sampleRate: Float) {
        val left = FloatArray(frames)
        val right: FloatArray? = if (channels > 1) FloatArray(frames) else null
    }

    private val uploads = HashMap<String, Upload>()
    private val saves = HashMap<String, Pair<File, String>>()
    private var nextSave = 1

    @JavascriptInterface fun version(): String = "1"
    @JavascriptInterface fun sampleRate(): Int = NativeAudio.sampleRate()
    @JavascriptInterface fun latencyInfo(): String = NativeAudio.latencyInfo()
    @JavascriptInterface fun state(): String = NativeAudio.state()
    @JavascriptInterface fun setBufferBursts(n: Int) = NativeAudio.setBufferBursts(n)

    // ---- Sample / take upload: float32 PCM in base64 chunks ----------------

    @JavascriptInterface fun hasSample(id: String): Boolean = NativeAudio.hasSample(id)

    @JavascriptInterface
    fun beginUpload(id: String, frames: Int, channels: Int, sampleRate: Float) {
        uploads[id] = Upload(frames, channels, sampleRate)
    }

    @JavascriptInterface
    fun uploadChunk(id: String, channel: Int, offsetFrames: Int, b64: String) {
        val up = uploads[id] ?: return
        val bytes = Base64.decode(b64, Base64.DEFAULT)
        val floats = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
        val target = if (channel == 0) up.left else up.right ?: return
        val n = minOf(floats.remaining(), up.frames - offsetFrames)
        floats.get(target, offsetFrames, n)
    }

    @JavascriptInterface
    fun endUpload(id: String) {
        val up = uploads.remove(id) ?: return
        if (id == TAKE_ID) NativeAudio.looperLoadTake(up.left, up.right)
        else NativeAudio.loadSample(id, up.left, up.right, up.sampleRate)
    }

    // ---- Pads ------------------------------------------------------------------

    @JavascriptInterface fun setPadSample(pad: Int, id: String) = NativeAudio.setPadSample(pad, id)
    @JavascriptInterface fun trigger(pad: Int, offsetSec: Double, oneShot: Boolean) = NativeAudio.trigger(pad, offsetSec, oneShot)
    @JavascriptInterface fun stopPad(pad: Int, releaseSec: Double) = NativeAudio.stopPad(pad, releaseSec.toFloat())
    @JavascriptInterface fun setPadRange(pad: Int, start: Double, end: Double, loop: Boolean) = NativeAudio.setPadRange(pad, start, end, loop)
    @JavascriptInterface fun setPadRate(pad: Int, target: Double, rampSec: Double) = NativeAudio.setPadRate(pad, target, rampSec)

    @JavascriptInterface
    fun setPadKnobs(pad: Int, attack: Double, release: Double, pitchRatio: Double, filter: Double, delay: Double, level: Double, vinyl: Double) =
        NativeAudio.setPadKnobs(pad, attack.toFloat(), release.toFloat(), pitchRatio.toFloat(), filter.toFloat(), delay.toFloat(), level.toFloat(), vinyl.toFloat())

    @JavascriptInterface fun setProjectBpm(bpm: Double) = NativeAudio.setProjectBpm(bpm.toFloat())
    @JavascriptInterface fun setMasterVolume(v: Double) = NativeAudio.setMasterVolume(v.toFloat())
    @JavascriptInterface fun stopAll() = NativeAudio.stopAll()

    // ---- Looper ----------------------------------------------------------------

    @JavascriptInterface fun looperRecordToggle() = NativeAudio.looperRecordToggle()
    @JavascriptInterface fun looperPlayToggle() = NativeAudio.looperPlayToggle()
    @JavascriptInterface fun looperOverdub(on: Boolean, compFrames: Int) = NativeAudio.looperOverdub(on, compFrames)
    @JavascriptInterface fun looperClear() = NativeAudio.looperClear()

    /** Writes the take as a WAV and asks where to save it. False if there's no take. */
    @JavascriptInterface
    fun exportTakeWav(name: String): Boolean {
        val file = File(activity.cacheDir, "export-take.wav")
        if (!NativeAudio.writeTakeWav(file.absolutePath)) return false
        activity.saveToDocument(file, name, "audio/wav")
        return true
    }

    // ---- Plugins ---------------------------------------------------------------

    @JavascriptInterface fun createPlugin(type: String): Double = NativeAudio.createPlugin(type).toDouble()
    @JavascriptInterface fun destroyPlugin(handle: Double) = NativeAudio.destroyPlugin(handle.toLong())
    @JavascriptInterface fun setPluginParam(handle: Double, index: Int, value: Double) = NativeAudio.setPluginParam(handle.toLong(), index, value.toFloat())

    @JavascriptInterface
    fun setChain(csv: String) {
        val handles = csv.split(',').mapNotNull { it.trim().toDoubleOrNull()?.toLong() }.toLongArray()
        NativeAudio.setChain(handles)
    }

    // ---- Saving files the web UI made (project files) -------------------------

    @JavascriptInterface
    fun saveBegin(name: String, mime: String): String {
        val token = "s${nextSave++}"
        val file = File(activity.cacheDir, "export-$token.bin")
        file.delete()
        saves[token] = file to mime
        activity.pendingSaveNames[token] = name
        return token
    }

    @JavascriptInterface
    fun saveChunk(token: String, b64: String) {
        val (file, _) = saves[token] ?: return
        FileOutputStream(file, true).use { it.write(Base64.decode(b64, Base64.DEFAULT)) }
    }

    @JavascriptInterface
    fun saveEnd(token: String) {
        val (file, mime) = saves.remove(token) ?: return
        val name = activity.pendingSaveNames.remove(token) ?: "export.bin"
        activity.saveToDocument(file, name, mime)
    }

    companion object {
        const val TAKE_ID = "__take__"
    }
}
