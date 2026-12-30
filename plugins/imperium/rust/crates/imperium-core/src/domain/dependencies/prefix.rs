//! Q3. Для каждого проверяемого префикса строим компоненты сильной связности
//! итеративным алгоритмом Косарайю. Порядок обхода здесь не влияет на путь Q4.
use super::{DependencyKind, IndexedEdge};

fn finish_order(next: &[Vec<usize>]) -> Vec<usize> {
    let mut order = Vec::with_capacity(next.len());
    let mut seen = vec![false; next.len()];
    let mut stack = Vec::new();
    for root in 0..next.len() {
        if seen[root] {
            continue;
        }
        seen[root] = true;
        stack.push((root, next[root].iter()));
        while let Some((node, children)) = stack.last_mut() {
            if let Some(&child) = children.next() {
                if !seen[child] {
                    seen[child] = true;
                    stack.push((child, next[child].iter()));
                }
            } else {
                order.push(*node);
                stack.pop();
            }
        }
    }
    order
}

fn components(next: &[Vec<usize>], reverse: &[Vec<usize>]) -> Vec<usize> {
    let mut labels = vec![usize::MAX; next.len()];
    let mut stack = Vec::new();
    for root in finish_order(next).into_iter().rev() {
        if labels[root] != usize::MAX {
            continue;
        }
        labels[root] = root;
        stack.push(root);
        while let Some(node) = stack.pop() {
            for &parent in &reverse[node] {
                if labels[parent] == usize::MAX {
                    labels[parent] = root;
                    stack.push(parent);
                }
            }
        }
    }
    labels
}

fn closes_cycle(nodes: usize, old: &[IndexedEdge], prefix: &[IndexedEdge]) -> bool {
    let mut next = vec![Vec::new(); nodes];
    let mut reverse = vec![Vec::new(); nodes];
    for edge in old.iter().chain(prefix) {
        if edge.kind == DependencyKind::Blocks {
            next[edge.task].push(edge.depends_on);
            reverse[edge.depends_on].push(edge.task);
        }
    }
    let labels = components(&next, &reverse);
    // Старые циклы сами по себе не мешают. Учитываем и повторы, и петли.
    prefix
        .iter()
        .any(|e| e.kind == DependencyKind::Blocks && labels[e.task] == labels[e.depends_on])
}

pub(super) fn first_cycle(
    nodes: usize,
    old: &[IndexedEdge],
    batch: &[IndexedEdge],
) -> Option<usize> {
    if batch.is_empty() || !closes_cycle(nodes, old, batch) {
        return None;
    }
    // good и bad — длины префиксов. Добавление рёбер не разбивает компоненты.
    let (mut good, mut bad) = (0, batch.len());
    while bad - good > 1 {
        let mid = good + (bad - good) / 2;
        if closes_cycle(nodes, old, &batch[..mid]) {
            bad = mid;
        } else {
            good = mid;
        }
    }
    Some(good)
}
