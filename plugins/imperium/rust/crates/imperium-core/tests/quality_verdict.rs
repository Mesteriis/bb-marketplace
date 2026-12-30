use imperium_core::quality::*;
fn input() -> Input {
    Input {
        base_commit: "b".repeat(40),
        candidate_commit: "c".repeat(40),
        snapshot_sha256: "5".repeat(64),
        policy_sha256: "a".repeat(64),
        policy_revision: "1/0".into(),
        env_fingerprint: "env1".into(),
        budget_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855".into(),
        core_version: "1.0.0".into(),
        rules_version: "1".into(),
    }
}
#[test]
fn adr14_identities() {
    let i = input();
    let id = input_id(&i);
    assert_eq!(
        id,
        "0a2fbceb7a3cd9ecf98515e90e7e60275d8e14aa0b8f25d427afdcd479e8260c"
    );
    let f = finding_id("static", "max-complexity", "src/a.ts", "f", "");
    let g = finding_id("static", "max-complexity", "src/a.ts", "g", "");
    assert_eq!(f, "6a7e2114b2cdbc9006c668ca288e8e97");
    assert_eq!(g, "b865dc441ee2d80f2a3c71ec6257c7a3");
    assert_eq!(
        finding_id(
            "i18n",
            "i18n_missing_key",
            "l/ru.json",
            "",
            "key=a.b;locale=ru"
        ),
        "480c045f1a4f4b2e1f393358c65eaddf"
    );
    for ids in [[g.clone(), f.clone()], [f.clone(), g.clone()]] {
        assert_eq!(
            error_fingerprint(&ids),
            "2deed20f058cf0a49119ce7eeb3c9220c10448223dff6ddde2592c6fa3cc4c1b"
        );
        assert_eq!(
            decision_id(&id, Status::Red, true, Mode::Strict, &ids),
            "b5436858de76e96357ab84f768b09a5821b19caf0f7114475a92bed790d60f3f"
        );
    }
    assert_ne!(
        decision_id(&id, Status::Red, true, Mode::Strict, &[f]),
        decision_id(&id, Status::Red, true, Mode::Strict, &[g])
    );
    assert_eq!(
        decision_id(&id, Status::Passed, false, Mode::Strict, &[]),
        "6ef93047bf91f7f07da43c5c942cc5389445f1a3a1a60e69d4f160f12679c77b"
    );
    assert_eq!(
        decision_id(&id, Status::ToolError, true, Mode::Strict, &[]),
        "65a352f5501dacdbdcea47b21b40586a80221bd7eac5754656c7dca4dd48bb6a"
    );
    for field in 0..9 {
        let mut other = i.clone();
        match field {
            0 => &mut other.policy_revision,
            1 => &mut other.policy_sha256,
            2 => &mut other.base_commit,
            3 => &mut other.candidate_commit,
            4 => &mut other.snapshot_sha256,
            5 => &mut other.env_fingerprint,
            6 => &mut other.budget_sha256,
            7 => &mut other.core_version,
            _ => &mut other.rules_version,
        }
        .push('2');
        assert_ne!(id, input_id(&other));
    }
}
#[test]
fn empty_is_insufficient() {
    let facts = GateFacts {
        input: input(),
        expected: Expected {
            base_commit: "b".repeat(40),
            snapshot_sha256: "5".repeat(64),
            policy_sha256: "a".repeat(64),
        },
        mode: Mode::Strict,
        policy: Default::default(),
        profiles: Default::default(),
        base: None,
    };
    assert_eq!(decide(&facts).status, Status::Insufficient);
}
#[test]
fn closed_reason_codes() {
    use GateReasonCode::*;
    for literal in [
        "gate_passed",
        "gate_passed_observe",
        "policy_missing_default_observe",
        "violation_required",
        "regression_new_symbol",
        "regression_known_symbol",
        "debt_carried",
        "budget_exceeded",
        "scope_forbidden",
        "scope_read_only",
        "scope_register_limit",
        "protected_symbol_hit",
        "behavior_test_removed",
        "behavior_assertion_weakened",
        "behavior_test_disabled",
        "behavior_baseline_changed",
        "behavior_lint_disabled",
        "policy_changed_in_candidate",
        "profile_insufficient",
        "profile_tool_error",
        "stale_snapshot",
        "stale_policy",
        "stale_base",
        "i18n_missing_key",
        "i18n_fallback_used",
        "i18n_syntax",
        "i18n_placeholder_name",
        "i18n_placeholder_type",
        "i18n_plural_category",
        "i18n_extra_key",
        "i18n_catalog_format",
        "check_failed",
        "perf_p95_exceeded",
        "perf_regression",
        "perf_error_rate",
        "perf_insufficient_samples",
        "perf_noisy",
        "perf_incomparable",
        "perf_invalid_sample",
        "perf_baseline_zero",
        "policy_conflict",
        "policy_unknown_field",
        "policy_unsupported_schema",
        "architecture_forbidden_edge",
        "budget_inconsistent",
        "not_measured",
        "profile_not_applicable",
        "i18n_source_locale_mismatch",
        "policy_changed_in_candidate_control",
    ] {
        let code = GateReasonCode::parse(literal).unwrap();
        match code {
            GatePassed
            | GatePassedObserve
            | PolicyMissingDefaultObserve
            | ViolationRequired
            | RegressionNewSymbol
            | RegressionKnownSymbol
            | DebtCarried
            | BudgetExceeded
            | ScopeForbidden
            | ScopeReadOnly
            | ScopeRegisterLimit
            | ProtectedSymbolHit
            | BehaviorTestRemoved
            | BehaviorAssertionWeakened
            | BehaviorTestDisabled
            | BehaviorBaselineChanged
            | BehaviorLintDisabled
            | PolicyChangedInCandidate
            | ProfileInsufficient
            | ProfileToolError
            | StaleSnapshot
            | StalePolicy
            | StaleBase
            | I18nMissingKey
            | I18nFallbackUsed
            | I18nSyntax
            | I18nPlaceholderName
            | I18nPlaceholderType
            | I18nPluralCategory
            | I18nExtraKey
            | I18nCatalogFormat
            | CheckFailed
            | PerfP95Exceeded
            | PerfRegression
            | PerfErrorRate
            | PerfInsufficientSamples
            | PerfNoisy
            | PerfIncomparable
            | PerfInvalidSample
            | PerfBaselineZero
            | PolicyConflict
            | PolicyUnknownField
            | PolicyUnsupportedSchema
            | ArchitectureForbiddenEdge
            | BudgetInconsistent
            | NotMeasured
            | ProfileNotApplicable
            | I18nSourceLocaleMismatch
            | PolicyChangedInCandidateControl => assert_eq!(code.as_str(), literal),
        }
    }
    assert_eq!(GateReasonCode::parse("unknown"), None);
}
#[test]
fn adr14_base_controls_regression() {
    let key = ("static".to_owned(), None);
    let symbol = (
        "src/a.ts".to_owned(),
        "f".to_owned(),
        "max-complexity".to_owned(),
    );
    let mut f = GateFacts {
        input: input(),
        expected: Expected {
            base_commit: "b".repeat(40),
            snapshot_sha256: "5".repeat(64),
            policy_sha256: "a".repeat(64),
        },
        mode: Mode::NoRegression,
        policy: [(key.clone(), true)].into(),
        profiles: Default::default(),
        base: None,
    };
    let candidate = |observed| {
        Observation::Ran(vec![Finding {
            id: "6a7e2114b2cdbc9006c668ca288e8e97".into(),
            evidence: Evidence::Metric {
                key: symbol.clone(),
                observed,
                threshold: 10,
            },
        }])
    };
    f.profiles.insert(key.clone(), candidate(13));
    assert_eq!(decide(&f).status, Status::Insufficient);
    for (value, observed, status, reason) in [
        (13, 13, Status::Passed, GateReasonCode::DebtCarried),
        (13, 12, Status::Passed, GateReasonCode::DebtCarried),
        (12, 13, Status::Red, GateReasonCode::RegressionKnownSymbol),
    ] {
        f.profiles.insert(key.clone(), candidate(observed));
        f.base = Some(BaseMeasure {
            base_commit: "b".repeat(40),
            rules_version: "1".into(),
            symbols: [(symbol.clone(), value)].into(),
        });
        let verdict = decide(&f);
        assert_eq!(verdict.status, status);
        assert!(verdict.reasons.contains(&reason));
    }
}

#[test]
fn same_symbol_on_different_lines_has_stable_id() {
    // Два снимка одной и той же функции. Разбор исходника здесь только фикстура PR-06.
    fn snapshot(source: &str) -> (String, usize, String) {
        let (index, definition) = source
            .lines()
            .enumerate()
            .find(|(_, line)| line.starts_with("function "))
            .unwrap();
        let symbol = definition
            .strip_prefix("function ")
            .unwrap()
            .split_once('(')
            .unwrap()
            .0;
        (
            hex_digest(source.as_bytes()),
            index + 1,
            finding_id("static", "max-complexity", "src/a.ts", symbol, ""),
        )
    }
    let before = snapshot("function f() {}");
    let after = snapshot("// comment\n\nfunction f() {}");
    assert_ne!(before.0, after.0);
    assert_eq!((before.1, after.1), (1, 3));
    assert_eq!(before.2, "6a7e2114b2cdbc9006c668ca288e8e97");
    assert_eq!(after.2, "6a7e2114b2cdbc9006c668ca288e8e97");
}
