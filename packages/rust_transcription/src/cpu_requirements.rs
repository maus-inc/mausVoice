//! Startup guard for the x86-64 instruction set the shipped sidecar needs.
//!
//! The release builds pin ggml to an AVX plus F16C baseline, set by
//! `packages/rust_transcription/cmake/*-ci-toolchain.cmake`, because this
//! static ggml build has no runtime dispatch between instruction-set variants.
//! On a CPU without those extensions the first kernel that uses them faults
//! with an illegal instruction, the process disappears mid-request, and the
//! desktop only sees a dropped loopback connection. Checking before the socket
//! is bound turns that into one explicit stderr line that names the requirement.
//!
//! F16C is the extension that matters for speed, not just for correctness.
//! Whisper's weights are f16, and without it ggml converts every element with a
//! scalar bit-twiddle. Measured against an otherwise identical release build,
//! disabling F16C cost 6.9x on Tiny and 7.9x on Base.

/// Lowest x86-64 extensions the shipped sidecar is compiled against.
pub(crate) const REQUIRED_X86_FEATURE: &str = "AVX and F16C";

/// Escape hatch for a local build that targets the machine it runs on.
///
/// A developer build leaves ggml on its native defaults, so ggml emits code
/// for that host and a CPU without AVX can still run it. The startup check
/// cannot tell the two builds apart, so it offers a way out that the operator
/// has to ask for by name.
pub(crate) const ALLOW_UNSUPPORTED_CPU_ENV: &str = "RUST_TRANSCRIPTION_ALLOW_UNSUPPORTED_CPU";

/// Names the extensions the detected CPU lacks.
///
/// A Sandy Bridge CPU has AVX and no F16C, so reporting the whole build
/// baseline would tell its owner to replace a CPU that only misses one
/// instruction. The gap is reported instead.
pub(crate) fn missing_features(has_avx: bool, has_f16c: bool) -> Option<&'static str> {
    match (has_avx, has_f16c) {
        (true, true) => None,
        (false, false) => Some(REQUIRED_X86_FEATURE),
        (false, true) => Some("AVX"),
        (true, false) => Some("F16C"),
    }
}

/// Maps the missing extensions onto the startup error, if any.
///
/// Kept separate from the detection call so both branches stay unit-testable
/// without a machine that lacks AVX.
pub(crate) fn requirement_error(missing: Option<&str>) -> Option<String> {
    let missing = missing?;

    Some(format!(
        "this CPU does not support {missing}, which the local transcription engine requires. \
The engine is built for an AVX plus F16C baseline, the instruction set Intel shipped from Ivy Bridge and AMD \
from Piledriver in 2012, and the F16C conversion is what keeps whisper's f16 weights fast on a CPU. \
Set {ALLOW_UNSUPPORTED_CPU_ENV}=1 to start anyway, which only makes sense for a build compiled on this machine."
    ))
}

/// Reads the escape hatch the way an operator would write it.
pub(crate) fn override_requested(value: Option<&str>) -> bool {
    matches!(value.map(str::trim), Some("1" | "true" | "yes"))
}

/// Decides startup from the detected capability and the operator's override.
///
/// Kept pure so the CI suite can exercise a missing-attribute host on a runner
/// that has the attribute: a regression that makes `check` always succeed would
/// otherwise be invisible on every machine the tests run on.
pub(crate) fn evaluate(
    missing: Option<&str>,
    override_value: Option<&str>,
) -> Result<Option<String>, String> {
    let Some(message) = requirement_error(missing) else {
        return Ok(None);
    };

    if override_requested(override_value) {
        return Ok(Some(message));
    }

    Err(message)
}

/// Fails startup when the CPU cannot execute the shipped engine.
#[cfg(target_arch = "x86_64")]
pub(crate) fn check() -> Result<(), String> {
    let override_value = std::env::var(ALLOW_UNSUPPORTED_CPU_ENV).ok();

    let missing = missing_features(
        std::arch::is_x86_feature_detected!("avx"),
        std::arch::is_x86_feature_detected!("f16c"),
    );

    match evaluate(missing, override_value.as_deref())? {
        Some(message) => {
            eprintln!("warning: {message}");
            Ok(())
        }
        None => Ok(()),
    }
}

/// Every other supported architecture, Apple Silicon and ARM64 Windows, has
/// one baseline the build already targets.
#[cfg(not(target_arch = "x86_64"))]
pub(crate) fn check() -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        evaluate, missing_features, override_requested, requirement_error,
        ALLOW_UNSUPPORTED_CPU_ENV, REQUIRED_X86_FEATURE,
    };

    #[test]
    fn the_baseline_needs_f16c_as_well_as_avx() {
        // Sandy Bridge and Bulldozer have AVX and no F16C. They must be refused
        // rather than run the 6.9x slower scalar conversion path or fault.
        assert_eq!(missing_features(true, true), None);
        assert_eq!(missing_features(true, false), Some("F16C"));
        assert_eq!(missing_features(false, true), Some("AVX"));
        assert_eq!(missing_features(false, false), Some(REQUIRED_X86_FEATURE));
    }

    #[test]
    fn a_sandy_bridge_cpu_is_told_only_f16c_is_missing() {
        let message = requirement_error(missing_features(true, false))
            .expect("a CPU without F16C must fail startup");

        assert!(message.starts_with("this CPU does not support F16C"));
        assert!(!message.starts_with("this CPU does not support AVX"));
    }

    #[test]
    fn supported_cpu_reports_no_error() {
        assert!(requirement_error(missing_features(true, true)).is_none());
    }

    #[test]
    fn unsupported_cpu_reports_an_actionable_error() {
        let message = requirement_error(missing_features(false, false))
            .expect("missing AVX must fail startup");

        assert!(message.contains("AVX"));
        assert!(message.contains("F16C"));
        assert!(message.contains("CPU"));
        // The operator reading the log needs the baseline, not just the
        // failure name: it is what separates a bad machine from a bad build.
        assert!(message.contains("AVX plus F16C baseline"));
        assert!(message.contains(ALLOW_UNSUPPORTED_CPU_ENV));
    }

    #[test]
    fn supported_cpu_starts_without_an_override() {
        assert_eq!(evaluate(None, None), Ok(None));
        assert_eq!(evaluate(None, Some("1")), Ok(None));
    }

    #[test]
    fn unsupported_cpu_fails_without_an_override() {
        assert_eq!(
            evaluate(Some("F16C"), None),
            Err(requirement_error(Some("F16C")).expect("missing F16C must have a message"))
        );
        assert!(evaluate(Some("F16C"), Some("0")).is_err());
    }

    #[test]
    fn override_lets_an_unsupported_cpu_start_with_a_warning() {
        let warning = evaluate(Some("F16C"), Some("1"))
            .expect("the override must not fail startup")
            .expect("the override still has to warn");

        assert!(warning.contains(ALLOW_UNSUPPORTED_CPU_ENV));
    }

    #[test]
    fn override_accepts_the_forms_an_operator_writes() {
        assert!(override_requested(Some("1")));
        assert!(override_requested(Some(" true ")));
        assert!(override_requested(Some("yes")));
    }

    #[test]
    fn override_rejects_everything_else() {
        assert!(!override_requested(None));
        assert!(!override_requested(Some("")));
        assert!(!override_requested(Some("0")));
        assert!(!override_requested(Some("no")));
        assert!(!override_requested(Some("trueish")));
    }
}
