package com.mausvoice.mobile.ui

import android.content.Context
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AppFlowTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val context: Context
        get() = InstrumentationRegistry.getInstrumentation().targetContext

    @Before
    fun resetPreferences() {
        preferences().edit().clear().commit()
    }

    @Test
    fun freshInstallCompletesOnboarding() {
        ActivityScenario.launch(MainActivity::class.java).use {
            compose.onNodeWithText("Your keyboard stays yours.").assertIsDisplayed()
            compose.onNodeWithText("Continue").performClick()
            compose.onNodeWithText("Two permissions, one purpose each.").assertIsDisplayed()
            compose.onNodeWithText("Continue").performClick()
            compose.onNodeWithText("Bring your desktop along.").assertIsDisplayed()
            compose.onNodeWithText("Start using mausVoice").performClick()
            compose.onNodeWithText("Welcome back").assertIsDisplayed()
            compose.onNodeWithText("Settings").assertIsDisplayed()
        }
    }

    @Test
    fun settingsOpensWritingStyles() {
        preferences().edit().putBoolean(KEY_ONBOARDING, true).commit()
        ActivityScenario.launch(MainActivity::class.java).use {
            compose.onNodeWithText("Settings").performClick()
            compose.onNodeWithText("Dictation, desktop and privacy").assertIsDisplayed()
            compose.onNodeWithText("Writing styles").performScrollTo().performClick()
            compose.onNodeWithText("One prompt the rewrite model follows").assertIsDisplayed()
        }
    }

    private fun preferences() = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

    private companion object {
        const val PREFERENCES = "mausvoice_preferences"
        const val KEY_ONBOARDING = "onboarding_complete"
    }
}
