//! Сравниваем функции выживания. Произведение двух знаменателей может не влезть в u128.
use std::cmp::Ordering;

fn compare(mut a: u128, mut b: u128, mut c: u128, mut d: u128) -> Ordering {
    let mut reverse = false;
    loop {
        let order = (a / b).cmp(&(c / d));
        let (r, s) = (a % b, c % d);
        if order != Ordering::Equal || r == 0 || s == 0 {
            let result = order.then(r.cmp(&s));
            return if reverse { result.reverse() } else { result };
        }
        (a, b, c, d) = (b, r, d, s);
        reverse = !reverse;
    }
}
fn survival([a, c, b]: [u64; 3], x: u64) -> (u128, u128) {
    if x >= b {
        return (0, 1);
    }
    if x <= a {
        return (1, 1);
    }
    let width = u128::from(b - a);
    if x <= c {
        let d = width * u128::from(c - a);
        (d - u128::from(x - a).pow(2), d)
    } else {
        (u128::from(b - x).pow(2), width * u128::from(b - c))
    }
}
/// Вход в миллисекундах в пределах года (ADR-0015 §2).
pub fn triangle(t: [u64; 3], spent: u64) -> Option<[u64; 2]> {
    if t[2] <= spent || t[2] > 31_536_000_000 || !t.is_sorted() {
        return None;
    }
    let (n, d) = survival(t, spent);
    Some([5, 1].map(|tail| {
        let (mut lo, mut hi) = (spent, t[2]);
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            let (p, q) = survival(t, mid);
            if compare(p, q, n * tail, d * 10).is_gt() {
                lo = mid + 1
            } else {
                hi = mid
            }
        }
        lo - spent
    }))
}

pub fn loss_tenths_ms(predicted: u64, actual: u64, percent: u8) -> String {
    let scale = if predicted > actual {
        100 - percent
    } else {
        percent
    };
    (u128::from(predicted.abs_diff(actual)) * u128::from(scale) / 10).to_string()
}

#[derive(Clone, Copy)]
pub struct Estimate<'a> {
    pub rev: u64,
    pub times: [u64; 3],
    pub hard: bool,
    pub work_type: Option<&'a str>,
    pub stamp: super::Stamp,
}
impl Estimate<'_> {
    pub fn bucket(&self) -> u64 {
        self.times[1].ilog2().into()
    }
}

/// Верхнее целое значение условного квантиля для конвейера.
/// Нулевой шаг допустим только как явная ещё не запущенная точка.
pub(super) fn pipeline_quantile(t: [u64; 3], spent: u64, percentile: u8) -> u64 {
    if spent == 0 && t[2] == 0 {
        return 0;
    }
    let (n, d) = survival(t, spent);
    let tail = u128::from(100 - percentile);
    let (mut lo, mut hi) = (spent, t[2]);
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        let (p, q) = survival(t, mid);
        if compare(p, q, n * tail, d * 100).is_gt() {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    lo - spent
}

#[cfg(test)]
mod pipeline_tests {
    use super::*;

    #[test]
    fn exact_pipeline_thresholds() {
        let t = [60_000, 120_000, 300_000];
        for (percent, cutoff) in [(50, 153_031), (90, 234_274)] {
            assert_eq!(pipeline_quantile(t, 0, percent), cutoff);
            for (ms, reached) in [(cutoff - 1, false), (cutoff, true)] {
                let (p, q) = survival(t, ms);
                assert_eq!(!compare(p, q, (100 - percent).into(), 100).is_gt(), reached);
            }
        }
        assert_eq!(pipeline_quantile(t, 0, 100), 300_000);
    }
}
