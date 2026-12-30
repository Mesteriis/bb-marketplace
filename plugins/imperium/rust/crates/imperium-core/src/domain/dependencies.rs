//! Граф зависимостей задач (контракт C-DOM-1, решения Q1–Q10, версия контракта 1).
//!
//! Направление ребра: `task → dependsOn` («task зависит от dependsOn»). Новое ребро образует цикл,
//! если `task` достижим из `dependsOn` по существующим блокирующим рёбрам или `task == dependsOn`.
//! Путь цикла: `[dependsOn, …, task, dependsOn]` (простой путь, замыкается узлом `dependsOn`).
//!
//! Результат не зависит от порядка входа: рёбра сортируются по `(task, dependsOn)` побайтово
//! (UTF-8, как `str`), дубликаты схлопываются, обход — в глубину с явным стеком (без рекурсии),
//! возвращается первый найденный путь. Функции чистые: снимок читается, ничего не хранится.
//! Проверяются только циклы через добавляемое ребро; уже существующие циклы ищет [`find_cycle`].
//!
//! Пределы Q7 относятся к итоговому графу вызова — существующий граф плюс добавляемое ребро (для пакета —
//! плюс все различные рёбра пакета): различных рёбер (тройка `task, dependsOn, kind`, оба `kind`) не больше
//! [`MAX_EDGES`], различных узлов не больше [`MAX_NODES`]. Дубликат счёт не увеличивает. Порядок проверок:
//! `invalid_id` → `unsupported_value` (в строковом входе при разборе `kind`) → `limit_exceeded` → цикл.
//!
//! Сложность: одиночная проверка — O(E log E). Пакет из k рёбер — O((E + k) log(E + k)) на канонизацию и
//! индекс, затем O((V + E + k) log(k + 1)) на поиск первого циклического префикса.
//! Путь на предыдущем префиксе восстанавливает одиночная проверка.

use std::collections::BTreeMap;

mod prefix;
mod raw;
pub use raw::validate_dependency_edges_raw;

/// Предел рёбер на вызов (Q7).
pub const MAX_EDGES: usize = 200_000;
/// Предел различных узлов на вызов (Q7).
pub const MAX_NODES: usize = 200_001;
/// Предельная длина идентификатора в байтах UTF-8 (Q6).
pub const MAX_ID_BYTES: usize = 256;

/// Вид зависимости (Q8). Блокирует только `Blocks`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DependencyKind {
    Blocks,
    DiscoveredFrom,
}

/// Неизвестное значение `kind` (код `unsupported_value`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnsupportedKind(pub String);

impl DependencyKind {
    pub fn parse(value: &str) -> Result<Self, UnsupportedKind> {
        match value {
            "blocks" => Ok(Self::Blocks),
            "discovered_from" => Ok(Self::DiscoveredFrom),
            other => Err(UnsupportedKind(other.to_string())),
        }
    }
}

/// `task` зависит от `depends_on`. Идентификаторы — непрозрачные строки, сравнение побайтовое (Q6).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DependencyEdge {
    pub task: String,
    pub depends_on: String,
    pub kind: DependencyKind,
}

impl DependencyEdge {
    /// Блокирующее ребро (`kind` по умолчанию — `blocks`).
    pub fn new(task: impl Into<String>, depends_on: impl Into<String>) -> Self {
        Self::with_kind(task, depends_on, DependencyKind::Blocks)
    }

    pub fn with_kind(
        task: impl Into<String>,
        depends_on: impl Into<String>,
        kind: DependencyKind,
    ) -> Self {
        Self {
            task: task.into(),
            depends_on: depends_on.into(),
            kind,
        }
    }
}

/// Код отказа; строковое имя — часть контракта.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RejectionCode {
    DependencyCycle,
    InvalidId,
    LimitExceeded,
    UnsupportedValue,
}

impl RejectionCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            RejectionCode::DependencyCycle => "dependency_cycle",
            RejectionCode::InvalidId => "invalid_id",
            RejectionCode::LimitExceeded => "limit_exceeded",
            RejectionCode::UnsupportedValue => "unsupported_value",
        }
    }
}

/// Решение о добавляемом ребре. `path` непуст только для `DependencyCycle`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DependencyDecision {
    /// Допустимо; `already_exists` — такая тройка `(task, dependsOn, kind)` уже есть (Q5), строку не вставлять.
    Allowed { already_exists: bool },
    Rejected {
        code: RejectionCode,
        path: Vec<String>,
    },
}

impl From<UnsupportedKind> for DependencyDecision {
    fn from(_: UnsupportedKind) -> Self {
        reject(RejectionCode::UnsupportedValue)
    }
}

/// Ошибка входа индексной формы: индекс узла вне таблицы узлов (дефект вызывающего, не доменный отказ).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IndexError {
    OutOfRange { index: usize },
}

/// Ребро в индексной форме: индексы в таблице узлов.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct IndexedEdge {
    pub task: usize,
    pub depends_on: usize,
    pub kind: DependencyKind,
}

impl IndexedEdge {
    pub fn new(task: usize, depends_on: usize) -> Self {
        Self::with_kind(task, depends_on, DependencyKind::Blocks)
    }

    pub fn with_kind(task: usize, depends_on: usize, kind: DependencyKind) -> Self {
        Self {
            task,
            depends_on,
            kind,
        }
    }
}

/// Позиция ребра в канонизированном пакете.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BatchAt {
    pub index: usize,
    pub edge: DependencyEdge,
}

/// Ребро канонизированного пакета с признаками.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BatchEdgeOutcome {
    pub edge: DependencyEdge,
    /// Такая тройка `(task, dependsOn, kind)` уже есть в графе: строку не вставлять.
    pub already_exists: bool,
    /// Сколько раз ребро повторено в пакете сверх первого вхождения (дубли схлопнуты в этот элемент).
    pub repeats: usize,
}

/// Решение для пакета: атомарно — при любом отказе отвергается весь пакет.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BatchDecision {
    /// Пакет допустим; рёбра — в канонизированном порядке (по `(task, dependsOn)` побайтово, без дублей).
    Allowed { edges: Vec<BatchEdgeOutcome> },
    /// `at` — ребро канонизированного пакета, на котором отказ; `None` — отказ не связан с ребром пакета
    /// (`limit_exceeded` — один раз по итоговому графу, позиция не возвращается; недопустимый id в графе).
    Rejected {
        code: RejectionCode,
        path: Vec<String>,
        at: Option<BatchAt>,
    },
}

/// Результат поиска цикла во всём графе.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CycleScan {
    Acyclic,
    /// Простой замкнутый путь: первый элемент равен последнему.
    Cycle {
        path: Vec<String>,
    },
    Rejected {
        code: RejectionCode,
    },
}

fn reject(code: RejectionCode) -> DependencyDecision {
    DependencyDecision::Rejected {
        code,
        path: Vec::new(),
    }
}

/// Проверяет ребро `edge` на снимке `existing` (порядок списка на результат не влияет).
pub fn validate_dependency_edge(
    existing: &[DependencyEdge],
    edge: &DependencyEdge,
) -> DependencyDecision {
    let mut table = NodeTable::default();
    let indexed: Vec<IndexedEdge> = existing.iter().map(|e| table.indexed(e)).collect();
    let new = table.indexed(edge);
    decide(&table.names, &indexed, new)
}

/// Индексная форма: `nodes` — таблица идентификаторов, рёбра и `edge` — индексы в ней.
/// Одинаковые строки в таблице — один узел (побайтовое равенство); записи, на которые никто не ссылается,
/// проверяются на `invalid_id`, но в предел узлов не входят.
pub fn validate_dependency_edge_indexed(
    nodes: &[String],
    edges: &[IndexedEdge],
    edge: IndexedEdge,
) -> Result<DependencyDecision, IndexError> {
    for e in edges.iter().chain(std::iter::once(&edge)) {
        for index in [e.task, e.depends_on] {
            if index >= nodes.len() {
                return Err(IndexError::OutOfRange { index });
            }
        }
    }
    // Каждый id таблицы проверяется, даже если ни одно ребро его не использует (Q7).
    if nodes.iter().any(|n| invalid_id(n)) {
        return Ok(reject(RejectionCode::InvalidId));
    }
    let mut table = NodeTable::default();
    let mut canon: Vec<Option<usize>> = vec![None; nodes.len()];
    let mut canonical = |i: usize| *canon[i].get_or_insert_with(|| table.intern(&nodes[i]));
    let mapped: Vec<IndexedEdge> = edges
        .iter()
        .map(|e| IndexedEdge::with_kind(canonical(e.task), canonical(e.depends_on), e.kind))
        .collect();
    let new = IndexedEdge::with_kind(canonical(edge.task), canonical(edge.depends_on), edge.kind);
    Ok(decide(&table.names, &mapped, new))
}

/// Пакет рёбер (принятие плана). Пакет канонизируется (сортировка по `(task, dependsOn, kind)` побайтово,
/// дубли схлопываются), затем каждое ребро проверяется с учётом принятых ранее рёбер пакета. Результат не
/// зависит от порядка входа; при отказе на k-м ребре отвергается весь пакет.
pub fn validate_dependency_edges(
    existing: &[DependencyEdge],
    batch: &[DependencyEdge],
) -> BatchDecision {
    let refuse = |code, at| BatchDecision::Rejected {
        code,
        path: Vec::new(),
        at,
    };
    let mut table = NodeTable::default();
    let old: Vec<IndexedEdge> = existing.iter().map(|e| table.indexed(e)).collect();
    let mut sorted: Vec<_> = batch.iter().collect();
    sorted.sort_unstable_by_key(|e| (&e.task, &e.depends_on, e.kind as u8));
    let mut canon = Vec::new();
    let mut groups = Vec::new();
    for group in sorted.chunk_by(|a, b| a == b) {
        canon.push(table.indexed(group[0]));
        groups.push((group[0], group.len() - 1));
    }
    let at = |k: usize| {
        Some(BatchAt {
            index: k,
            edge: groups[k].0.clone(),
        })
    };
    let bad = |i: usize| invalid_id(table.names[i]);
    if old.iter().any(|e| bad(e.task) || bad(e.depends_on)) {
        return refuse(RejectionCode::InvalidId, None);
    }
    if let Some(k) = canon.iter().position(|e| bad(e.task) || bad(e.depends_on)) {
        return refuse(RejectionCode::InvalidId, at(k));
    }
    // Предел — один раз по итоговому графу всего пакета, до обхода.
    let old_distinct = distinct_triples(&old);
    let added = canon
        .iter()
        .filter(|e| old_distinct.binary_search(&triple(e)).is_err())
        .count();
    if old_distinct.len() + added > MAX_EDGES || table.names.len() > MAX_NODES {
        return refuse(RejectionCode::LimitExceeded, None);
    }
    if let Some(k) = prefix::first_cycle(table.names.len(), &old, &canon) {
        let mut previous = old;
        previous.extend_from_slice(&canon[..k]);
        if let DependencyDecision::Rejected { code, path } =
            decide(&table.names, &previous, canon[k])
        {
            return BatchDecision::Rejected {
                code,
                path,
                at: at(k),
            };
        }
    }
    let mut outcomes = Vec::with_capacity(canon.len());
    for (edge, (original, repeats)) in canon.iter().zip(groups) {
        let already_exists = old_distinct.binary_search(&triple(edge)).is_ok();
        outcomes.push(BatchEdgeOutcome {
            edge: original.clone(),
            already_exists,
            repeats,
        });
    }
    BatchDecision::Allowed { edges: outcomes }
}

/// Ищет цикл среди блокирующих рёбер (health и диагностика, не часть проверки ребра).
/// Корни обхода и дети — в байтовом порядке имён; возвращается первый найденный простой цикл.
pub fn find_cycle(edges: &[DependencyEdge]) -> CycleScan {
    let mut table = NodeTable::default();
    let indexed: Vec<IndexedEdge> = edges.iter().map(|e| table.indexed(e)).collect();
    if let Some(code) = refusal(&table.names, distinct_triples(&indexed).len()) {
        return CycleScan::Rejected { code };
    }
    let mut graph = Graph::new(&table.names);
    graph.extend(
        indexed
            .iter()
            .filter(|e| e.kind == DependencyKind::Blocks)
            .map(|e| (e.task, e.depends_on)),
    );
    // 0 — не посещён, 1 — на пути, 2 — обработан.
    let mut state = vec![0u8; table.names.len()];
    for &root in &graph.order {
        if state[root] != 0 {
            continue;
        }
        state[root] = 1;
        let mut stack: Vec<(usize, usize)> = vec![(root, 0)];
        while let Some(&(node, idx)) = stack.last() {
            let Some(&child) = graph.next[node].get(idx) else {
                state[node] = 2;
                stack.pop();
                continue;
            };
            if let Some(top) = stack.last_mut() {
                top.1 = idx + 1;
            }
            match state[child] {
                0 => {
                    state[child] = 1;
                    stack.push((child, 0));
                }
                1 => {
                    let from = stack.iter().position(|&(n, _)| n == child).unwrap_or(0);
                    let mut path: Vec<String> = stack[from..]
                        .iter()
                        .map(|&(n, _)| table.names[n].to_string())
                        .collect();
                    path.push(table.names[child].to_string());
                    return CycleScan::Cycle { path };
                }
                _ => {}
            }
        }
    }
    CycleScan::Acyclic
}

/// Интернирование идентификаторов: номера в порядке первого появления. `BTreeMap`, а не `HashMap`:
/// никакой случайности (`RandomState` берёт энтропию ОС).
#[derive(Default)]
struct NodeTable<'a> {
    ids: BTreeMap<&'a str, usize>,
    names: Vec<&'a str>,
}

impl<'a> NodeTable<'a> {
    fn intern(&mut self, name: &'a str) -> usize {
        *self.ids.entry(name).or_insert_with(|| {
            self.names.push(name);
            self.names.len() - 1
        })
    }

    fn indexed(&mut self, e: &'a DependencyEdge) -> IndexedEdge {
        IndexedEdge::with_kind(self.intern(&e.task), self.intern(&e.depends_on), e.kind)
    }
}

fn invalid_id(name: &str) -> bool {
    name.is_empty() || name.len() > MAX_ID_BYTES
}

fn triple(e: &IndexedEdge) -> (usize, usize, u8) {
    (e.task, e.depends_on, e.kind as u8)
}

/// Различные рёбра (тройки), по возрастанию: для поиска и счёта после схлопывания дублей.
fn distinct_triples(edges: &[IndexedEdge]) -> Vec<(usize, usize, u8)> {
    let mut v: Vec<(usize, usize, u8)> = edges.iter().map(triple).collect();
    v.sort_unstable();
    v.dedup();
    v
}

/// Допустимость идентификаторов (Q6), затем пределы Q7 по итоговому графу: `distinct_edges` — число различных рёбер.
fn refusal(names: &[&str], distinct_edges: usize) -> Option<RejectionCode> {
    if names.iter().any(|n| invalid_id(n)) {
        return Some(RejectionCode::InvalidId);
    }
    if distinct_edges > MAX_EDGES || names.len() > MAX_NODES {
        return Some(RejectionCode::LimitExceeded);
    }
    None
}

/// Единственный алгоритм проверки одиночного ребра на индексах.
fn decide(names: &[&str], existing: &[IndexedEdge], new: IndexedEdge) -> DependencyDecision {
    let old_distinct = distinct_triples(existing);
    let already_exists = old_distinct.binary_search(&triple(&new)).is_ok();
    // Итоговый граф: существующие различные рёбра плюс добавляемое (если его ещё нет).
    if let Some(code) = refusal(names, old_distinct.len() + usize::from(!already_exists)) {
        return reject(code);
    }
    if new.kind == DependencyKind::DiscoveredFrom {
        // Не блокирует и в проверку цикла не входит (Q8).
        return DependencyDecision::Allowed { already_exists };
    }
    let mut graph = Graph::new(names);
    graph.extend(
        existing
            .iter()
            .filter(|e| e.kind == DependencyKind::Blocks)
            .map(|e| (e.task, e.depends_on)),
    );
    match graph.cycle_through(new.task, new.depends_on) {
        None => DependencyDecision::Allowed { already_exists },
        Some(path) => DependencyDecision::Rejected {
            code: RejectionCode::DependencyCycle,
            path: path.into_iter().map(|i| names[i].to_string()).collect(),
        },
    }
}

/// Граф блокирующих рёбер: списки смежности отсортированы по рангу имени (побайтово), без дублей.
struct Graph {
    /// `rank[узел]` — место имени в побайтовом порядке.
    rank: Vec<usize>,
    /// Узлы в побайтовом порядке имён.
    order: Vec<usize>,
    next: Vec<Vec<usize>>,
    /// Число входящих блокирующих рёбер.
    indegree: Vec<u32>,
    /// Метки посещения без сброса на каждый обход: узел посещён, если `stamp[узел] == epoch`.
    stamp: Vec<u32>,
    epoch: u32,
}

impl Graph {
    fn new(names: &[&str]) -> Self {
        let mut order: Vec<usize> = (0..names.len()).collect();
        order.sort_by(|&a, &b| names[a].as_bytes().cmp(names[b].as_bytes()));
        let mut rank = vec![0; names.len()];
        for (r, &node) in order.iter().enumerate() {
            rank[node] = r;
        }
        Self {
            rank,
            order,
            next: vec![Vec::new(); names.len()],
            indegree: vec![0; names.len()],
            stamp: vec![0; names.len()],
            epoch: 0,
        }
    }

    /// Загружает рёбра `(task, dependsOn)`: сортировка по рангам, дубли схлопываются.
    fn extend(&mut self, pairs: impl Iterator<Item = (usize, usize)>) {
        let mut pairs: Vec<(usize, usize)> = pairs.collect();
        pairs.sort_by_key(|&(t, d)| (self.rank[t], self.rank[d]));
        pairs.dedup();
        for (t, d) in pairs {
            self.next[t].push(d);
            self.indegree[d] += 1;
        }
    }

    /// Путь цикла, который замкнёт ребро `task → dependsOn`: `[dependsOn, …, task, dependsOn]`.
    fn cycle_through(&mut self, task: usize, depends_on: usize) -> Option<Vec<usize>> {
        if task == depends_on {
            return Some(vec![task, task]);
        }
        // Дёшево отсекаем: до `task` не дойти без входящего ребра, из `dependsOn` некуда идти без исходящих.
        if self.indegree[task] == 0 || self.next[depends_on].is_empty() {
            return None;
        }
        self.find_path(depends_on, task)
    }

    /// Обход в глубину с явным стеком от `start` в поисках `target`; путь — `[start, …, target, start]`.
    fn find_path(&mut self, start: usize, target: usize) -> Option<Vec<usize>> {
        self.epoch += 1;
        let epoch = self.epoch;
        self.stamp[start] = epoch;
        // Стек: узел на пути и индекс следующего ребёнка.
        let mut stack: Vec<(usize, usize)> = vec![(start, 0)];
        while let Some(&(node, idx)) = stack.last() {
            let Some(&child) = self.next[node].get(idx) else {
                stack.pop();
                continue;
            };
            if let Some(top) = stack.last_mut() {
                top.1 = idx + 1;
            }
            if child == target {
                let mut path: Vec<usize> = stack.iter().map(|&(n, _)| n).collect();
                path.push(child);
                path.push(start);
                return Some(path);
            }
            if self.stamp[child] != epoch {
                self.stamp[child] = epoch;
                stack.push((child, 0));
            }
        }
        None
    }
}
