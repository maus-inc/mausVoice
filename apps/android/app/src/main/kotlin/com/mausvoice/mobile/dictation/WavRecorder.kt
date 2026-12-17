package com.mausvoice.mobile.dictation

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Captures 16 kHz mono PCM16 and writes a WAV file on stop. Every exit path
 * releases the recorder, and the capture thread is joined so a cancelled take
 * cannot leave the microphone open.
 */
class WavRecorder(
    private val outputFile: File,
    private val onPcmChunk: ((ByteArray) -> Unit)? = null,
) {
    private var recorder: AudioRecord? = null
    private var thread: Thread? = null

    @Volatile
    private var running = false

    @Volatile
    private var failure: String? = null

    private val pcm = ByteArrayOutputStream()

    @SuppressLint("MissingPermission")
    fun start(): Boolean {
        if (running) return true
        val minBuffer = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        if (minBuffer <= 0) {
            failure = "This device did not provide a microphone buffer."
            return false
        }
        val bufferSize = maxOf(minBuffer * 2, 4096)
        val audioRecord = runCatching {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufferSize,
            )
        }.getOrElse { error ->
            failure = error.message ?: "Could not open the microphone."
            return false
        }
        if (audioRecord.state != AudioRecord.STATE_INITIALIZED) {
            audioRecord.release()
            failure = "The microphone could not be initialised."
            return false
        }
        recorder = audioRecord
        pcm.reset()
        running = true
        audioRecord.startRecording()
        if (audioRecord.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
            running = false
            audioRecord.release()
            recorder = null
            failure = "The microphone did not start recording."
            return false
        }
        thread = Thread {
            val buffer = ByteArray(bufferSize)
            while (running) {
                val read = audioRecord.read(buffer, 0, buffer.size)
                if (read > 0) {
                    synchronized(pcm) { pcm.write(buffer, 0, read) }
                    onPcmChunk?.invoke(buffer.copyOf(read))
                } else if (read < 0) {
                    failure = "The microphone stopped unexpectedly."
                    running = false
                    runCatching { audioRecord.stop() }
                    break
                }
            }
        }.also { it.start() }
        return true
    }

    fun stop(): CaptureResult {
        val audioRecord = recorder
        recorder = null
        running = false
        runCatching { audioRecord?.stop() }
        val worker = thread
        thread = null
        worker?.join(2_000)
        runCatching { audioRecord?.release() }
        if (worker?.isAlive == true) {
            worker.interrupt()
            worker.join(500)
        }
        if (worker?.isAlive == true) {
            return CaptureResult.Failure("The microphone did not stop cleanly.")
        }
        val samples = synchronized(pcm) { pcm.toByteArray() }
        val durationMs = (samples.size / 2L) * 1000L / SAMPLE_RATE
        return if (failure != null) {
            CaptureResult.Failure(failure ?: "Microphone failure.")
        } else if (samples.isEmpty()) {
            CaptureResult.Failure("No audio was captured.")
        } else {
            runCatching { writeWav(samples) }
                .map { CaptureResult.Success(outputFile, durationMs) }
                .getOrElse { error ->
                    CaptureResult.Failure(error.message ?: "Could not write the recording.")
                }
        }
    }

    fun release() {
        val audioRecord = recorder
        recorder = null
        running = false
        runCatching { audioRecord?.stop() }
        val worker = thread
        thread = null
        worker?.join(1_000)
        runCatching { audioRecord?.release() }
        if (worker?.isAlive == true) {
            worker.interrupt()
            worker.join(500)
        }
    }

    private fun writeWav(samples: ByteArray) {
        outputFile.parentFile?.mkdirs()
        val header = wavHeader(samples.size)
        FileOutputStream(outputFile).use { stream ->
            stream.write(header)
            stream.write(samples)
            stream.flush()
        }
    }

    private fun wavHeader(dataSize: Int): ByteArray {
        val totalSize = dataSize + 36
        return ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN).apply {
            put("RIFF".toByteArray(Charsets.US_ASCII))
            putInt(totalSize)
            put("WAVE".toByteArray(Charsets.US_ASCII))
            put("fmt ".toByteArray(Charsets.US_ASCII))
            putInt(16)
            putShort(1)
            putShort(1)
            putInt(SAMPLE_RATE)
            putInt(SAMPLE_RATE * 2)
            putShort(2)
            putShort(16)
            put("data".toByteArray(Charsets.US_ASCII))
            putInt(dataSize)
        }.array()
    }

    sealed interface CaptureResult {
        data class Success(val file: File, val durationMs: Long) : CaptureResult
        data class Failure(val message: String) : CaptureResult
    }

    companion object {
        const val SAMPLE_RATE = 16_000
        const val MAX_DURATION_MS = 5 * 60 * 1000L
    }
}
