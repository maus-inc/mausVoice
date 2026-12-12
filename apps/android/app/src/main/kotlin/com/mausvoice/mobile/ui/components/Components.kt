package com.mausvoice.mobile.ui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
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
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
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
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuAnchorType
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
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.focusTarget
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mausvoice.mobile.R
import com.mausvoice.mobile.ui.theme.MvMotion
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import kotlin.math.PI
import kotlin.math.sin

@Composable
fun MvPageHeader(
    title: String,
    subtitle: String? = null,
    onBack: (() -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
    titleStyle: TextStyle? = null,
) {
    val colors = mvColors()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(
                start = if (onBack != null) MvSpacing.xs else MvSpacing.gutter,
                end = MvSpacing.gutter,
                top = MvSpacing.lg,
                bottom = MvSpacing.md,
            ),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.xs),
    ) {
        if (onBack != null) {
            IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
                Icon(
                    imageVector = Icons.AutoMirrored.Outlined.ArrowBack,
                    contentDescription = "Back",
                    tint = colors.textPrimary,
                    modifier = Modifier.size(22.dp),
                )
            }
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = titleStyle ?: MaterialTheme.typography.headlineSmall,
                color = colors.textPrimary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (subtitle != null) {
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        actions()
    }
}

@Composable
fun MvScaffold(
    title: String,
    subtitle: String? = null,
    onBack: (() -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
    snackbarHost: @Composable () -> Unit = {},
    bottomBar: @Composable () -> Unit = {},
    content: @Composable (androidx.compose.foundation.layout.PaddingValues) -> Unit,
) {
    val colors = mvColors()
    Scaffold(
        containerColor = colors.level0,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        topBar = {
            MvPageHeader(
                title = title,
                subtitle = subtitle,
                onBack = onBack,
                actions = actions,
            )
        },
        snackbarHost = snackbarHost,
        bottomBar = bottomBar,
    ) { padding ->
        val rootFocus = remember { FocusRequester() }
        LaunchedEffect(Unit) { rootFocus.requestFocus() }
        Box(
            modifier = Modifier
                .fillMaxSize()
                .focusRequester(rootFocus)
                .focusTarget(),
        ) {
            content(padding)
        }
    }
}

@Composable
fun MvScreen(
    title: String,
    subtitle: String? = null,
    onBack: (() -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
    footer: @Composable () -> Unit = {},
    content: @Composable ColumnScope.() -> Unit,
) {
    MvScaffold(
        title = title,
        subtitle = subtitle,
        onBack = onBack,
        actions = actions,
        bottomBar = footer,
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = MvSpacing.gutter)
                .padding(bottom = 48.dp),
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
fun MvSection(
    title: String,
    modifier: Modifier = Modifier,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
    trailing: @Composable (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = mvColors()
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(MvSpacing.sm),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = MvSpacing.xs),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
        ) {
            Text(
                text = title,
                style = sectionTitleStyle(),
                color = colors.textPrimary,
                modifier = Modifier.weight(1f),
            )
            if (trailing != null) {
                trailing()
            } else if (actionLabel != null && onAction != null) {
                Text(
                    text = actionLabel,
                    style = MaterialTheme.typography.labelLarge,
                    color = colors.textSecondary,
                    modifier = Modifier
                        .clip(MaterialTheme.shapes.small)
                        .clickable(role = Role.Button, onClick = onAction)
                        .minimumInteractiveComponentSize()
                        .padding(horizontal = MvSpacing.xs, vertical = 4.dp),
                )
            }
        }
        Column(
            verticalArrangement = Arrangement.spacedBy(MvSpacing.md),
            content = content,
        )
    }
}

@Composable
private fun sectionTitleStyle(): TextStyle =
    MaterialTheme.typography.titleLarge.copy(
        fontSize = 17.sp,
        lineHeight = 23.sp,
        letterSpacing = (-0.1).sp,
    )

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
                checkedThumbColor = colors.level0,
                checkedTrackColor = colors.textPrimary,
                checkedBorderColor = colors.textPrimary,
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
fun MvSaveFooter(
    label: String,
    saved: Boolean,
    error: String?,
    onSave: () -> Unit,
) {
    val colors = mvColors()
    Surface(color = colors.level0) {
        Column(modifier = Modifier.fillMaxWidth()) {
            MvDivider()
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = MvSpacing.gutter, vertical = MvSpacing.md),
                verticalArrangement = Arrangement.spacedBy(MvSpacing.xs),
            ) {
                if (saved) {
                    Text(
                        text = "Saved.",
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.textSecondary,
                    )
                }
                error?.let { message ->
                    Text(
                        text = message,
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.destructive,
                    )
                }
                MvPrimaryButton(
                    text = label,
                    onClick = onSave,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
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
    contentPadding: PaddingValues = ButtonDefaults.TextButtonContentPadding,
) {
    TextButton(
        onClick = onClick,
        modifier = modifier,
        enabled = enabled,
        contentPadding = contentPadding,
    ) {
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

data class MvSelectOption(
    val id: String,
    val label: String,
    val detail: String? = null,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MvSelectField(
    label: String,
    selectedId: String,
    options: List<MvSelectOption>,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = mvColors()
    val focusManager = LocalFocusManager.current
    var expanded by remember { mutableStateOf(false) }
    val selected = options.firstOrNull { it.id == selectedId }
    ExposedDropdownMenuBox(
        expanded = expanded,
        onExpandedChange = { expanded = it },
        modifier = modifier.fillMaxWidth(),
    ) {
        OutlinedTextField(
            value = selected?.label.orEmpty(),
            onValueChange = {},
            readOnly = true,
            label = { Text(label, style = MaterialTheme.typography.bodySmall) },
            trailingIcon = {
                ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded)
            },
            modifier = Modifier
                .menuAnchor(MenuAnchorType.PrimaryNotEditable)
                .fillMaxWidth(),
            shape = MaterialTheme.shapes.medium,
            textStyle = MaterialTheme.typography.bodyLarge,
            colors = OutlinedTextFieldDefaults.colors(
                focusedContainerColor = colors.level1,
                unfocusedContainerColor = colors.level1,
                focusedBorderColor = colors.textPrimary,
                unfocusedBorderColor = colors.hairline,
                focusedLabelColor = colors.textPrimary,
                unfocusedLabelColor = colors.textSecondary,
                focusedTextColor = colors.textPrimary,
                unfocusedTextColor = colors.textPrimary,
            ),
        )
        ExposedDropdownMenu(
            expanded = expanded,
            onDismissRequest = {
                expanded = false
                focusManager.clearFocus()
            },
            containerColor = colors.level1,
        ) {
            options.forEach { option ->
                DropdownMenuItem(
                    text = {
                        Column {
                            Text(
                                text = option.label,
                                style = MaterialTheme.typography.bodyLarge,
                                color = colors.textPrimary,
                            )
                            if (option.detail != null) {
                                Text(
                                    text = option.detail,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.textSecondary,
                                )
                            }
                        }
                    },
                    trailingIcon = if (option.id == selectedId) {
                        {
                            Icon(
                                imageVector = Icons.Outlined.Check,
                                contentDescription = null,
                                tint = colors.textPrimary,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    } else {
                        null
                    },
                    onClick = {
                        onSelect(option.id)
                        expanded = false
                        focusManager.clearFocus()
                    },
                )
            }
        }
    }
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
fun MvWordmark(modifier: Modifier = Modifier) {
    Text(
        text = "mausVoice",
        style = MaterialTheme.typography.headlineMedium.copy(fontSize = 20.sp),
        color = mvColors().textPrimary,
        modifier = modifier,
    )
}

@Composable
fun MvMetric(
    value: String,
    label: String,
    modifier: Modifier = Modifier,
) {
    val colors = mvColors()
    Surface(
        modifier = modifier,
        color = colors.level1,
        shape = MaterialTheme.shapes.medium,
        border = BorderStroke(1.dp, colors.hairline),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = MvSpacing.md, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = value,
                style = MaterialTheme.typography.headlineSmall.copy(
                    fontSize = 22.sp,
                    fontFeatureSettings = "tnum",
                ),
                color = colors.textPrimary,
                maxLines = 1,
            )
            Text(
                text = label,
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
fun MvTransportButton(
    recording: Boolean,
    busy: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = mvColors()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) 0.96f else 1f,
        animationSpec = tween(MvMotion.instant, easing = MvMotion.easeOut),
        label = "transport-press",
    )
    Box(
        modifier = modifier
            .size(56.dp)
            .scale(scale),
        contentAlignment = Alignment.Center,
    ) {
        if (recording) {
            Box(
                modifier = Modifier
                    .size(56.dp)
                    .border(2.dp, colors.accent, CircleShape),
            )
        }
        Box(
            modifier = Modifier
                .size(48.dp)
                .clip(CircleShape)
                .background(colors.textPrimary)
                .clickable(
                    enabled = !busy,
                    interactionSource = interaction,
                    indication = ripple(bounded = false, radius = 28.dp),
                    role = Role.Button,
                    onClick = onClick,
                )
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
                    modifier = Modifier.size(22.dp),
                    color = colors.level0,
                    strokeWidth = 2.dp,
                )
            } else {
                Icon(
                    imageVector = if (recording) Icons.Filled.Stop else Icons.Filled.Mic,
                    contentDescription = null,
                    tint = colors.level0,
                    modifier = Modifier.size(22.dp),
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
                activeTickColor = colors.textSecondary.copy(alpha = 0.45f),
                inactiveTickColor = colors.textDisabled.copy(alpha = 0.45f),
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
            .clip(MaterialTheme.shapes.small)
            .background(colors.level2)
            .padding(3.dp),
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        options.forEachIndexed { index, option ->
            val selected = index == selectedIndex
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(MaterialTheme.shapes.extraSmall)
                    .background(if (selected) colors.raised else Color.Transparent)
                    .clickable(role = Role.Tab, onClick = { onSelect(index) })
                    .defaultMinSize(minHeight = 48.dp)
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
