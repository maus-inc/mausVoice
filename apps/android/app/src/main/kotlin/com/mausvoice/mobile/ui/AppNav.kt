package com.mausvoice.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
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
import com.mausvoice.mobile.ui.theme.MvSpacing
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
    Surface(color = colors.level0) {
        Column {
            HorizontalDivider(color = colors.hairline, thickness = 1.dp)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = MvSpacing.xs, vertical = 6.dp),
            ) {
                topDestinations.forEach { destination ->
                    val selected = currentRoute == destination.route
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(12.dp))
                            .selectable(
                                selected = selected,
                                role = Role.Tab,
                                onClick = { onSelect(destination.route) },
                            )
                            .padding(vertical = 6.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Box(
                            modifier = Modifier
                                .width(if (selected) 22.dp else 2.dp)
                                .height(2.dp)
                                .clip(CircleShape)
                                .background(if (selected) colors.textPrimary else Color.Transparent),
                        )
                        Spacer(modifier = Modifier.height(7.dp))
                        Icon(
                            imageVector = if (selected) {
                                destination.selectedIcon
                            } else {
                                destination.icon
                            },
                            contentDescription = destination.label,
                            tint = if (selected) colors.textPrimary else colors.textSecondary,
                            modifier = Modifier.size(22.dp),
                        )
                        Spacer(modifier = Modifier.height(3.dp))
                        Text(
                            text = destination.label,
                            style = MaterialTheme.typography.labelSmall,
                            color = if (selected) colors.textPrimary else colors.textSecondary,
                        )
                    }
                }
            }
        }
    }
}
