package com.mausvoice.mobile.service

import android.content.Context
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.util.AttributeSet
import android.util.TypedValue
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import androidx.core.content.ContextCompat
import androidx.core.content.res.ResourcesCompat
import com.mausvoice.mobile.R
import com.mausvoice.mobile.core.DictationState
import kotlin.math.abs
import kotlin.math.sin

/**
 * The keyboard-adjacent control. It mirrors the desktop pill geometry at rest:
 * a 120 x 32 dp capsule, a 16 dp radius, a 60 percent ink fill and a 30 percent
 * hairline. Idle shows the product mark and wordmark. Recording replaces them
 * with the same three-layer waveform the desktop pill draws.
 */
class FloatingControlView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : View(context, attrs) {
    var sizeDp: Int = 56
        set(value) {
            field = value.coerceIn(44, 72)
            requestLayout()
            invalidate()
        }
    var opacity: Float = 0.86f
        set(value) {
            field = value.coerceIn(0.4f, 1f)
            invalidate()
        }
    var showIdleDot: Boolean = true
        set(value) {
            field = value
            invalidate()
        }

    var state: DictationState = DictationState.Idle
        set(value) {
            field = value
            contentDescription = descriptionFor(value)
            invalidate()
        }

    var onTap: (() -> Unit)? = null
    var onDrag: ((Float, Float) -> Unit)? = null
    var onDragEnd: ((Float, Float) -> Unit)? = null

    private val density = resources.displayMetrics.density
    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    private val ink = ContextCompat.getColor(context, R.color.mv_pill_ink)
    private val cream = ContextCompat.getColor(context, R.color.mv_pill_text)
    private val hairline = ContextCompat.getColor(context, R.color.mv_pill_border)
    private val error = ContextCompat.getColor(context, R.color.mv_pill_error)
    private val backgroundPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ink }
    private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = hairline
        style = Paint.Style.STROKE
        strokeWidth = 1f * density
    }
    private val contentPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = cream
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        style = Paint.Style.STROKE
        strokeWidth = 1.6f * density
    }
    private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = cream
        textSize = TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_SP,
            12f,
            resources.displayMetrics,
        )
        typeface = ResourcesCompat.getFont(context, R.font.tan_paradiso_regular)
    }
    private val logo = BitmapFactory.decodeResource(resources, R.drawable.mv_logo)
    private val shape = RectF()
    private val logoRect = RectF()
    private val wavePath = Path()
    private val busyArc = RectF()
    private val stopRect = RectF()
    private val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = error }
    private val squarePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = cream }
    private val washPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = cream
        alpha = 24
    }

    private var downRawX = 0f
    private var downRawY = 0f
    private var dragging = false
    private var pressed = false

    init {
        isClickable = true
        isFocusable = false
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
        contentDescription = descriptionFor(DictationState.Idle)
    }

    fun preferredWidth(): Int = (BASE_WIDTH_DP * scale() * density).toInt()
    fun preferredHeight(): Int = (BASE_HEIGHT_DP * scale() * density).toInt()

    private fun scale(): Float = (sizeDp / 56f).coerceIn(0.82f, 1.2f)

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        setMeasuredDimension(preferredWidth(), preferredHeight())
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val width = this.width.toFloat()
        val height = this.height.toFloat()
        val inset = 1f * density
        val radius = minOf(width, height) * 0.5f
        shape.set(inset, inset, width - inset, height - inset)

        val active = state !is DictationState.Idle &&
            state !is DictationState.Done &&
            state !is DictationState.Cancelled
        backgroundPaint.color = ink
        backgroundPaint.alpha = ((if (active) ACTIVE_ALPHA else IDLE_ALPHA) * opacity * 255).toInt()
        canvas.drawRoundRect(shape, radius, radius, backgroundPaint)
        canvas.drawRoundRect(shape, radius, radius, borderPaint)

        when (val current = state) {
            is DictationState.Recording -> drawRecording(canvas, width, height)
            is DictationState.Transcribing, is DictationState.PostProcessing ->
                drawBusy(canvas, width, height, "Transcribing")
            is DictationState.Inserting -> drawBusy(canvas, width, height, "Inserting")
            is DictationState.Error -> {
                dotPaint.color = error
                canvas.drawCircle(18f * density, height / 2f, 2.5f * density, dotPaint)
                drawLabel(canvas, width, height, "Tap to retry", error, offsetX = 6f * density)
            }
            else -> drawIdle(canvas, width, height)
        }

        if (showIdleDot && state is DictationState.Idle) {
            dotPaint.color = cream
            canvas.drawCircle(width - 9f * density, 9f * density, 2f * density, dotPaint)
        }
        if (state is DictationState.Recording || state is DictationState.Transcribing ||
            state is DictationState.PostProcessing
        ) {
            postInvalidateOnAnimation()
        }
        if (pressed) {
            canvas.drawRoundRect(shape, radius, radius, washPaint)
        }
    }

    private fun drawIdle(canvas: Canvas, width: Float, height: Float) {
        val logoSize = 20f * density * scale()
        val gap = 6f * density
        val text = "mausVoice"
        val textWidth = textPaint.measureText(text)
        val total = logoSize + gap + textWidth
        val start = (width - total) / 2f
        logoRect.set(start, (height - logoSize) / 2f, start + logoSize, (height + logoSize) / 2f)
        canvas.drawBitmap(logo, null, logoRect, null)
        val baseline = height / 2f - (textPaint.descent() + textPaint.ascent()) / 2f
        canvas.drawText(text, start + logoSize + gap, baseline, textPaint)
    }

    private fun drawRecording(canvas: Canvas, width: Float, height: Float) {
        val padding = 14f * density
        val stopSize = 7f * density
        val waveRight = width - padding - stopSize - 8f * density
        val baseline = height / 2f
        val phase = (System.currentTimeMillis() % 2_400L) / 2_400f * 2f * Math.PI.toFloat()
        val configs = listOf(
            Triple(0.8f, 1.6f, 0f),
            Triple(1.0f, 1.35f, 0.85f),
            Triple(1.25f, 1.05f, 1.7f),
        )
        configs.forEachIndexed { index, (frequency, multiplier, offset) ->
            contentPaint.alpha = (255 * listOf(1f, 0.78f, 0.56f)[index]).toInt()
            contentPaint.strokeWidth = 1.6f * density
            val amplitude = height * 0.30f * multiplier.coerceAtMost(1.4f)
            wavePath.reset()
            val segments = 96
            for (step in 0..segments) {
                val t = step / segments.toFloat()
                val x = padding + (waveRight - padding) * t
                val y = baseline + amplitude * sin(frequency * t * 2f * Math.PI.toFloat() + phase + offset)
                if (step == 0) wavePath.moveTo(x, y) else wavePath.lineTo(x, y)
            }
            canvas.drawPath(wavePath, contentPaint)
        }
        contentPaint.alpha = 255
        val left = width - padding - stopSize
        stopRect.set(left, baseline - stopSize / 2f, left + stopSize, baseline + stopSize / 2f)
        canvas.drawRoundRect(stopRect, 1.5f * density, 1.5f * density, squarePaint)
    }

    private fun drawBusy(canvas: Canvas, width: Float, height: Float, label: String) {
        val radius = 6f * density
        busyArc.set(
            width / 2f - radius,
            height / 2f - radius,
            width / 2f + radius,
            height / 2f + radius,
        )
        contentPaint.strokeWidth = 2f * density
        canvas.drawArc(busyArc, 40f + (System.currentTimeMillis() % 900L) * 0.4f, 220f, false, contentPaint)
        drawLabel(canvas, width, height, label, cream, offsetX = 14f * density)
    }

    private fun drawLabel(
        canvas: Canvas,
        width: Float,
        height: Float,
        label: String,
        color: Int,
        offsetX: Float = 0f,
    ) {
        textPaint.color = color
        val textWidth = textPaint.measureText(label)
        val baseline = height / 2f - (textPaint.descent() + textPaint.ascent()) / 2f
        canvas.drawText(label, (width - textWidth) / 2f + offsetX, baseline, textPaint)
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downRawX = event.rawX
                downRawY = event.rawY
                dragging = false
                pressed = true
                invalidate()
                return true
            }
            MotionEvent.ACTION_MOVE -> {
                if (!dragging &&
                    (abs(event.rawX - downRawX) > touchSlop || abs(event.rawY - downRawY) > touchSlop)
                ) {
                    dragging = true
                }
                if (dragging) onDrag?.invoke(event.rawX, event.rawY)
                return true
            }
            MotionEvent.ACTION_UP -> {
                pressed = false
                invalidate()
                if (dragging) onDragEnd?.invoke(event.rawX, event.rawY) else performClick()
                dragging = false
                return true
            }
            MotionEvent.ACTION_CANCEL -> {
                pressed = false
                dragging = false
                invalidate()
                return true
            }
        }
        return super.onTouchEvent(event)
    }

    override fun performClick(): Boolean {
        super.performClick()
        onTap?.invoke()
        return true
    }

    private fun descriptionFor(state: DictationState): String = when (state) {
        is DictationState.Recording -> "mausVoice is recording. Double tap to stop."
        is DictationState.Transcribing, is DictationState.PostProcessing ->
            "mausVoice is transcribing."
        is DictationState.Inserting -> "mausVoice is inserting text."
        is DictationState.Error -> "mausVoice had an error. Double tap to retry."
        else -> "mausVoice dictation. Double tap to start."
    }

    private companion object {
        const val BASE_WIDTH_DP = 120f
        const val BASE_HEIGHT_DP = 32f
        const val IDLE_ALPHA = 0.60f
        const val ACTIVE_ALPHA = 0.92f
    }
}
