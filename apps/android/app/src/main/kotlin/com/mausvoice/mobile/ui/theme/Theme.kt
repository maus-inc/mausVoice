package com.mausvoice.mobile.ui.theme

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mausvoice.mobile.R

/**
 * TAN Paradiso tokens, mirroring `apps/desktop/src/styles/palette.ts`. The
 * Android surface ladder and accent come from the same committed values, so
 * the phone and the desktop read as one product.
 */
@Immutable
data class MvColors(
    val level0: Color,
    val level1: Color,
    val level2: Color,
    val level3: Color,
    val raised: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val textDisabled: Color,
    val accent: Color,
    val onAccent: Color,
    val destructive: Color,
    val hairline: Color,
    val overlayScrim: Color,
)

val LightMvColors = MvColors(
    level0 = Color(0xFFF5F2ED),
    level1 = Color(0xFFFDFBF8),
    level2 = Color(0xFFECE8E1),
    level3 = Color(0xFFE0DBD2),
    raised = Color(0xFFFDFBF8),
    textPrimary = Color(0xFF1A1712),
    textSecondary = Color(0x9E1A1712),
    textDisabled = Color(0x5C1A1712),
    accent = Color(0xFF6B6760),
    onAccent = Color(0xFFF5F2ED),
    destructive = Color(0xFFB4462F),
    hairline = Color(0x141A1712),
    overlayScrim = Color(0x991A1712),
)

val DarkMvColors = MvColors(
    level0 = Color(0xFF0C0C0D),
    level1 = Color(0xFF161617),
    level2 = Color(0xFF1F1F21),
    level3 = Color(0xFF2A2A2C),
    raised = Color(0xFF2A2A2C),
    textPrimary = Color(0xFFF2F1EE),
    textSecondary = Color(0xA3F2F1EE),
    textDisabled = Color(0x61F2F1EE),
    accent = Color(0xFFC4C0B8),
    onAccent = Color(0xFF0C0C0D),
    destructive = Color(0xFFD2705A),
    hairline = Color(0x1AF2F1EE),
    overlayScrim = Color(0xCC0C0C0D),
)

val LocalMvColors = staticCompositionLocalOf { LightMvColors }

object MvMotion {
    const val instant = 100
    const val fast = 150
    val easeOut = CubicBezierEasing(0.23f, 1f, 0.32f, 1f)
}

object MvSpacing {
    val xs = 4.dp
    val sm = 8.dp
    val md = 12.dp
    val lg = 16.dp
    val gutter = 20.dp
    val xl = 24.dp
    val section = 28.dp
    val xxl = 32.dp
}

private val Satoshi = FontFamily(
    Font(R.font.satoshi_regular, FontWeight.Normal),
    Font(R.font.satoshi_medium, FontWeight.Medium),
)

private val Paradiso = FontFamily(
    Font(R.font.tan_paradiso_regular, FontWeight.Normal),
)

private val MvTypography = Typography(
    displayLarge = TextStyle(
        fontFamily = Paradiso,
        fontWeight = FontWeight.Normal,
        fontSize = 38.sp,
        lineHeight = 40.sp,
        letterSpacing = (-0.5).sp,
    ),
    displayMedium = TextStyle(
        fontFamily = Paradiso,
        fontWeight = FontWeight.Normal,
        fontSize = 31.sp,
        lineHeight = 34.sp,
        letterSpacing = (-0.3).sp,
    ),
    headlineLarge = TextStyle(
        fontFamily = Paradiso,
        fontWeight = FontWeight.Normal,
        fontSize = 28.sp,
        lineHeight = 32.sp,
        letterSpacing = (-0.2).sp,
    ),
    headlineMedium = TextStyle(
        fontFamily = Paradiso,
        fontWeight = FontWeight.Normal,
        fontSize = 24.sp,
        lineHeight = 28.sp,
        letterSpacing = (-0.1).sp,
    ),
    headlineSmall = TextStyle(
        fontFamily = Satoshi,
        fontWeight = FontWeight.Medium,
        fontSize = 24.sp,
        lineHeight = 30.sp,
        letterSpacing = (-0.3).sp,
    ),
    titleLarge = TextStyle(
        fontFamily = Satoshi,
        fontWeight = FontWeight.Medium,
        fontSize = 19.sp,
        lineHeight = 25.sp,
        letterSpacing = (-0.1).sp,
    ),
    titleMedium = TextStyle(
        fontFamily = Satoshi,
        fontWeight = FontWeight.Medium,
        fontSize = 16.sp,
        lineHeight = 22.sp,
    ),
    titleSmall = TextStyle(
        fontFamily = Satoshi,
        fontWeight = FontWeight.Medium,
        fontSize = 14.sp,
        lineHeight = 19.sp,
    ),
    bodyLarge = TextStyle(
        fontFamily = Satoshi,
        fontWeight = FontWeight.Normal,
        fontSize = 15.sp,
        lineHeight = 22.sp,
    ),
    bodyMedium = TextStyle(
        fontFamily = Satoshi,
        fontWeight = FontWeight.Normal,
        fontSize = 14.sp,
        lineHeight = 20.sp,
    ),
    bodySmall = TextStyle(
        fontFamily = Satoshi,
        fontWeight = FontWeight.Normal,
        fontSize = 12.sp,
        lineHeight = 17.sp,
    ),
    labelLarge = TextStyle(
        fontFamily = Satoshi,
        fontWeight = FontWeight.Medium,
        fontSize = 13.sp,
        lineHeight = 18.sp,
        letterSpacing = 0.1.sp,
    ),
    labelMedium = TextStyle(
        fontFamily = Satoshi,
        fontWeight = FontWeight.Medium,
        fontSize = 11.sp,
        lineHeight = 15.sp,
        letterSpacing = 0.9.sp,
    ),
    labelSmall = TextStyle(
        fontFamily = Satoshi,
        fontWeight = FontWeight.Medium,
        fontSize = 11.sp,
        lineHeight = 15.sp,
        letterSpacing = 0.2.sp,
    ),
)

private val MvShapes = Shapes(
    extraSmall = androidx.compose.foundation.shape.RoundedCornerShape(8.dp),
    small = androidx.compose.foundation.shape.RoundedCornerShape(10.dp),
    medium = androidx.compose.foundation.shape.RoundedCornerShape(14.dp),
    large = androidx.compose.foundation.shape.RoundedCornerShape(16.dp),
    extraLarge = androidx.compose.foundation.shape.RoundedCornerShape(20.dp),
)

@Composable
fun MausVoiceTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    val colors = if (darkTheme) DarkMvColors else LightMvColors
    val scheme = if (darkTheme) {
        darkColorScheme(
            primary = Color(0xFFFFFFFF),
            onPrimary = Color(0xFF1A1712),
            secondary = colors.accent,
            onSecondary = colors.onAccent,
            background = colors.level0,
            onBackground = colors.textPrimary,
            surface = colors.level1,
            onSurface = colors.textPrimary,
            surfaceVariant = colors.level2,
            onSurfaceVariant = colors.textSecondary,
            outline = colors.hairline,
            error = colors.destructive,
            onError = Color(0xFFF5F2ED),
        )
    } else {
        lightColorScheme(
            primary = Color(0xFF1A1712),
            onPrimary = Color(0xFFF5F2ED),
            secondary = colors.accent,
            onSecondary = colors.onAccent,
            background = colors.level0,
            onBackground = colors.textPrimary,
            surface = colors.level1,
            onSurface = colors.textPrimary,
            surfaceVariant = colors.level2,
            onSurfaceVariant = colors.textSecondary,
            outline = colors.hairline,
            error = colors.destructive,
            onError = Color(0xFFF5F2ED),
        )
    }
    androidx.compose.runtime.CompositionLocalProvider(LocalMvColors provides colors) {
        MaterialTheme(
            colorScheme = scheme,
            typography = MvTypography,
            shapes = MvShapes,
            content = content,
        )
    }
}

@Composable
fun mvColors(): MvColors = LocalMvColors.current
