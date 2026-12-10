package com.mausvoice.mobile.ui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mausvoice.mobile.R
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import kotlin.math.PI
import kotlin.math.sin

@Composable
fun MvScaffold(
    title: String,
    subtitle: String? = null,
    eyebrow: String? = null,
    onBack: (() -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
    snackbarHost: @Composable () -> Unit = {},
    content: @Composable (androidx.compose.foundation.layout.PaddingValues) -> Unit,
) {
    val colors = mvColors()
    Scaffold(
        containerColor = colors.level0,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        topBar = {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(
                        start = if (onBack != null) MvSpacing.xs else MvSpacing.gutter,
                        end = MvSpacing.gutter,
                        top = MvSpacing.md,
                        bottom = MvSpacing.md,
                    ),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(MvSpacing.xs),
            ) {
                if (onBack != null) {
                    IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Outlined.ArrowBack,
                            contentDescription = "Back",
                            tint = colors.textPrimary,
                        )
                    }
                }
                Column(modifier = Modifier.weight(1f)) {
                    if (eyebrow != null) {
                        Text(
                            text = eyebrow.uppercase(),
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.textSecondary,
                            maxLines = 1,
                        )
                    }
                    Text(
                        text = title,
                        style = MaterialTheme.typography.headlineSmall,
                        color = colors.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (subtitle != null) {
                        Text(
                            text = subtitle,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textSecondary,
                            maxLines = 2,
                        )
                    }
                }
                actions()
            }
        },
        snackbarHost = snackbarHost,
    ) { padding ->
        content(padding)
    }
}

@Composable
fun MvScreen(
    title: String,
    subtitle: String? = null,
    eyebrow: String? = null,
    onBack: (() -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
    content: @Composable ColumnScope.() -> Unit,
) {
    MvScaffold(
        title = title,
        subtitle = subtitle,
        eyebrow = eyebrow,
        onBack = onBack,
        actions = actions,
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = MvSpacing.gutter)
                .padding(top = MvSpacing.xs, bottom = 48.dp),
            verticalArrangement = Arrangement.spacedBy(MvSpacing.section),
        ) {
            content()
            Spacer(modifier = Modifier.height(MvSpacing.sm))
        }
    }
}

@Composable
fun MvBrandMark(size: androidx.compose.ui.unit.Dp, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(size * 0.24f)
    Box(
        modifier = modifier
            .size(size)
            .clip(shape)
            .border(1.dp, mvColors().hairline, shape),
    ) {
        Image(
            painter = painterResource(R.drawable.mv_logo),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
        )
    }
}

@Composable
fun MvBrandLockup(modifier: Modifier = Modifier, markSize: androidx.compose.ui.unit.Dp = 30.dp) {
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
    ) {
        MvBrandMark(markSize)
        Text(
            text = "mausVoice",
            style = MaterialTheme.typography.headlineMedium,
            color = mvColors().textPrimary,
        )
    }
}

@Composable
fun MvSectionHeader(
    title: String,
    modifier: Modifier = Modifier,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
) {
    val colors = mvColors()
    Row(
        modifier = modifier.fillMaxWidth().padding(horizontal = MvSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = title.uppercase(),
            style = MaterialTheme.typography.labelMedium,
            color = colors.textSecondary,
        )
        if (actionLabel != null && onAction != null) {
            Text(
                text = actionLabel,
                style = MaterialTheme.typography.labelLarge,
                color = colors.textPrimary,
                modifier = Modifier
                    .minimumInteractiveComponentSize()
                    .clip(MaterialTheme.shapes.small)
                    .clickable(role = Role.Button, onClick = onAction)
                    .padding(horizontal = MvSpacing.xs, vertical = 4.dp),
            )
        }
    }
}

@Composable
fun MvStat(value: String, label: String, modifier: Modifier = Modifier) {
    val colors = mvColors()
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Text(
            text = value,
            style = MaterialTheme.typography.headlineSmall.copy(
                fontSize = 24.sp,
                fontFeatureSettings = "tnum",
            ),
            color = colors.textPrimary,
            maxLines = 1,
        )
        Text(
            text = label.uppercase(),
            style = MaterialTheme.typography.labelSmall,
            color = colors.textSecondary,
            maxLines = 1,
        )
    }
}

@Composable
fun MvFilterPill(
    text: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = mvColors()
    Box(
        modifier = modifier
            .minimumInteractiveComponentSize()
            .clip(CircleShape)
            .clickable(role = Role.Tab, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            color = if (selected) colors.textPrimary else Color.Transparent,
            contentColor = if (selected) colors.level0 else colors.textSecondary,
            shape = CircleShape,
            border = BorderStroke(1.dp, if (selected) Color.Transparent else colors.hairline),
        ) {
            Box(
                modifier = Modifier
                    .defaultMinSize(minHeight = 36.dp)
                    .padding(horizontal = 14.dp, vertical = 7.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = text,
                    style = MaterialTheme.typography.labelLarge,
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
fun MvCard(
    modifier: Modifier = Modifier,
    contentPadding: PaddingValues = PaddingValues(MvSpacing.lg),
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = mvColors()
    Surface(
        modifier = modifier.fillMaxWidth(),
        color = colors.level1,
        shape = MaterialTheme.shapes.medium,
        border = BorderStroke(1.dp, colors.hairline),
    ) {
        Column(modifier = Modifier.padding(contentPadding), content = content)
    }
}

@Composable
fun MvGroup(
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = mvColors()
    Surface(
        modifier = modifier.fillMaxWidth(),
        color = colors.level1,
        shape = MaterialTheme.shapes.medium,
        border = BorderStroke(1.dp, colors.hairline),
    ) {
        Column(content = content)
    }
}

@Composable
fun MvDivider() {
    HorizontalDivider(color = mvColors().hairline, thickness = 1.dp)
}

@Composable
fun MvSectionLabel(
    text: String,
    modifier: Modifier = Modifier,
    uppercase: Boolean = true,
) {
    Text(
        text = if (uppercase) text.uppercase() else text,
        style = MaterialTheme.typography.labelMedium,
        color = mvColors().textSecondary,
        modifier = modifier.padding(horizontal = MvSpacing.xs),
    )
}

@Composable
fun MvSettingsRow(
    title: String,
    subtitle: String? = null,
    icon: ImageVector? = null,
    trailing: @Composable (() -> Unit)? = null,
    onClick: (() -> Unit)? = null,
    destructive: Boolean = false,
) {
    val colors = mvColors()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 60.dp)
            .then(
                if (onClick != null) {
                    Modifier.clickable(role = Role.Button, onClick = onClick)
                } else {
                    Modifier
                },
            )
            .padding(horizontal = MvSpacing.lg, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.md),
    ) {
        if (icon != null) {
            Box(modifier = Modifier.width(24.dp), contentAlignment = Alignment.Center) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = if (destructive) colors.destructive else colors.textSecondary,
                    modifier = Modifier.size(21.dp),
                )
            }
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Medium,
                color = if (destructive) colors.destructive else colors.textPrimary,
            )
            if (subtitle != null) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
                )
            }
        }
        if (trailing != null) {
            trailing()
        } else if (onClick != null) {
            Icon(
                imageVector = Icons.Outlined.ChevronRight,
                contentDescription = null,
                tint = colors.textDisabled,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

@Composable
fun MvToggleRow(
    title: String,
    subtitle: String? = null,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    icon: ImageVector? = null,
    enabled: Boolean = true,
) {
    val colors = mvColors()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 64.dp)
            .toggleable(
                value = checked,
                enabled = enabled,
                role = Role.Switch,
                onValueChange = onCheckedChange,
            )
            .padding(horizontal = MvSpacing.lg, vertical = MvSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.md),
    ) {
        if (icon != null) {
            Box(modifier = Modifier.width(24.dp), contentAlignment = Alignment.Center) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = colors.textSecondary,
                    modifier = Modifier.size(21.dp),
                )
            }
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge,
                color = if (enabled) colors.textPrimary else colors.textDisabled,
            )
            if (subtitle != null) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
                )
            }
        }
        Switch(
            checked = checked,
            onCheckedChange = null,
            enabled = enabled,
            colors = SwitchDefaults.colors(
                checkedThumbColor = colors.textPrimary,
                checkedTrackColor = colors.level3,
                checkedBorderColor = colors.hairline,
                uncheckedThumbColor = colors.textSecondary,
                uncheckedTrackColor = colors.level2,
                uncheckedBorderColor = colors.hairline,
            ),
        )
    }
}

@Composable
fun MvPrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    MvButtonBase(
        text = text,
        onClick = onClick,
        modifier = modifier,
        enabled = enabled,
        containerColor = MaterialTheme.colorScheme.primary,
        contentColor = MaterialTheme.colorScheme.onPrimary,
        disabledContainerColor = mvColors().level2,
        disabledContentColor = mvColors().textDisabled,
    )
}

@Composable
fun MvSecondaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    MvButtonBase(
        text = text,
        onClick = onClick,
        modifier = modifier,
        enabled = enabled,
        containerColor = mvColors().level1,
        contentColor = mvColors().textPrimary,
        disabledContainerColor = mvColors().level1,
        disabledContentColor = mvColors().textDisabled,
        border = BorderStroke(1.dp, mvColors().hairline),
    )
}

@Composable
private fun MvButtonBase(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier,
    enabled: Boolean,
    containerColor: Color,
    contentColor: Color,
    disabledContainerColor: Color,
    disabledContentColor: Color,
    border: BorderStroke? = null,
) {
    Button(
        onClick = onClick,
        modifier = modifier.fillMaxWidth().height(52.dp),
        enabled = enabled,
        shape = MaterialTheme.shapes.medium,
        border = border,
        colors = ButtonDefaults.buttonColors(
            containerColor = containerColor,
            contentColor = contentColor,
            disabledContainerColor = disabledContainerColor,
            disabledContentColor = disabledContentColor,
        ),
    ) {
        Text(text = text, style = MaterialTheme.typography.labelLarge)
    }
}

@Composable
fun MvTextButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    color: Color? = null,
) {
    TextButton(onClick = onClick, modifier = modifier, enabled = enabled) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelLarge,
            color = when {
                !enabled -> mvColors().textDisabled
                color != null -> color
                else -> mvColors().textPrimary
            },
        )
    }
}

@Composable
fun MvTextField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    singleLine: Boolean = true,
    minLines: Int = 1,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    enabled: Boolean = true,
    keyboardType: androidx.compose.ui.text.input.KeyboardType = androidx.compose.ui.text.input.KeyboardType.Text,
    leadingIcon: @Composable (() -> Unit)? = null,
    containerColor: Color? = null,
) {
    val colors = mvColors()
    val fieldContainer = containerColor ?: colors.level1
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier.fillMaxWidth(),
        label = { Text(label, style = MaterialTheme.typography.bodySmall) },
        leadingIcon = leadingIcon,
        placeholder = placeholder?.let {
            { Text(it, style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary) }
        },
        singleLine = singleLine,
        minLines = minLines,
        enabled = enabled,
        textStyle = MaterialTheme.typography.bodyLarge,
        visualTransformation = visualTransformation,
        shape = MaterialTheme.shapes.medium,
        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(
            keyboardType = keyboardType,
        ),
        colors = OutlinedTextFieldDefaults.colors(
            focusedContainerColor = fieldContainer,
            unfocusedContainerColor = fieldContainer,
            disabledContainerColor = fieldContainer,
            focusedBorderColor = colors.textPrimary,
            unfocusedBorderColor = colors.hairline,
            disabledBorderColor = colors.hairline,
            focusedLabelColor = colors.textPrimary,
            unfocusedLabelColor = colors.textSecondary,
            cursorColor = colors.textPrimary,
            focusedTextColor = colors.textPrimary,
            unfocusedTextColor = colors.textPrimary,
        ),
    )
}

@Composable
fun MvStatusPill(text: String, active: Boolean, modifier: Modifier = Modifier) {
    val colors = mvColors()
    Surface(
        modifier = modifier,
        color = colors.level2,
        shape = CircleShape,
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(6.dp)
                    .clip(CircleShape)
                    .background(if (active) colors.textPrimary else colors.textDisabled),
            )
            Text(
                text = text,
                style = MaterialTheme.typography.labelSmall,
                color = if (active) colors.textPrimary else colors.textSecondary,
            )
        }
    }
}

@Composable
fun MvEmptyState(title: String, body: String, icon: ImageVector? = null) {
    val colors = mvColors()
    Column(
        modifier = Modifier.fillMaxWidth().padding(vertical = MvSpacing.xxl),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(MvSpacing.sm),
    ) {
        if (icon != null) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = colors.textDisabled,
                modifier = Modifier.size(24.dp),
            )
        }
        Text(
            title,
            style = MaterialTheme.typography.titleMedium,
            color = colors.textPrimary,
            textAlign = TextAlign.Center,
        )
        Text(
            body,
            style = MaterialTheme.typography.bodyMedium,
            color = colors.textSecondary,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(horizontal = MvSpacing.xl),
        )
    }
}

@Composable
fun MvDetailRow(label: String, value: String) {
    val colors = mvColors()
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.Top,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = colors.textSecondary,
            modifier = Modifier.weight(0.9f),
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodySmall,
            color = colors.textPrimary,
            textAlign = TextAlign.End,
            modifier = Modifier.weight(1.1f),
        )
    }
}

@Composable
fun MvEyebrow(text: String, modifier: Modifier = Modifier) {
    Text(
        text = text.uppercase(),
        style = MaterialTheme.typography.labelMedium,
        color = mvColors().textSecondary,
        modifier = modifier,
    )
}

@Composable
fun MvRecordButton(
    recording: Boolean,
    busy: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = mvColors()
    val pulseScale = if (recording) {
        val pulse = rememberInfiniteTransition(label = "record-pulse")
        val scale by pulse.animateFloat(
            initialValue = 1f,
            targetValue = 1.08f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 1100, easing = LinearEasing),
                repeatMode = RepeatMode.Reverse,
            ),
            label = "record-pulse-scale",
        )
        scale
    } else {
        1f
    }
    Box(
        modifier = modifier.size(112.dp),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(104.dp)
                .scale(pulseScale)
                .border(1.dp, colors.hairline, CircleShape),
        )
        Box(
            modifier = Modifier
                .size(88.dp)
                .clip(CircleShape)
                .background(colors.textPrimary)
                .clickable(enabled = !busy, role = Role.Button, onClick = onClick)
                .semantics {
                    contentDescription = when {
                        recording -> "Stop dictation"
                        busy -> "Working"
                        else -> "Start dictation"
                    }
                },
            contentAlignment = Alignment.Center,
        ) {
            if (busy) {
                CircularProgressIndicator(
                    modifier = Modifier.size(34.dp),
                    color = colors.level0,
                    strokeWidth = 2.dp,
                )
            } else {
                Icon(
                    imageVector = if (recording) Icons.Filled.Stop else Icons.Filled.Mic,
                    contentDescription = null,
                    tint = colors.level0,
                    modifier = Modifier.size(34.dp),
                )
            }
        }
    }
}

@Composable
fun MvAccessibilityDisclosureDialog(
    onDismiss: () -> Unit,
    onContinue: () -> Unit,
) {
    val colors = mvColors()
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Before you turn on the field helper") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
                Text(
                    "mausVoice uses Android's accessibility service for one narrow purpose: to notice when a normal editable field is focused, show the floating control beside it, and insert the transcript you asked for.",
                )
                Text(
                    "It watches focus, selection and window changes so it knows which editable field you are in. When you finish a take it reads that field's current text and selection, then inserts your transcript into the same field. It does not read keystrokes, collect unrelated screen content, or keep the text of other apps. It skips password, numeric and other sensitive fields. Payment-field detection is best effort, so do not dictate card numbers. You can turn it off at any time in Android Settings.",
                )
                Text(
                    "mausVoice is not a replacement keyboard and never asks to become your default input method.",
                )
            }
        },
        confirmButton = {
            TextButton(onClick = onContinue) {
                Text("I understand, open settings", color = colors.textPrimary)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Not now") }
        },
        containerColor = colors.level1,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
    )
}

@Composable
fun MvInlineNote(text: String) {
    val colors = mvColors()
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
        verticalAlignment = Alignment.Top,
    ) {
        Box(
            modifier = Modifier
                .padding(top = 6.dp)
                .size(6.dp)
                .clip(CircleShape)
                .background(colors.accent),
        )
        Text(
            text = text,
            style = MaterialTheme.typography.bodySmall,
            color = colors.textSecondary,
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MvSliderRow(
    title: String,
    valueText: String,
    value: Float,
    onValueChange: (Float) -> Unit,
    valueRange: ClosedFloatingPointRange<Float>,
    modifier: Modifier = Modifier,
    steps: Int = 0,
    icon: ImageVector? = null,
    enabled: Boolean = true,
) {
    val colors = mvColors()
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = MvSpacing.lg, vertical = MvSpacing.sm),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(MvSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (icon != null) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = colors.textSecondary,
                    modifier = Modifier.size(22.dp),
                )
            }
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textPrimary,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = valueText,
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
            )
        }
        Slider(
            value = value,
            onValueChange = onValueChange,
            valueRange = valueRange,
            steps = steps,
            enabled = enabled,
            modifier = Modifier.padding(start = if (icon != null) 34.dp else 0.dp),
            colors = SliderDefaults.colors(
                thumbColor = colors.textPrimary,
                activeTrackColor = colors.accent,
                inactiveTrackColor = colors.level3,
            ),
            thumb = {
                Box(
                    modifier = Modifier
                        .size(20.dp)
                        .clip(CircleShape)
                        .background(colors.textPrimary),
                )
            },
        )
    }
}

@Composable
fun MvSegmentedControl(
    options: List<String>,
    selectedIndex: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = mvColors()
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(colors.level2)
            .padding(3.dp),
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        options.forEachIndexed { index, option ->
            val selected = index == selectedIndex
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (selected) colors.raised else Color.Transparent)
                    .clickable(role = Role.Tab, onClick = { onSelect(index) })
                    .defaultMinSize(minHeight = 40.dp)
                    .padding(horizontal = MvSpacing.sm, vertical = MvSpacing.sm),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = option,
                    style = MaterialTheme.typography.labelLarge,
                    color = if (selected) colors.textPrimary else colors.textSecondary,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}

@Composable
fun MvWaveform(
    active: Boolean,
    modifier: Modifier = Modifier,
    bars: Int = 32,
) {
    val colors = mvColors()
    if (active) {
        val transition = rememberInfiniteTransition(label = "waveform")
        val phase by transition.animateFloat(
            initialValue = 0f,
            targetValue = (2 * PI).toFloat(),
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 1200, easing = LinearEasing),
                repeatMode = RepeatMode.Restart,
            ),
            label = "waveform-phase",
        )
        MvWaveformCanvas(
            colors = colors,
            phase = phase,
            active = true,
            bars = bars,
            modifier = modifier,
        )
    } else {
        MvWaveformCanvas(
            colors = colors,
            phase = 0f,
            active = false,
            bars = bars,
            modifier = modifier,
        )
    }
}

@Composable
private fun MvWaveformCanvas(
    colors: com.mausvoice.mobile.ui.theme.MvColors,
    phase: Float,
    active: Boolean,
    bars: Int,
    modifier: Modifier,
) {
    Canvas(modifier = modifier.fillMaxWidth()) {
        val gap = 3.dp.toPx()
        val barWidth = 2.5f.dp.toPx()
        val slot = barWidth + gap
        val count = (size.width / slot).toInt().coerceAtLeast(8).coerceAtMost(bars)
        val startX = (size.width - (count * slot - gap)) / 2f
        val centerY = size.height / 2f
        val tint = if (active) colors.textPrimary else colors.textDisabled
        repeat(count) { index ->
            val wave = if (active) {
                val offset = index.toFloat() / count * (2 * PI).toFloat()
                (0.22f + 0.30f * (0.5f + 0.5f * sin(phase + offset))).coerceIn(0.12f, 1f)
            } else {
                val pattern = floatArrayOf(0.20f, 0.34f, 0.26f, 0.44f, 0.30f, 0.22f, 0.38f, 0.26f)
                pattern[index % pattern.size]
            }
            val barHeight = size.height * wave
            val left = startX + index * slot
            drawRoundRect(
                color = tint,
                topLeft = Offset(left, centerY - barHeight / 2f),
                size = Size(barWidth, barHeight),
                cornerRadius = CornerRadius(barWidth / 2f, barWidth / 2f),
            )
        }
    }
}
