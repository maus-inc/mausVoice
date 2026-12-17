package com.mausvoice.mobile.data

import androidx.test.core.app.ApplicationProvider
import com.mausvoice.mobile.preview.PreviewTestApplication
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = PreviewTestApplication::class)
class PreferencesSyncTest {
    @Test
    fun syncedStyleSelectionTurnsPostProcessingOnAndOff() {
        val preferences = AppPreferences(ApplicationProvider.getApplicationContext())
        val baseline = preferences.dictation()

        preferences.updateDictationFromSync(
            baseline.copy(stylePrompt = "Rewrite concisely.", postProcessingEnabled = true),
        )
        assertTrue(preferences.dictation().postProcessingEnabled)
        assertEquals("Rewrite concisely.", preferences.dictation().stylePrompt)

        preferences.updateDictationFromSync(
            preferences.dictation().copy(stylePrompt = "", postProcessingEnabled = false),
        )
        assertFalse(preferences.dictation().postProcessingEnabled)
    }

    @Test
    fun clearingTheDictionaryUpdatesTheObservedList() {
        val dictionary = DictionaryStore(ApplicationProvider.getApplicationContext())
        dictionary.add("mausVoice", "mausVoice")
        assertEquals(1, dictionary.entries.value.size)

        dictionary.clear()

        assertTrue(dictionary.entries.value.isEmpty())
    }
}
