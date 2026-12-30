use imperium_core::quality::{GateReasonCode::*, *};
fn raw(x: i64, n: usize) -> PerfSeries {
    PerfSeries {
        scenario_id: "s".into(),
        scenario_version: "1".into(),
        env_fingerprint: "a".repeat(64),
        warmup: 3,
        total: n as i64,
        errors: 0,
        data: PerfData::Raw(vec![x; n]),
    }
}
fn check(b: &PerfSeries, c: &PerfSeries, status: Status, rules: &[GateReasonCode]) {
    let result = evaluate_performance(b, c, &PerfLimits::default());
    assert_eq!(result.status, status);
    assert_eq!(result.findings, rules);
}
#[test]
fn nearest_rank_and_cv() {
    assert_eq!(
        percentile_nearest_rank(&(1..=100).rev().collect::<Vec<_>>(), 95),
        95
    );
    assert_eq!(
        percentile_nearest_rank(&(1..=20).collect::<Vec<_>>(), 95),
        19
    );
    assert_eq!(percentile_nearest_rank(&[8], 95), 8);
    assert_eq!(is_noisy(&[10; 4], 300), Ok(false));
    assert_eq!(is_noisy(&[0; 20], 300), Ok(false));
    assert_eq!(is_noisy(&[1, 100], 300), Ok(true));
    assert_eq!(is_noisy(&[70, 100, 130], 300), Ok(false));
    assert_eq!(is_noisy(&[70, 100, 130], 299), Ok(true));
    assert!(is_noisy(&[9007199254740991; 20], 300).is_err());
}
// AC-QG-030…032, 035
#[test]
fn independent_violations() {
    let b = raw(90000, 30);
    check(&b, &b, Status::Passed, &[]);
    let mut c = raw(89000, 30);
    if let PerfData::Raw(v) = &mut c.data {
        v[..2].fill(112000);
    }
    check(&b, &c, Status::Red, &[PerfP95Exceeded, PerfRegression]);
    let mut c = raw(112000, 95);
    c.total = 100;
    c.errors = 5;
    check(
        &raw(0, 20),
        &c,
        Status::Red,
        &[PerfErrorRate, PerfP95Exceeded, PerfBaselineZero],
    );
    check(&raw(0, 20), &b, Status::Passed, &[PerfBaselineZero]);
    for (errors, rules) in [(1, vec![]), (2, vec![PerfErrorRate])] {
        let mut c = raw(90000, 100 - errors);
        c.total = 100;
        c.errors = errors as i64;
        assert_eq!(
            evaluate_performance(&b, &c, &PerfLimits::default()).findings,
            rules
        );
    }
    for (x, rules) in [(90, vec![]), (110, vec![]), (111, vec![PerfRegression])] {
        assert_eq!(
            evaluate_performance(&raw(100, 20), &raw(x, 20), &PerfLimits::default()).findings,
            rules
        );
    }
}
// AC-QG-033…036
#[test]
fn precedence() {
    let b = raw(100, 25);
    let mut c = b.clone();
    if let PerfData::Raw(v) = &mut c.data {
        v[..12].fill(55);
        v[13..].fill(145);
    }
    check(&b, &c, Status::Insufficient, &[PerfNoisy]);
    for other in [
        PerfSeries {
            warmup: 0,
            ..c.clone()
        },
        PerfSeries {
            scenario_version: "2".into(),
            ..c.clone()
        },
        PerfSeries {
            env_fingerprint: "b".repeat(64),
            ..c.clone()
        },
    ] {
        check(&b, &other, Status::Insufficient, &[PerfIncomparable]);
    }
    check(
        &b,
        &raw(1, 19),
        Status::Insufficient,
        &[PerfInsufficientSamples],
    );
    check(
        &b,
        &PerfSeries {
            errors: 20,
            total: 20,
            ..raw(0, 0)
        },
        Status::Red,
        &[PerfErrorRate, PerfInsufficientSamples],
    );
    check(&raw(-1, 20), &c, Status::Insufficient, &[PerfInvalidSample]);
    let limits = PerfLimits {
        min_samples: 1,
        ..Default::default()
    };
    assert_eq!(
        evaluate_performance(&b, &raw(1, 1), &limits).findings,
        [PerfInsufficientSamples]
    );
}
#[test]
fn deterministic_100000_inputs() {
    let b = raw(100, 20);
    let mut seed = 17u64;
    for i in 0..100000 {
        let mut c = raw(100, 20);
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        if let PerfData::Raw(v) = &mut c.data {
            v[0] = match i % 4 {
                0 => seed as i64,
                1 => (seed % 200) as i64,
                2 => -1,
                _ => (seed % 30) as i64 + 85,
            };
            v[1] = i;
        }
        let first = evaluate_performance(&b, &c, &PerfLimits::default());
        if let PerfData::Raw(v) = &mut c.data {
            v.reverse();
        }
        assert_eq!(first, evaluate_performance(&b, &c, &PerfLimits::default()));
    }
}

#[test]
fn confirmation_needs_two_independent_series_with_separation() {
    let limits = PerfLimits {
        min_samples: 6,
        max_regression_permille: 250,
        ..PerfLimits::default()
    };
    let base = raw(300_000, 6);
    let slower = raw(450_000, 6);
    let first = classify_performance(&base, &slower, &limits, 50_000, 200_000);
    assert_eq!(first, PerfSignal::Regression);
    assert!(!first.confirmed_by(PerfSignal::Clear));
    assert!(first.confirmed_by(PerfSignal::Regression));

    let mut scattered = slower.clone();
    scattered.data = PerfData::Raw(vec![360_000, 410_000, 420_000, 430_000, 440_000, 450_000]);
    assert_eq!(
        classify_performance(&base, &scattered, &limits, 50_000, 200_000),
        PerfSignal::Uncertain
    );
    assert_eq!(
        classify_performance(&raw(90_000, 6), &raw(180_000, 6), &limits, 50_000, 200_000),
        PerfSignal::TooShort
    );
    assert_eq!(
        classify_performance(&base, &raw(375_000, 6), &limits, 50_000, 200_000),
        PerfSignal::Clear
    );
    assert_eq!(
        classify_performance(&base, &slower, &limits, 150_000, 200_000),
        PerfSignal::Clear
    );
}

#[test]
fn candidate_errors_dont_need_a_candidate_percentile() {
    let limits = PerfLimits {
        min_samples: 6,
        ..PerfLimits::default()
    };
    let base = raw(300_000, 6);
    let mut failed = raw(0, 0);
    failed.errors = 6;
    failed.total = 6;
    let first = classify_performance(&base, &failed, &limits, 50_000, 200_000);
    assert_eq!(first, PerfSignal::Errors);
    assert!(first.confirmed_by(PerfSignal::Errors));
    assert!(!first.confirmed_by(PerfSignal::Regression));
    assert_eq!(
        classify_performance(&failed, &failed, &limits, 50_000, 200_000),
        PerfSignal::BaseErrors
    );
}

#[test]
fn absolute_minimum_applies_to_median_difference() {
    let limits = PerfLimits {
        min_samples: 6,
        max_regression_permille: 250,
        ..PerfLimits::default()
    };
    let base = raw(300_000, 6);
    let mut candidate = raw(500_000, 6);
    candidate.data = PerfData::Raw(vec![390_000, 500_000, 500_000, 500_000, 510_000, 520_000]);
    assert_eq!(
        classify_performance(&base, &candidate, &limits, 120_000, 200_000),
        PerfSignal::Regression
    );
}

#[test]
fn cpu_uses_the_same_band_in_both_series_and_rejects_waiting() {
    let limits = PerfLimits {
        min_samples: 6,
        max_regression_permille: 250,
        ..PerfLimits::default()
    };
    for base in [181_000, 199_000, 201_000, 219_000] {
        assert_eq!(
            classify_cpu_performance(
                &raw(base, 6),
                &raw(400_000, 6),
                &limits,
                50_000,
                &[300_000; 6],
                &[500_000; 6]
            ),
            PerfSignal::NearMinimum
        );
    }
    assert_eq!(
        classify_cpu_performance(
            &raw(179_000, 6),
            &raw(400_000, 6),
            &limits,
            50_000,
            &[300_000; 6],
            &[500_000; 6]
        ),
        PerfSignal::TooShort
    );
    assert_eq!(
        classify_cpu_performance(
            &raw(400_000, 6),
            &raw(600_000, 6),
            &limits,
            50_000,
            &[500_000; 6],
            &[2_010_000; 6]
        ),
        PerfSignal::Waits
    );
    assert_eq!(
        classify_cpu_performance(
            &raw(400_000, 6),
            &raw(600_000, 6),
            &limits,
            50_000,
            &[500_000, 501_000, 520_000, 513_000, 520_000, 1_300_000],
            &[700_000, 900_000, 911_000, 1_100_000, 701_000, 750_000]
        ),
        PerfSignal::Regression
    );
}
