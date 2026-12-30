mod hash;
mod i18n;
pub use hash::{hex_digest, sha256};
pub use i18n::*;
mod identity;
mod verdict;
pub use identity::*;
pub use verdict::*;

macro_rules! wire_enum {
    ($name:ident, $($v:ident => $s:literal),*) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
        pub enum $name { $($v),* }

        impl $name {
            pub fn as_str(self) -> &'static str {
                match self { $(Self::$v => $s),* }
            }

            pub fn parse(value: &str) -> Option<Self> {
                match value { $($s => Some(Self::$v),)* _ => None }
            }
        }
    }
}

wire_enum!(GateReasonCode,
    GatePassed => "gate_passed",
    GatePassedObserve => "gate_passed_observe",
    PolicyMissingDefaultObserve => "policy_missing_default_observe",
    ViolationRequired => "violation_required",
    RegressionNewSymbol => "regression_new_symbol",
    RegressionKnownSymbol => "regression_known_symbol",
    DebtCarried => "debt_carried",
    BudgetExceeded => "budget_exceeded",
    ScopeForbidden => "scope_forbidden",
    ScopeReadOnly => "scope_read_only",
    ScopeRegisterLimit => "scope_register_limit",
    ProtectedSymbolHit => "protected_symbol_hit",
    BehaviorTestRemoved => "behavior_test_removed",
    BehaviorAssertionWeakened => "behavior_assertion_weakened",
    BehaviorTestDisabled => "behavior_test_disabled",
    BehaviorBaselineChanged => "behavior_baseline_changed",
    BehaviorLintDisabled => "behavior_lint_disabled",
    PolicyChangedInCandidate => "policy_changed_in_candidate",
    ProfileInsufficient => "profile_insufficient",
    ProfileToolError => "profile_tool_error",
    StaleSnapshot => "stale_snapshot",
    StalePolicy => "stale_policy",
    StaleBase => "stale_base",
    I18nMissingKey => "i18n_missing_key",
    I18nFallbackUsed => "i18n_fallback_used",
    I18nSyntax => "i18n_syntax",
    I18nPlaceholderName => "i18n_placeholder_name",
    I18nPlaceholderType => "i18n_placeholder_type",
    I18nPluralCategory => "i18n_plural_category",
    I18nExtraKey => "i18n_extra_key",
    I18nCatalogFormat => "i18n_catalog_format",
    CheckFailed => "check_failed",
    PerfP95Exceeded => "perf_p95_exceeded",
    PerfRegression => "perf_regression",
    PerfErrorRate => "perf_error_rate",
    PerfInsufficientSamples => "perf_insufficient_samples",
    PerfNoisy => "perf_noisy",
    PerfIncomparable => "perf_incomparable",
    PerfInvalidSample => "perf_invalid_sample",
    PerfBaselineZero => "perf_baseline_zero",
    PolicyConflict => "policy_conflict",
    PolicyUnknownField => "policy_unknown_field",
    PolicyUnsupportedSchema => "policy_unsupported_schema",
    ArchitectureForbiddenEdge => "architecture_forbidden_edge",
    BudgetInconsistent => "budget_inconsistent",
    NotMeasured => "not_measured",
    ProfileNotApplicable => "profile_not_applicable",
    I18nSourceLocaleMismatch => "i18n_source_locale_mismatch",
    PolicyChangedInCandidateControl => "policy_changed_in_candidate_control"
);
wire_enum!(Mode,
    Strict => "strict",
    Observe => "observe",
    NoRegression => "no-regression"
);
wire_enum!(Status,
    Passed => "passed",
    Red => "red",
    Insufficient => "insufficient",
    Stale => "stale",
    ToolError => "tool_error"
);
wire_enum!(Cause,
    NoCapacityBeforeClaim => "no_capacity_before_claim",
    PermissionBeforeClaim => "permission_before_claim",
    PermissionAfterClaim => "permission_after_claim",
    LostAfterClaim => "lost_after_claim",
    ProbeError => "probe_error",
    ProcessError => "process_error",
    MissingData => "missing_data"
);
mod performance;
pub use performance::*;
mod performance_confirmation;
pub use performance_confirmation::*;

mod proposal;
mod remark;
pub use proposal::*;

mod complexity;
pub use complexity::{MAX_SOURCE_BYTES, MeasuredSymbol, RULES_VERSION, measure_complexity};

mod imports;
pub use imports::imports;
