package com.mausvoice.mobile.preview

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import com.mausvoice.mobile.MausVoiceApplication
import com.mausvoice.mobile.data.AppContainer
import com.mausvoice.mobile.data.InMemorySecretStore
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(
    sdk = [34],
    qualifiers = "w360dp-h800dp-xhdpi",
    application = PreviewTestApplication::class,
)
class PreviewScreenshotTest {
    @Test
    fun homeDark() = capture("home", "dark")

    @Test
    fun homeLight() = capture("home", "light")

    @Test
    fun settingsDark() = capture("settings", "dark")

    @Test
    fun settingsLight() = capture("settings", "light")

    @Test
    fun providerDark() = capture("provider", "dark")

    @Test
    fun providerLight() = capture("provider", "light")

    @Test
    fun stylesDark() = capture("styles", "dark")

    @Test
    fun stylesLight() = capture("styles", "light")

    @Test
    fun dictionaryDark() = capture("dictionary", "dark")

    @Test
    fun dictionaryLight() = capture("dictionary", "light")

    @Test
    fun permissionsDark() = capture("permissions", "dark")

    @Test
    fun permissionsLight() = capture("permissions", "light")

    @Test
    fun linkDark() = capture("link", "dark")

    @Test
    fun linkLight() = capture("link", "light")

    @Test
    fun syncDark() = capture("sync", "dark")

    @Test
    fun syncLight() = capture("sync", "light")

    @Test
    fun chatDark() = capture("chat", "dark")

    @Test
    fun chatLight() = capture("chat", "light")

    @Test
    fun historyDark() = capture("history", "dark")

    @Test
    fun historyLight() = capture("history", "light")

    @Test
    fun onboardingDark() = capture("onboarding", "dark")

    @Test
    fun onboardingLight() = capture("onboarding", "light")

    @Test
    fun onboardingPermissionsDark() = capture("onboarding-permissions", "dark")

    @Test
    fun onboardingDesktopDark() = capture("onboarding-desktop", "dark")

    @Test
    fun diagnosticsDark() = capture("diagnostics", "dark")

    @Test
    fun diagnosticsLight() = capture("diagnostics", "light")

    @Test
    fun galleryDark() = capture("gallery", "dark")

    @Test
    @Config(qualifiers = "w320dp-h640dp-xhdpi")
    fun homeNarrowDark() = capture("home", "dark", suffix = "narrow")

    @Test
    @Config(qualifiers = "w800dp-h1280dp-xhdpi")
    fun homeWideDark() = capture("home", "dark", suffix = "wide")

    @Test
    @Config(qualifiers = "w800dp-h1280dp-xhdpi")
    fun settingsWideLight() = capture("settings", "light", suffix = "wide")

    @Test
    @Config(qualifiers = "w800dp-h1280dp-xhdpi")
    fun onboardingWideDark() = capture("onboarding", "dark", suffix = "wide")

    @Test
    @Config(qualifiers = "w800dp-h1280dp-xhdpi")
    fun onboardingPermissionsWideDark() =
        capture("onboarding-permissions", "dark", suffix = "wide")

    @Test
    @Config(qualifiers = "w800dp-h1280dp-xhdpi")
    fun onboardingDesktopWideDark() = capture("onboarding-desktop", "dark", suffix = "wide")

    private fun capture(screen: String, theme: String, suffix: String? = null) {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val intent = Intent(context, PreviewPlaneActivity::class.java)
            .putExtra(PreviewPlaneActivity.EXTRA_SCREEN, screen)
            .putExtra(PreviewPlaneActivity.EXTRA_THEME, theme)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ActivityScenario.launch<PreviewPlaneActivity>(intent).use { scenario ->
            scenario.onActivity { activity ->
                val view = activity.window.decorView
                val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
                view.draw(Canvas(bitmap))
                assertTrue("$screen/$theme rendered an empty bitmap", bitmap.width > 0 && bitmap.height > 0)
                val pixels = IntArray(bitmap.width * bitmap.height)
                bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
                val sampledColors = (pixels.indices step 97).map { pixels[it] }.toSet()
                assertTrue("$screen/$theme rendered a blank surface", sampledColors.size > 4)
                val file = File(
                    System.getProperty("java.io.tmpdir"),
                    "mausvoice-preview-$screen-$theme${suffix?.let { "-$it" } ?: ""}.png",
                )
                file.outputStream().use { stream ->
                    bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream)
                }
                println("Preview capture: ${file.absolutePath}")
            }
        }
    }
}

class PreviewTestApplication : MausVoiceApplication() {
    override fun onCreate() {
        container = AppContainer(this, InMemorySecretStore())
    }
}
