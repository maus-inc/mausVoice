package com.mausvoice.mobile.preview

import android.graphics.drawable.ColorDrawable
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import com.mausvoice.mobile.container
import com.mausvoice.mobile.ui.screens.OnboardingScreen
import com.mausvoice.mobile.ui.components.MvScaffold
import com.mausvoice.mobile.ui.theme.MausVoiceTheme
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.MausVoiceApp
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

private data class PreviewScreen(val id: String, val label: String, val group: String)

private val previewScreens = listOf(
    PreviewScreen("gallery", "Gallery", "Preview"),
    PreviewScreen("onboarding", "Onboarding", "Preview"),
    PreviewScreen("onboarding-permissions", "Onboarding permissions", "Preview"),
    PreviewScreen("onboarding-desktop", "Onboarding desktop", "Preview"),
    PreviewScreen("home", "Dictate", "Main"),
    PreviewScreen("history", "History", "Main"),
    PreviewScreen("settings", "Settings", "Main"),
    PreviewScreen("provider", "Provider and model", "Settings"),
    PreviewScreen("styles", "Writing styles", "Settings"),
    PreviewScreen("dictionary", "Dictionary", "Settings"),
    PreviewScreen("permissions", "Permissions", "Settings"),
    PreviewScreen("link", "Link", "Desktop"),
    PreviewScreen("sync", "Sync", "Desktop"),
    PreviewScreen("chat", "Chat companion", "Desktop"),
    PreviewScreen("diagnostics", "Diagnostics", "Desktop"),
)

class PreviewPlaneActivity : ComponentActivity() {
    private val viewModel: AppViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val screen = intent.getStringExtra(EXTRA_SCREEN) ?: "gallery"
        val dark = intent.getStringExtra(EXTRA_THEME) == "dark"
        if (screen != "gallery") {
            PreviewData.seed(container())
        }
        enableEdgeToEdge()
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.setBackgroundDrawable(
            ColorDrawable(if (dark) 0xFF0C0C0D.toInt() else 0xFFF5F2ED.toInt()),
        )
        setContent {
            SideEffect {
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = !dark
                    isAppearanceLightNavigationBars = !dark
                }
            }
            MausVoiceTheme(darkTheme = dark) {
                Surface(modifier = Modifier.fillMaxSize(), color = mvColors().level0) {
                    PreviewPlane(
                        screen = screen,
                        viewModel = viewModel,
                        onOpen = { route -> open(route, dark) },
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        recreate()
    }

    private fun open(route: String, dark: Boolean) {
        startActivity(
            android.content.Intent(this, PreviewPlaneActivity::class.java)
                .putExtra(EXTRA_SCREEN, route)
                .putExtra(EXTRA_THEME, if (dark) "dark" else "light"),
        )
    }

    companion object {
        const val EXTRA_SCREEN = "preview_screen"
        const val EXTRA_THEME = "preview_theme"
    }
}

@Composable
private fun PreviewPlane(
    screen: String,
    viewModel: AppViewModel,
    onOpen: (String) -> Unit,
) {
    when (screen) {
        "gallery" -> PreviewGallery(onOpen)
        "onboarding" -> OnboardingScreen(viewModel = viewModel, onFinished = {})
        "onboarding-permissions" -> OnboardingScreen(
            viewModel = viewModel,
            onFinished = {},
            initialStep = 1,
        )
        "onboarding-desktop" -> OnboardingScreen(
            viewModel = viewModel,
            onFinished = {},
            initialStep = 2,
        )
        else -> MausVoiceApp(
            onStartDictation = {},
            onStopDictation = {},
            viewModel = viewModel,
            startDestination = screen,
            skipOnboarding = true,
        )
    }
}

@Composable
private fun PreviewGallery(onOpen: (String) -> Unit) {
    val colors = mvColors()
    Box(modifier = Modifier.fillMaxSize().safeDrawingPadding()) {
        MvScaffold(
            title = "Preview plane",
            subtitle = "Debug-only screens rendered with deterministic content",
        ) { padding ->
            LazyVerticalGrid(
                columns = GridCells.Fixed(2),
                modifier = Modifier.fillMaxSize().padding(padding),
                contentPadding = PaddingValues(MvSpacing.lg),
                horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                verticalArrangement = Arrangement.spacedBy(MvSpacing.sm),
            ) {
                items(previewScreens.filterNot { it.id == "gallery" }) { item ->
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onOpen(item.id) },
                        color = colors.level1,
                        shape = RoundedCornerShape(16.dp),
                        border = BorderStroke(1.dp, colors.hairline),
                    ) {
                        Column(
                            modifier = Modifier.padding(MvSpacing.lg),
                            verticalArrangement = Arrangement.spacedBy(MvSpacing.xs),
                        ) {
                            Text(
                                text = item.group,
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.textSecondary,
                            )
                            Text(
                                text = item.label,
                                style = MaterialTheme.typography.titleMedium,
                                color = colors.textPrimary,
                            )
                        }
                    }
                }
            }
        }
    }
}
