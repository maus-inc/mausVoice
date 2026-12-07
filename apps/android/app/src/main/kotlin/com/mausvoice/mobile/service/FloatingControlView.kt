package com.mausvoice.mobile.service

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import com.mausvoice.mobile.core.DictationState
import kotlin.math.abs
import kotlin.math.sin

/**
 * The floating control. It draws only from theme tokens passed in by the
 * controller, animates only while recording, and exposes a single click
 * target with a content description for TalkBack.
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
    private val backgroundPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = INK }
    private val barPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = CREAM }
    private val accentPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = SILVER }
    private val errorPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ERROR }
    private val shape = RectF()

    private var downRawX = 0f
    private var downRawY = 0f
    private var dragging = false
    private var pressed = false

    init {
        isClickable = true
        isFocusable = true
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
        contentDescription = descriptionFor(DictationState.Idle)
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val size = (sizeDp * density).toInt()
        setMeasuredDimension(size, size)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val size = width.toFloat()
        val inset = 2f * density
        shape.set(inset, inset, size - inset, size - inset)
        backgroundPaint.alpha = (opacity * 255).toInt()
        val radius = size * 0.34f
        canvas.drawRoundRect(shape, radius, radius, backgroundPaint)

        when (state) {
            is DictationState.Recording -> drawBars(canvas, animated = true)
            is DictationState.Transcribing, is DictationState.PostProcessing -> drawBusy(canvas)
            is DictationState.Inserting -> drawBars(canvas, animated = false)
            is DictationState.Error -> canvas.drawCircle(size / 2, size / 2, size * 0.14f, errorPaint)
            is DictationState.Cancelled, is DictationState.Done, is DictationState.Idle ->
                drawBars(canvas, animated = false)
        }

        if (showIdleDot && state is DictationState.Idle) {
            canvas.drawCircle(size - size * 0.2f, size * 0.2f, size * 0.055f, accentPaint)
        }
        if (state is DictationState.Recording) {
            postInvalidateOnAnimation()
        }
        if (pressed) {
            accentPaint.alpha = 60
            canvas.drawRoundRect(shape, radius, radius, accentPaint)
            accentPaint.alpha = 255
        }
    }

    private fun drawBars(canvas: Canvas, animated: Boolean) {
        val size = width.toFloat()
        val barWidth = size * 0.09f
        val gap = size * 0.08f
        val centerX = size / 2
        val centerY = size / 2
        val phase = (System.currentTimeMillis() % 1_200L) / 1_200f * 2 * Math.PI
        val heights = if (animated) {
            floatArrayOf(
                (0.26f + 0.10f * sin(phase).toFloat()),
                (0.44f + 0.14f * sin(phase + 1.1).toFloat()),
                (0.30f + 0.12f * sin(phase + 2.2).toFloat()),
            )
        } else {
            floatArrayOf(0.22f, 0.40f, 0.26f)
        }
        heights.forEachIndexed { index, fraction ->
            val height = size * fraction
            val left = centerX + (index - 1) * (barWidth + gap) - barWidth / 2
            canvas.drawRoundRect(
                left,
                centerY - height / 2,
                left + barWidth,
                centerY + height / 2,
                barWidth / 2,
                barWidth / 2,
                if (index == 1) barPaint else accentPaint,
            )
        }
    }

    private fun drawBusy(canvas: Canvas) {
        val size = width.toFloat()
        accentPaint.style = Paint.Style.STROKE
        accentPaint.strokeWidth = 2.2f * density
        accentPaint.strokeCap = Paint.Cap.ROUND
        val rect = RectF(size * 0.32f, size * 0.32f, size * 0.68f, size * 0.68f)
        canvas.drawArc(rect, 40f + (System.currentTimeMillis() % 900L) * 0.4f, 220f, false, accentPaint)
        accentPaint.style = Paint.Style.FILL
        postInvalidateOnAnimation()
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
                if (dragging) {
                    onDrag?.invoke(event.rawX, event.rawY)
                }
                return true
            }
            MotionEvent.ACTION_UP -> {
                pressed = false
                invalidate()
                if (dragging) {
                    onDragEnd?.invoke(event.rawX, event.rawY)
                } else {
                    performClick()
                }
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
        is DictationState.Transcribing, is DictationState.PostProcessing -> "mausVoice is transcribing."
        is DictationState.Inserting -> "mausVoice is inserting text."
        is DictationState.Error -> "mausVoice had an error. Double tap to open."
        else -> "mausVoice dictation. Double tap to start."
    }

    private companion object {
        val INK = Color.parseColor("#1A1712")
        val CREAM = Color.parseColor("#F5F2ED")
        val SILVER = Color.parseColor("#C4C0B8")
        val ERROR = Color.parseColor("#B4462F")
    }
}
