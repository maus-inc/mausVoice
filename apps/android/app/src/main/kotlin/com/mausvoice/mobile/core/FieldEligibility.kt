package com.mausvoice.mobile.core

data class FieldSignals(
    val isEditable: Boolean,
    val isPassword: Boolean,
    val isVisible: Boolean,
    val isEnabled: Boolean,
    val inputType: Int,
    val packageName: String,
    val className: String,
    val isSearchField: Boolean,
    val ownPackageName: String,
)

sealed interface Eligibility {
    data class Eligible(val compact: Boolean) : Eligibility
    data class Ineligible(val reason: Reason) : Eligibility

    enum class Reason {
        NOT_EDITABLE,
        PASSWORD,
        HIDDEN,
        DISABLED,
        SENSITIVE_INPUT_TYPE,
        OWN_APP,
    }
}

/**
 * Decides whether the floating control may appear for the focused field.
 *
 * Uncertain classification is treated as ineligible: password, payment,
 * numeric and phone fields, and mausVoice's own screens never get a control.
 * This is deliberately conservative because a false negative costs one manual
 * dictation, while a false positive can cover a sensitive field.
 */
object FieldEligibility {
    private const val TYPE_MASK_CLASS = 0x0000000f
    private const val TYPE_CLASS_TEXT = 0x00000001
    private const val TYPE_CLASS_NUMBER = 0x00000002
    private const val TYPE_CLASS_PHONE = 0x00000003
    private const val TYPE_CLASS_DATETIME = 0x00000004
    private const val TYPE_MASK_VARIATION = 0x00000ff0
    private const val TYPE_TEXT_VARIATION_PASSWORD = 0x00000080
    private const val TYPE_TEXT_VARIATION_VISIBLE_PASSWORD = 0x00000090
    private const val TYPE_TEXT_VARIATION_WEB_PASSWORD = 0x000000e0
    private const val TYPE_NUMBER_VARIATION_PASSWORD = 0x00000010

    fun evaluate(signals: FieldSignals): Eligibility {
        if (signals.packageName == signals.ownPackageName) {
            return Eligibility.Ineligible(Eligibility.Reason.OWN_APP)
        }
        if (!signals.isEditable) {
            return Eligibility.Ineligible(Eligibility.Reason.NOT_EDITABLE)
        }
        if (signals.isPassword) {
            return Eligibility.Ineligible(Eligibility.Reason.PASSWORD)
        }
        if (!signals.isVisible) {
            return Eligibility.Ineligible(Eligibility.Reason.HIDDEN)
        }
        if (!signals.isEnabled) {
            return Eligibility.Ineligible(Eligibility.Reason.DISABLED)
        }
        if (isSensitiveInputType(signals.inputType)) {
            return Eligibility.Ineligible(Eligibility.Reason.SENSITIVE_INPUT_TYPE)
        }
        return Eligibility.Eligible(compact = signals.isSearchField)
    }

    private fun isSensitiveInputType(inputType: Int): Boolean {
        val inputClass = inputType and TYPE_MASK_CLASS
        val variation = inputType and TYPE_MASK_VARIATION
        if (inputClass == TYPE_CLASS_NUMBER || inputClass == TYPE_CLASS_PHONE ||
            inputClass == TYPE_CLASS_DATETIME
        ) {
            return true
        }
        if (variation == TYPE_TEXT_VARIATION_PASSWORD ||
            variation == TYPE_TEXT_VARIATION_VISIBLE_PASSWORD ||
            variation == TYPE_TEXT_VARIATION_WEB_PASSWORD ||
            variation == TYPE_NUMBER_VARIATION_PASSWORD
        ) {
            return true
        }
        return inputClass != TYPE_CLASS_TEXT
    }
}
