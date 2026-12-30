//! Общие помощники тестов: построение рёбер и независимая «наивная» проверка.
#![allow(dead_code)]

use imperium_core::DependencyEdge;
use std::collections::BTreeSet;

pub mod json;

pub fn edges(pairs: &[(&str, &str)]) -> Vec<DependencyEdge> {
    pairs
        .iter()
        .map(|(t, d)| DependencyEdge::new(*t, *d))
        .collect()
}

/// Независимый оракул: транзитивное замыкание достижимости по Уоршеллу на матрице.
/// Новое ребро task→dependsOn образует цикл ⇔ task == dependsOn или task достижим из dependsOn.
pub fn naive_makes_cycle(existing: &[DependencyEdge], edge: &DependencyEdge) -> bool {
    if edge.task == edge.depends_on {
        return true;
    }
    let names: BTreeSet<&str> = existing
        .iter()
        .flat_map(|e| [e.task.as_str(), e.depends_on.as_str()])
        .chain([edge.task.as_str(), edge.depends_on.as_str()])
        .collect();
    let names: Vec<&str> = names.into_iter().collect();
    let n = names.len();
    let idx = |s: &str| names.iter().position(|x| *x == s).unwrap();
    let mut reach = vec![vec![false; n]; n];
    for (i, row) in reach.iter_mut().enumerate() {
        row[i] = true;
    }
    for e in existing {
        reach[idx(&e.task)][idx(&e.depends_on)] = true;
    }
    for k in 0..n {
        let via_k = reach[k].clone();
        for row in reach.iter_mut().filter(|row| row[k]) {
            for (cell, &r) in row.iter_mut().zip(&via_k) {
                *cell |= r;
            }
        }
    }
    reach[idx(&edge.depends_on)][idx(&edge.task)]
}

/// Путь цикла корректен: [dependsOn, …, task, dependsOn]; все шаги, кроме последнего, — существующие рёбра.
pub fn assert_valid_cycle_path(
    existing: &[DependencyEdge],
    edge: &DependencyEdge,
    path: &[String],
) {
    if edge.task == edge.depends_on {
        assert_eq!(path, [edge.task.clone(), edge.task.clone()]);
        return;
    }
    assert!(path.len() >= 3, "путь короче трёх: {path:?}");
    assert_eq!(path.first(), Some(&edge.depends_on));
    assert_eq!(path.last(), Some(&edge.depends_on));
    assert_eq!(path[path.len() - 2], edge.task);
    for w in path[..path.len() - 1].windows(2) {
        assert!(
            existing
                .iter()
                .any(|e| e.task == w[0] && e.depends_on == w[1]),
            "шаг {} → {} не из существующих рёбер",
            w[0],
            w[1]
        );
    }
}

/// Детерминированный генератор (xorshift64*), без внешних зависимостей.
pub struct Rng(pub u64);

impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    pub fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}
