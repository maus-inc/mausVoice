package com.mausvoice.mobile.ui

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.mausvoice.mobile.link.LinkConnection
import com.mausvoice.mobile.ui.screens.ChatScreen
import com.mausvoice.mobile.ui.screens.DiagnosticsScreen
import com.mausvoice.mobile.ui.screens.DictionaryScreen
import com.mausvoice.mobile.ui.screens.HistoryScreen
import com.mausvoice.mobile.ui.screens.HomeScreen
import com.mausvoice.mobile.ui.screens.LinkScreen
import com.mausvoice.mobile.ui.screens.OnboardingScreen
import com.mausvoice.mobile.ui.screens.PermissionsScreen
import com.mausvoice.mobile.ui.screens.ProviderScreen
import com.mausvoice.mobile.ui.screens.SettingsScreen
import com.mausvoice.mobile.ui.screens.StylesScreen
import com.mausvoice.mobile.ui.screens.SyncScreen
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

@Composable
fun MausVoiceApp(
    onStartDictation: () -> Unit,
    onStopDictation: () -> Unit,
    viewModel: AppViewModel = viewModel(),
    startDestination: String = "home",
    skipOnboarding: Boolean = false,
) {
    if (!viewModel.onboardingDone && !skipOnboarding) {
        OnboardingScreen(viewModel = viewModel, onFinished = { })
        return
    }
    val navController = rememberNavController()
    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = tabForRoute(backStackEntry?.destination?.route ?: startDestination)
    val link by viewModel.linkStatus.collectAsStateWithLifecycle()
    val connection = link.connection
    val hasPairing = viewModel.pairedDesktop != null
    val linkLabel = when (connection) {
        is LinkConnection.Connected -> "Linked"
        is LinkConnection.Connecting -> "Linking"
        is LinkConnection.Failed -> "Offline"
        is LinkConnection.Disconnected -> if (hasPairing) "Offline" else "Not linked"
    }

    MvAppShell(
        currentRoute = currentRoute,
        linkLabel = linkLabel,
        linkConnected = connection is LinkConnection.Connected,
        onOpenLink = { navController.navigate("link") { launchSingleTop = true } },
        onSelect = { route ->
            navController.navigate(route) {
                popUpTo(navController.graph.startDestinationId) { saveState = true }
                launchSingleTop = true
                restoreState = true
            }
        },
    ) {
        NavHost(
            navController = navController,
            startDestination = startDestination,
            modifier = Modifier.fillMaxSize(),
        ) {
            composable("home") {
                HomeScreen(
                    viewModel = viewModel,
                    onStartDictation = onStartDictation,
                    onStopDictation = onStopDictation,
                    onOpenHistory = { navController.navigate("history") { launchSingleTop = true } },
                    onOpenSettings = { navController.navigate("settings") { launchSingleTop = true } },
                    onOpenPermissions = { navController.navigate("permissions") { launchSingleTop = true } },
                )
            }
            composable("history") {
                HistoryScreen(
                    viewModel = viewModel,
                    onOpenVoice = { navController.navigate("home") { launchSingleTop = true } },
                )
            }
            composable("link") {
                LinkScreen(viewModel = viewModel, onBack = null)
            }
            composable("sync") {
                SyncScreen(viewModel = viewModel, onBack = { navController.popBackStack() })
            }
            composable("settings") {
                SettingsScreen(
                    viewModel = viewModel,
                    onNavigate = { route ->
                        navController.navigate(route) { launchSingleTop = true }
                    },
                )
            }
            composable("provider") {
                ProviderScreen(viewModel = viewModel, onBack = { navController.popBackStack() })
            }
            composable("styles") {
                StylesScreen(viewModel = viewModel, onBack = { navController.popBackStack() })
            }
            composable("dictionary") {
                DictionaryScreen(viewModel = viewModel, onBack = { navController.popBackStack() })
            }
            composable("chat") {
                ChatScreen(viewModel = viewModel, onBack = { navController.popBackStack() })
            }
            composable("permissions") {
                PermissionsScreen(viewModel = viewModel, onBack = { navController.popBackStack() })
            }
            composable("diagnostics") {
                DiagnosticsScreen(viewModel = viewModel, onBack = { navController.popBackStack() })
            }
        }
    }
}

private fun tabForRoute(route: String): String = when (route) {
    "provider", "styles", "dictionary", "chat", "permissions", "diagnostics" -> "settings"
    "sync" -> "link"
    else -> route
}
