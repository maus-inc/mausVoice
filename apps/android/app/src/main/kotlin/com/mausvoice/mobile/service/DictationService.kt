package com.mausvoice.mobile.service

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ClipData
import android.content.BroadcastReceiver
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.mausvoice.mobile.MausVoiceApplication
import com.mausvoice.mobile.R
import com.mausvoice.mobile.container
import com.mausvoice.mobile.core.DictationEvent
import com.mausvoice.mobile.core.DictationState
import com.mausvoice.mobile.core.DictationStateMachine
import com.mausvoice.mobile.core.LinkErrorCode
import com.mausvoice.mobile.dictation.DictationBus
import com.mausvoice.mobile.dictation.DictationSnapshot
import com.mausvoice.mobile.dictation.ProviderCatalog
import com.mausvoice.mobile.dictation.StreamingSessionResult
import com.mausvoice.mobile.dictation.StreamingTranscriptionSession
import com.mausvoice.mobile.dictation.TranscriptionRequest
import com.mausvoice.mobile.dictation.TranscriptionResult
import com.mausvoice.mobile.dictation.TranscriptAudio
import com.mausvoice.mobile.dictation.TranscriptPipeline
import com.mausvoice.mobile.dictation.WavRecorder
import com.mausvoice.mobile.ui.MainActivity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.File

class DictationService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val machine = DictationStateMachine()
    private var recorder: WavRecorder? = null
    private var audioFile: File? = null
    private var maxDurationJob: Job? = null
    private var streamingJob: Job? = null
    private val pendingAudio = ArrayDeque<ByteArray>()
    private var pendingBytes = 0

    @Volatile
    private var streamingRequested = false

    @Volatile
    private var streamingSession: StreamingTranscriptionSession? = null
    private val audioManager by lazy { getSystemService(AudioManager::class.java) }
    private var focusRequest: AudioFocusRequest? = null
    private var noisyRegistered = false
    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) cancel()
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> startDictation()
            ACTION_STOP -> stopAndTranscribe()
            ACTION_CANCEL -> cancel()
        }
        return START_NOT_STICKY
    }

    private fun startDictation() {
        val state = machine.state
        if (state !is DictationState.Idle &&
            state !is DictationState.Done &&
            state !is DictationState.Cancelled &&
            state !is DictationState.Error
        ) {
            return
        }
        getSystemService(NotificationManager::class.java)?.cancel(REVIEW_NOTIFICATION_ID)
        val permissionGranted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO,
        ) == PackageManager.PERMISSION_GRANTED
        try {
            startForegroundNotification()
        } catch (error: SecurityException) {
            stopSelf()
            return
        }
        if (!permissionGranted) {
            fail("Microphone permission is off. Enable it in Settings, then try again.", LinkErrorCode.FORBIDDEN)
            return
        }
        val file = File(cacheDir, "dictation-${System.currentTimeMillis()}.wav")
        audioFile = file
        streamingRequested = ProviderCatalog.specFor(container().preferences.dictation().providerId)
            ?.supportsStreaming == true
        val capture = WavRecorder(file) { chunk -> onPcmChunk(chunk) }
        recorder = capture
        if (!capture.start()) {
            fail("The microphone could not start. Close other recording apps and try again.", LinkErrorCode.INTERNAL)
            return
        }
        if (!requestAudioFocus()) {
            capture.stop()
            fail("Another app is using the microphone. Stop it and try again.", LinkErrorCode.INTERNAL)
            return
        }
        registerNoisyReceiver()
        machine.on(DictationEvent.Start)
        DictationBus.publish(DictationSnapshot(state = machine.state))
        if (streamingRequested) {
            streamingJob = scope.launch { startStreaming() }
        }
        maxDurationJob = scope.launch {
            delay(WavRecorder.MAX_DURATION_MS)
            stopAndTranscribe()
        }
    }

    private fun stopAndTranscribe() {
        if (machine.state !is DictationState.Recording) {
            stopForegroundNow()
            return
        }
        maxDurationJob?.cancel()
        maxDurationJob = null
        val capture = recorder ?: return
        recorder = null
        val result = capture.stop()
        abandonAudioFocus()
        when (result) {
            is WavRecorder.CaptureResult.Failure -> {
                fail(result.message, LinkErrorCode.INTERNAL)
            }
            is WavRecorder.CaptureResult.Success -> {
                machine.on(DictationEvent.StopRequested)
                DictationBus.publish(DictationSnapshot(state = machine.state))
                updateNotification()
                val session = synchronized(pendingAudio) {
                    streamingSession.also { streamingSession = null }
                }
                if (session == null) {
                    streamingJob?.cancel()
                    streamingJob = null
                }
                scope.launch {
                    if (session != null) {
                        finishStreaming(session, result.file)
                    } else {
                        transcribe(result.file)
                    }
                }
            }
        }
    }

    private fun onPcmChunk(chunk: ByteArray) {
        synchronized(pendingAudio) {
            val session = streamingSession
            if (session != null) {
                runCatching { session.sendAudio(chunk) }
                return
            }
            if (!streamingRequested) return
            while (pendingAudio.isNotEmpty() && pendingBytes + chunk.size > MAX_PENDING_BYTES) {
                pendingBytes -= pendingAudio.removeFirst().size
            }
            if (pendingBytes + chunk.size <= MAX_PENDING_BYTES) {
                pendingAudio.addLast(chunk)
                pendingBytes += chunk.size
            }
        }
    }

    private suspend fun startStreaming() {
        val prefs = container().preferences.dictation()
        val apiKey = container().credentials.providerApiKey(prefs.providerId).orEmpty()
        val provider = ProviderCatalog.streamingFor(prefs.providerId)
        if (provider == null) {
            streamingRequested = false
            return
        }
        val result = provider.start(
            request = TranscriptionRequest(
                audioFile = File(cacheDir, "streaming-placeholder.wav"),
                model = prefs.transcriptionModel,
                language = prefs.language,
                prompt = container().dictionary.promptTerms(),
            ),
            baseUrl = prefs.baseUrl,
            apiKey = apiKey,
            onPartial = { partial ->
                val current = DictationBus.state.value
                if (current.state is DictationState.Recording) {
                    DictationBus.publish(current.copy(interimText = partial))
                }
            },
        )
        when (result) {
            is StreamingSessionResult.Ready -> {
                synchronized(pendingAudio) {
                    if (machine.state !is DictationState.Recording) {
                        result.session.cancel()
                        return
                    }
                    streamingSession = result.session
                    pendingAudio.forEach(result.session::sendAudio)
                    pendingAudio.clear()
                    pendingBytes = 0
                }
            }
            is StreamingSessionResult.Failure -> {
                streamingRequested = false
                synchronized(pendingAudio) {
                    pendingAudio.clear()
                    pendingBytes = 0
                }
                if (machine.state is DictationState.Recording) {
                    val current = DictationBus.state.value
                    DictationBus.publish(
                        current.copy(
                            notice = "Live transcription is unavailable. This take will be transcribed when you stop.",
                        ),
                    )
                }
            }
        }
    }

    private suspend fun finishStreaming(session: StreamingTranscriptionSession, file: File) {
        val prefs = container().preferences.dictation()
        val apiKey = container().credentials.providerApiKey(prefs.providerId).orEmpty()
        val result = try {
            session.finish()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            TranscriptionResult.Failure(
                code = "streaming_failed",
                message = error.message ?: "Live transcription failed.",
                retryable = true,
            )
        }
        when (result) {
            is TranscriptionResult.Success -> completeTranscript(result.text, null, file, prefs, apiKey)
            is TranscriptionResult.Failure -> {
                transcribe(
                    file,
                    fallbackNotice = "Live transcription failed. Used batch transcription.",
                )
            }
        }
    }

    private suspend fun transcribe(file: File, fallbackNotice: String? = null) {
        val prefs = container().preferences.dictation()
        val apiKey = container().credentials.providerApiKey(prefs.providerId).orEmpty()
        val request = TranscriptionRequest(
            audioFile = file,
            model = prefs.transcriptionModel,
            language = prefs.language,
            prompt = container().dictionary.promptTerms(),
        )
        val adapter = ProviderCatalog.transcriptionFor(prefs.providerId)
        if (adapter == null) {
            fail("This provider is not available on Android.", LinkErrorCode.INVALID_REQUEST)
            return
        }
        val transcription = adapter.transcribe(request, prefs.baseUrl, apiKey)
        if (transcription is TranscriptionResult.Failure) {
            fail(transcription.message, mapCode(transcription.code))
            return
        }
        completeTranscript(
            text = (transcription as TranscriptionResult.Success).text,
            initialNotice = fallbackNotice,
            file = file,
            prefs = prefs,
            apiKey = apiKey,
        )
    }

    private suspend fun completeTranscript(
        text: String,
        initialNotice: String?,
        file: File,
        prefs: com.mausvoice.mobile.data.DictationPreferences,
        apiKey: String,
    ) {
        val processed = TranscriptPipeline.process(
            transcript = text,
            preferences = prefs,
            apiKey = apiKey,
            processor = ProviderCatalog.postProcessorFor(prefs.providerId),
            initialNotice = initialNotice,
            applyReplacements = container().replacements::apply,
        )
        var text = processed.text
        var notice = processed.notice
        if (text.isBlank()) {
            fail("The provider returned an empty transcript.", LinkErrorCode.INTERNAL)
            return
        }
        machine.on(DictationEvent.TranscriptReady(text, postProcessing = false))
        DictationBus.publish(
            DictationSnapshot(
                state = machine.state,
                finalText = text,
                notice = notice,
            ),
        )
        val entry = container().history.newEntry(
            text = text,
            providerId = prefs.providerId,
            model = prefs.transcriptionModel,
            incognito = prefs.incognito,
        )
        val retained = if (prefs.keepAudio && !prefs.incognito) retainAudio(file, entry.id) else null
        if (prefs.keepAudio && !prefs.incognito && retained == null) {
            notice = listOfNotNull(notice, "The transcript was saved but the audio could not be kept.").joinToString(" ")
        }
        container().history.add(entry.copy(audioPath = retained?.absolutePath))
        if (prefs.reviewBeforeInsert) {
            machine.on(DictationEvent.Inserted)
            DictationBus.publish(
                DictationSnapshot(
                    state = DictationState.Done,
                    finalText = text,
                    notice = notice,
                    awaitingReview = true,
                ),
            )
            notifyReviewReady()
            finish(file)
            return
        }
        val delivered = DictationBus.deliverTranscript?.invoke(text) == true
        if (!delivered) {
            copyToClipboard(text)
            notice = "Copied to the clipboard. Paste it where you need it."
        }
        machine.on(DictationEvent.Inserted)
        DictationBus.publish(
            DictationSnapshot(
                state = DictationState.Done,
                finalText = text,
                notice = notice,
            ),
        )
        finish(file)
    }

    private fun retainAudio(source: File, entryId: String): File? =
        TranscriptAudio.retain(source, File(filesDir, "transcript-audio"), entryId)

    private fun cancel() {
        if (machine.state is DictationState.Idle) {
            stopForegroundNow()
            return
        }
        maxDurationJob?.cancel()
        maxDurationJob = null
        streamingRequested = false
        streamingJob?.cancel()
        streamingJob = null
        streamingSession?.cancel()
        streamingSession = null
        synchronized(pendingAudio) {
            pendingAudio.clear()
            pendingBytes = 0
        }
        recorder?.stop()
        recorder = null
        abandonAudioFocus()
        machine.on(DictationEvent.Cancel)
        DictationBus.publish(DictationSnapshot(state = machine.state))
        audioFile?.delete()
        audioFile = null
        stopForegroundNow()
    }

    private fun fail(message: String, code: LinkErrorCode) {
        maxDurationJob?.cancel()
        maxDurationJob = null
        recorder?.release()
        recorder = null
        streamingRequested = false
        streamingJob?.cancel()
        streamingJob = null
        streamingSession?.cancel()
        streamingSession = null
        synchronized(pendingAudio) {
            pendingAudio.clear()
            pendingBytes = 0
        }
        abandonAudioFocus()
        machine.on(DictationEvent.Failed(code, message))
        DictationBus.publish(
            DictationSnapshot(
                state = DictationState.Error(code, message),
                errorMessage = message,
            ),
        )
        audioFile?.delete()
        audioFile = null
        stopForegroundNow()
    }

    private fun finish(file: File) {
        runCatching { file.delete() }
        audioFile = null
        streamingRequested = false
        streamingSession = null
        synchronized(pendingAudio) {
            pendingAudio.clear()
            pendingBytes = 0
        }
        abandonAudioFocus()
        stopForegroundNow()
    }

    private fun copyToClipboard(text: String) {
        val clipboard = getSystemService(ClipboardManager::class.java)
        clipboard?.setPrimaryClip(ClipData.newPlainText("mausVoice transcript", text))
    }

    private fun startForegroundNotification() {
        ServiceCompat.startForeground(
            this,
            NOTIFICATION_ID,
            buildNotification(),
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            } else {
                0
            },
        )
    }

    private fun updateNotification() {
        val manager = getSystemService(NotificationManager::class.java)
        manager?.notify(NOTIFICATION_ID, buildNotification())
    }

    private fun buildNotification(): Notification {
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stop = PendingIntent.getService(
            this,
            1,
            Intent(this, DictationService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.mv_glyph)
            .setContentTitle(getString(R.string.notification_recording_title))
            .setContentText(getString(R.string.notification_recording_text))
            .setContentIntent(open)
            .addAction(0, "Stop", stop)
            .setOngoing(true)
            .setSilent(true)
            .build()
    }

    private fun stopForegroundNow() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun createChannel() {
        val manager = getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.notification_channel_recording),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = getString(R.string.notification_recording_text)
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
        manager.createNotificationChannel(
            NotificationChannel(
                REVIEW_CHANNEL_ID,
                "Transcript review",
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = "A transcript is ready to review before insertion"
            },
        )
    }

    private fun notifyReviewReady() {
        val manager = getSystemService(NotificationManager::class.java) ?: return
        val open = PendingIntent.getActivity(
            this,
            3,
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(this, REVIEW_CHANNEL_ID)
            .setSmallIcon(R.drawable.mv_glyph)
            .setContentTitle("Transcript ready")
            .setContentText("Open mausVoice to review and insert it.")
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        manager.notify(REVIEW_NOTIFICATION_ID, notification)
    }

    private fun requestAudioFocus(): Boolean {
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setOnAudioFocusChangeListener { change ->
                if (change == AudioManager.AUDIOFOCUS_LOSS ||
                    change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT
                ) {
                    cancel()
                }
            }
            .build()
        focusRequest = request
        return audioManager?.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }

    private fun abandonAudioFocus() {
        focusRequest?.let { audioManager?.abandonAudioFocusRequest(it) }
        focusRequest = null
        if (noisyRegistered) {
            runCatching { unregisterReceiver(noisyReceiver) }
            noisyRegistered = false
        }
    }

    private fun registerNoisyReceiver() {
        if (noisyRegistered) return
        ContextCompat.registerReceiver(
            this,
            noisyReceiver,
            IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        noisyRegistered = true
    }

    private fun mapCode(code: String): LinkErrorCode = when (code) {
        "unauthorized" -> LinkErrorCode.UNAUTHORIZED
        "rate_limited" -> LinkErrorCode.RATE_LIMITED
        "missing_credential" -> LinkErrorCode.FORBIDDEN
        "network_error" -> LinkErrorCode.INTERNAL
        else -> LinkErrorCode.INTERNAL
    }

    override fun onDestroy() {
        maxDurationJob?.cancel()
        streamingJob?.cancel()
        streamingSession?.cancel()
        streamingSession = null
        abandonAudioFocus()
        recorder?.release()
        recorder = null
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        const val ACTION_START = "com.mausvoice.mobile.action.START_DICTATION"
        const val ACTION_STOP = "com.mausvoice.mobile.action.STOP_DICTATION"
        const val ACTION_CANCEL = "com.mausvoice.mobile.action.CANCEL_DICTATION"
        private const val CHANNEL_ID = "mausvoice_recording"
        private const val REVIEW_CHANNEL_ID = "mausvoice_transcript_review"
        private const val NOTIFICATION_ID = 41
        private const val REVIEW_NOTIFICATION_ID = 43
        private const val MAX_PENDING_BYTES = 10 * 1024 * 1024

        fun start(context: Context) = send(context, ACTION_START)
        fun stop(context: Context) = send(context, ACTION_STOP)
        fun cancel(context: Context) = send(context, ACTION_CANCEL)

        fun clearReviewNotification(context: Context) {
            context.getSystemService(NotificationManager::class.java)?.cancel(REVIEW_NOTIFICATION_ID)
        }

        private fun send(context: Context, action: String) {
            val intent = Intent(context, DictationService::class.java).setAction(action)
            if (action == ACTION_START) {
                ContextCompat.startForegroundService(context, intent)
            } else {
                context.startService(intent)
            }
        }
    }
}
