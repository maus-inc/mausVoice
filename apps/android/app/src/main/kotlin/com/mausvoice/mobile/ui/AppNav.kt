package com.mausvoice.mobile.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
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
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

private data class TopDestination(
    val route: String,
    val label: String,
    val icon: ImageVector,
    val selectedIcon: ImageVector,
)

private val topDestinations = listOf(
    TopDestination("home", "Voice", Icons.Outlined.Mic, Icons.Filled.Mic),
    TopDestination("history", "History", Icons.Outlined.History, Icons.Filled.History),
    TopDestination("link", "Desktop", Icons.Outlined.Link, Icons.Filled.Link),
    TopDestination("settings", "Settings", Icons.Outlined.Settings, Icons.Filled.Settings),
)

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
    val currentRoute = backStackEntry?.destination?.route ?: "home"

    Scaffold(
        containerColor = mvColors().level0,
        bottomBar = {
            if (topDestinations.any { it.route == currentRoute }) {
                MvBottomBar(
                    currentRoute = currentRoute,
                    onSelect = { route ->
                        navController.navigate(route) {
                            popUpTo(navController.graph.startDestinationId) { saveState = true }
                            launchSingleTop = true
                            restoreState = true
                        }
                    },
                )
            }
        },
    ) { padding ->
        NavHost(
            navController = navController,
            startDestination = startDestination,
            modifier = Modifier.padding(padding),
        ) {
            composable("home") {
                HomeScreen(
                    viewModel = viewModel,
                    onStartDictation = onStartDictation,
                    onStopDictation = onStopDictation,
                    onOpenHistory = { navController.navigate("history") },
                    onOpenLink = { navController.navigate("link") },
                    onOpenSettings = { navController.navigate("settings") },
                    onOpenPermissions = { navController.navigate("permissions") },
                )
            }
            composable("history") {
                HistoryScreen(viewModel = viewModel)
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
                    onNavigate = { route -> navController.navigate(route) },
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

@Composable
private fun MvBottomBar(
    currentRoute: String,
    onSelect: (String) -> Unit,
) {
    val colors = mvColors()
    Column {
        HorizontalDivider(color = colors.hairline, thickness = 1.dp)
        NavigationBar(
            containerColor = colors.level1,
            tonalElevation = 0.dp,
        ) {
            topDestinations.forEach { destination ->
                val selected = currentRoute == destination.route
                NavigationBarItem(
                    selected = selected,
                    onClick = { onSelect(destination.route) },
                    icon = {
                        Icon(
                            imageVector = if (selected) destination.selectedIcon else destination.icon,
                            contentDescription = destination.label,
                        )
                    },
                    label = { Text(destination.label) },
                    colors = NavigationBarItemDefaults.colors(
                        selectedIconColor = colors.textPrimary,
                        selectedTextColor = colors.textPrimary,
                        indicatorColor = colors.level2,
                        unselectedIconColor = colors.textSecondary,
                        unselectedTextColor = colors.textSecondary,
                    ),
                )
            }
        }
    }
}
