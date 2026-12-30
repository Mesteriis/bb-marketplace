//! Закрытая грамматика ADR-0014 §11.22. Не отбрасываем знаки или хвосты чисел.
use super::proposal::{MAX_WHOLE_MS, Metric};

fn integer(token: &str) -> Option<i64> {
    if !token.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    token.parse().ok()
}

fn milliseconds(tokens: &[&str]) -> Option<i64> {
    match tokens {
        [n, "мс" | "ms"] => integer(n),
        [n] => integer(n.strip_suffix("мс").or_else(|| n.strip_suffix("ms"))?),
        _ => None,
    }
}

fn p95(tokens: &[&str]) -> Option<i64> {
    let bound = tokens.strip_prefix(&["должен", "быть"]).unwrap_or(tokens);
    match bound {
        ["до" | "max", rest @ ..] | ["не", "больше", rest @ ..] => milliseconds(rest),
        _ => milliseconds(tokens),
    }
    .filter(|n| (1..=MAX_WHOLE_MS).contains(n))
}

fn complexity(tokens: &[&str]) -> Option<i64> {
    match tokens {
        ["до" | "выше" | "above" | "max", n]
        | ["не", "больше", n]
        | ["above", n, "is", "not", "acceptable"] => integer(n),
        _ => None,
    }
    .filter(|n| (1..=1000).contains(n))
}

fn function_name(token: &str) -> bool {
    let name = token
        .strip_prefix('`')
        .and_then(|s| s.strip_suffix('`'))
        .unwrap_or(token);
    !name.is_empty() && name.chars().all(|c| c.is_alphabetic() || c == '_')
}

pub(super) fn boundary(text: &str) -> Option<(Metric, i64)> {
    let lower = text.trim().to_lowercase();
    let sentence = lower.strip_suffix('.').unwrap_or(&lower);
    // Ограничиваем число токенов самой длинной поддержанной фразой плюс один.
    let words: Vec<_> = sentence.split_whitespace().take(12).collect();
    if words.len() > 11 {
        return None;
    }
    let clause = match words.as_slice() {
        ["p95", rest @ ..] => return Some((Metric::P95, p95(rest)?)),
        ["функция", name, "слишком", "сложная,", rest @ ..] if function_name(name) => {
            rest
        }
        other => other,
    };
    match clause {
        ["ограничьте", "сложность", rest @ ..] | ["сложность" | "complexity", rest @ ..] => {
            Some((Metric::Complexity, complexity(rest)?))
        }
        _ => None,
    }
}
