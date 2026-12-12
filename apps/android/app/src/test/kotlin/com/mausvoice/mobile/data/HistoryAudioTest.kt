package com.mausvoice.mobile.data

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
class HistoryAudioTest {
    @Test
    fun deleteKeepsAudioForUndoAndDiscardRemovesIt() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val store = HistoryStore(context)
        val root = File(context.filesDir, "transcript-audio").apply { mkdirs() }
        val audio = File(root, "kept.wav").apply { writeBytes(byteArrayOf(1, 2, 3)) }
        store.add(store.newEntry("hello", "openai", "whisper-1", false, audio.absolutePath))

        store.delete(store.all().single().id, keepAudio = true)
        assertTrue(audio.exists())
        store.discardAudio(audio.absolutePath)
        assertFalse(audio.exists())
    }

    @Test
    fun orphanAudioIsRemovedOnStart() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val orphan = File(context.filesDir, "transcript-audio/orphan.wav").apply {
            parentFile?.mkdirs()
            writeBytes(byteArrayOf(9))
        }
        HistoryStore(context)
        assertFalse(orphan.exists())
    }
}
