use Metric::{Complexity, P95};
use imperium_core::quality::{Measurement, Metric, PolicyFragment, Proposal, propose_rule};
use imperium_core::quality::{
    P95Limit,
    PreviousLimit::{Decimal, Integer},
};

fn policy() -> PolicyFragment<'static> {
    PolicyFragment {
        max_complexity: 10,
        p95: P95Limit::checked(Integer(100), 100000).unwrap(),
    }
}

#[test]
fn adr14_ac_qg_230_complexity() {
    for (text, expected) in [
        (
            "функция `f` слишком сложная, ограничьте сложность до 12",
            12,
        ),
        ("complexity above 8 is not acceptable", 8),
        ("Сложность выше 1", 1),
        ("complexity max 1000.", 1000),
        ("сложность не больше 9", 9),
    ] {
        let Proposal::Policy {
            metric,
            old,
            new,
            old_us: None,
            new_us: None,
            diff,
            examples,
        } = propose_rule(text, &policy(), &[])
        else {
            panic!()
        };
        assert_eq!((metric, old, new), (Complexity, Integer(10), expected));
        assert!(examples.is_empty());
        if expected == 12 {
            assert_eq!(
                diff,
                "@@ -1 +1 @@\n-\"maxComplexity\": 10\n+\"maxComplexity\": 12\n"
            );
        }
    }
}

#[test]
fn p95_examples_only_above_limit_in_input_order() {
    let data = [
        (Complexity, 81, "x"),
        (P95, 80000, "y"),
        (P95, 81000, "b"),
        (P95, 82000, "a"),
        (P95, 83000, "c"),
        (P95, 84000, "d"),
    ]
    .map(|(metric, observed, symbol)| Measurement {
        metric,
        observed,
        symbol,
    });
    for text in ["p95 должен быть не больше 80 мс", "P95 80ms"] {
        assert_eq!(
            propose_rule(text, &policy(), &data),
            Proposal::Policy {
                metric: P95,
                old: Integer(100),
                new: 80,
                old_us: Some(100000),
                new_us: Some(80000),
                diff: "@@ -1 +1 @@\n-\"p95MaxMs\": 100\n+\"p95MaxMs\": 80\n".into(),
                examples: vec!["b", "a", "c"]
            }
        );
    }
}

#[test]
fn ambiguous_unknown_or_invalid_requires_review() {
    for text in [
        "функция f слишком сложная, p95 должен быть не больше 80 мс 15",
        "код выглядит запутанно",
        "сложность до 0",
        "сложность до 1001",
        "сложность до 12, а раньше 15",
        "сложность до -1",
        "сложность до 1.5",
        "complexity above 8 is acceptable",
        "complexity 8",
        "complexity max 8foo",
        "p95 80",
        "p95 0 ms",
        "p95 80 s",
        "p95 80 ms complexity",
        "несложность до 12",
        "не ограничивайте сложность до 8",
        "сложность до 99999999999999999999999",
        "",
    ] {
        assert_eq!(
            propose_rule(text, &policy(), &[]),
            Proposal::ManualReview,
            "{text}"
        );
    }
}

#[test]
fn ambiguous_metrics_quotes_and_numbers() {
    for text in [
        "сложность до +2",
        "сложность до 12 15",
        "p95 12.5 ms",
        "функция f слишком сложная, p95 80 мс",
        "функция `f слишком сложная, p95 80ms",
        "функция `f слишком сложная, сложность до 8",
        "функция f` слишком сложная, сложность до 8",
        "функция ``f`` слишком сложная, сложность до 8",
        "p95 9007199254741 ms",
        "p95 18446744073709551616 ms",
    ] {
        assert_eq!(
            propose_rule(text, &policy(), &[]),
            Proposal::ManualReview,
            "{text}"
        );
    }
}

#[test]
fn p95_positive_safe_milliseconds() {
    for (text, expected) in [
        ("p95 1000 ms", 1000),
        ("p95 1001 ms", 1001),
        ("p95 1500 ms", 1500),
        ("p95 2500мс", 2500),
        ("p95 max 120000 ms", 120000),
        ("p95 9007199254740 ms", 9007199254740),
    ] {
        let Proposal::Policy { metric, new, .. } = propose_rule(text, &policy(), &[]) else {
            panic!("{text}")
        };
        assert_eq!((metric, new), (P95, expected));
    }
}

#[test]
fn samples_in_microseconds_and_complexity_in_points() {
    let data = [
        (P95, 79999, "s79999"),
        (P95, 80000, "s80000"),
        (P95, 80001, "s80001"),
        (Complexity, 12, "equal"),
        (Complexity, 13, "over"),
    ]
    .map(|(metric, observed, symbol)| Measurement {
        metric,
        observed,
        symbol,
    });
    for (text, expected) in [
        ("p95 80 ms", "s80001"),
        ("функция f слишком сложная, сложность до 12", "over"),
    ] {
        let policy = PolicyFragment {
            max_complexity: 10,
            p95: P95Limit::checked(Integer(70), 70000).unwrap(),
        };
        let Proposal::Policy { examples, .. } = propose_rule(text, &policy, &data) else {
            panic!("{text}")
        };
        assert_eq!(examples, [expected]);
    }
}

#[test]
fn decimal_policy_rounds_half_up_once() {
    for (text, us) in [
        ("100.5", 100500),
        ("100.500499", 100500),
        ("100.500500", 100501),
        ("0.0005", 1),
        ("80.000499", 80000),
        ("9007199254740.991499", 9007199254740991),
    ] {
        let policy = PolicyFragment {
            max_complexity: 10,
            p95: P95Limit::checked(Decimal(text), us).unwrap(),
        };
        let Proposal::Policy {
            old,
            old_us,
            new_us,
            ..
        } = propose_rule("p95 не больше 80 мс", &policy, &[])
        else {
            panic!()
        };
        assert_eq!(
            (old, old_us, new_us),
            (Decimal(text), Some(us), Some(80000))
        );
    }
    for text in [
        "0.0004",
        "9007199254740.991500",
        "9223372036854775807",
        "1.0000000",
    ] {
        assert!(P95Limit::checked(Decimal(text), 1).is_none());
    }
}

#[test]
fn t975_pair_required_even_when_each_value_is_valid() {
    for (source, us) in [
        (Integer(100), 100001),
        (Decimal("100.5"), 100501),
        (Decimal("100"), 100000),
        (Decimal("0.0004"), 0),
        (Decimal("9007199254740.991500"), 9007199254740992),
        (Integer(-1), -1000),
        (Integer(0), 0),
    ] {
        assert!(P95Limit::checked(source, us).is_none());
    }
}
