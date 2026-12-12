package com.mausvoice.mobile.ui

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.mausvoice.mobile.ui.components.MvBrandMark
import com.mausvoice.mobile.ui.components.MvStatusPill
import com.mausvoice.mobile.ui.components.MvWordmark
import com.mausvoice.mobile.ui.theme.MvMotion
import com.mausvoice.mobile.ui.theme.mvColors

data class MvDestination(
    val route: String,
    val label: String,
    val icon: ImageVector,
)

val mvDestinations = listOf(
    MvDestination("home", "Voice", Icons.Outlined.Mic),
    MvDestination("history", "History", Icons.Outlined.History),
    MvDestination("link", "Desktop", Icons.Outlined.Link),
    MvDestination("settings", "Settings", Icons.Outlined.Settings),
)

@Composable
fun MvAppShell(
    currentRoute: String,
    linkLabel: String,
    linkConnected: Boolean,
    onOpenLink: () -> Unit,
    onSelect: (String) -> Unit,
    content: @Composable () -> Unit,
) {
    val colors = mvColors()
    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.level0)
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding(),
    ) {
        val wide = maxWidth >= 600.dp
        Column(modifier = Modifier.fillMaxSize()) {
            MvTopBar(
                linkLabel = linkLabel,
                linkConnected = linkConnected,
                onOpenLink = onOpenLink,
            )
            if (wide) {
                Row(modifier = Modifier.fillMaxSize()) {
                    MvNavigationRail(currentRoute = currentRoute, onSelect = onSelect)
                    Box(
                        modifier = Modifier
                            .width(1.dp)
                            .fillMaxHeight()
                            .background(colors.hairline),
                    )
                    MvContentFrame(modifier = Modifier.weight(1f), content = content)
                }
            } else {
                MvContentFrame(modifier = Modifier.weight(1f), content = content)
                MvNavigationStrip(currentRoute = currentRoute, onSelect = onSelect)
            }
        }
    }
}

@Composable
private fun MvContentFrame(
    modifier: Modifier,
    content: @Composable () -> Unit,
) {
    Box(modifier = modifier, contentAlignment = Alignment.TopCenter) {
        Box(
            modifier = Modifier
                .widthIn(max = 680.dp)
                .fillMaxWidth()
                .fillMaxHeight(),
        ) {
            content()
        }
    }
}

@Composable
private fun MvTopBar(
    linkLabel: String,
    linkConnected: Boolean,
    onOpenLink: () -> Unit,
) {
    val colors = mvColors()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(56.dp)
            .padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        MvBrandMark(size = 24.dp)
        Spacer(modifier = Modifier.width(10.dp))
        MvWordmark()
        Spacer(modifier = Modifier.weight(1f))
        MvStatusPill(
            text = linkLabel,
            active = linkConnected,
            modifier = Modifier
                .minimumInteractiveComponentSize()
                .clip(CircleShape)
                .clickable(role = Role.Button, onClick = onOpenLink)
                .semantics { contentDescription = "Desktop link, $linkLabel" },
        )
    }
}

@Composable
private fun MvNavigationStrip(
    currentRoute: String,
    onSelect: (String) -> Unit,
) {
    val colors = mvColors()
    Column {
        HorizontalDivider(color = colors.hairline, thickness = 1.dp)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            mvDestinations.forEach { destination ->
                val selected = destination.route == currentRoute
                val background by animateColorAsState(
                    targetValue = if (selected) colors.textPrimary else Color.Transparent,
                    animationSpec = tween(MvMotion.fast, easing = MvMotion.easeOut),
                    label = "nav-strip-background",
                )
                val contentColor by animateColorAsState(
                    targetValue = if (selected) colors.level0 else colors.textSecondary,
                    animationSpec = tween(MvMotion.fast, easing = MvMotion.easeOut),
                    label = "nav-strip-content",
                )
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .height(56.dp)
                        .clip(MaterialTheme.shapes.small)
                        .background(background)
                        .selectable(
                            selected = selected,
                            role = Role.Tab,
                            onClick = { onSelect(destination.route) },
                        ),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Icon(
                        imageVector = destination.icon,
                        contentDescription = null,
                        tint = contentColor,
                        modifier = Modifier.size(22.dp),
                    )
                    Spacer(modifier = Modifier.height(3.dp))
                    Text(
                        text = destination.label,
                        style = MaterialTheme.typography.labelMedium,
                        color = contentColor,
                    )
                }
            }
        }
    }
}

@Composable
private fun MvNavigationRail(
    currentRoute: String,
    onSelect: (String) -> Unit,
) {
    val colors = mvColors()
    Column(
        modifier = Modifier
            .width(208.dp)
            .fillMaxHeight()
            .padding(horizontal = 8.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        mvDestinations.filterNot { it.route == "settings" }.forEach { destination ->
            MvRailItem(
                destination = destination,
                selected = destination.route == currentRoute,
                onClick = { onSelect(destination.route) },
            )
        }
        Spacer(modifier = Modifier.weight(1f))
        HorizontalDivider(color = colors.hairline, thickness = 1.dp)
        Spacer(modifier = Modifier.height(8.dp))
        mvDestinations.first { it.route == "settings" }.let { destination ->
            MvRailItem(
                destination = destination,
                selected = destination.route == currentRoute,
                onClick = { onSelect(destination.route) },
            )
        }
    }
}

@Composable
private fun MvRailItem(
    destination: MvDestination,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val colors = mvColors()
    val background by animateColorAsState(
        targetValue = if (selected) colors.textPrimary else Color.Transparent,
        animationSpec = tween(MvMotion.fast, easing = MvMotion.easeOut),
        label = "rail-background",
    )
    val contentColor by animateColorAsState(
        targetValue = if (selected) colors.level0 else colors.textSecondary,
        animationSpec = tween(MvMotion.fast, easing = MvMotion.easeOut),
        label = "rail-content",
    )
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .clip(MaterialTheme.shapes.small)
            .background(background)
            .selectable(
                selected = selected,
                role = Role.Tab,
                onClick = onClick,
            )
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(
            imageVector = destination.icon,
            contentDescription = null,
            tint = contentColor,
            modifier = Modifier.size(20.dp),
        )
        Text(
            text = destination.label,
            style = MaterialTheme.typography.labelLarge,
            color = contentColor,
        )
    }
}
