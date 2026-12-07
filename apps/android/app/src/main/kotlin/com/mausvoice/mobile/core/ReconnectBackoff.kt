package com.mausvoice.mobile.core

import kotlin.math.min
import kotlin.math.roundToLong
import kotlin.random.Random

object ReconnectBackoff {
    private const val BASE_MS = 500.0
    private const val MAX_MS = 30_000.0
    private const val JITTER = 0.2

    fun delayMs(attempt: Int, randomValue: Double = Random.nextDouble()): Long {
        val exponent = attempt.coerceIn(0, 16)
        val base = min(BASE_MS * Math.pow(2.0, exponent.toDouble()), MAX_MS)
        val jitter = (randomValue * 2 - 1) * JITTER
        return (base * (1 + jitter)).roundToLong().coerceAtLeast(0)
    }
}
