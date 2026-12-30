//! Выбор пары `nodeId+hostId` (PR-05b, проверка (5); T1284). Годность кандидата — факт снимка: ядро
//! несовместимость и занятость не вычисляет, а только выбирает пару либо причину.

use super::limits::LIMIT_REACHED;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CandidateState {
    Ok,
    /// Узел годен, но его ёмкость занята.
    Busy,
    NodeUnreachable,
    NodeIncompatible,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub node_id: String,
    pub host_id: String,
    pub state: CandidateState,
}

fn any(candidates: &[Candidate], state: CandidateState) -> bool {
    candidates.iter().any(|c| c.state == state)
}

/// Некому исполнять: нет ни годной, ни занятой пары (строка 5 таблицы тика).
/// T1284 (5): все кандидаты в одном состоянии — это состояние; смешанные и пустой перечень — `no_executor`.
pub fn unsuitable(candidates: &[Candidate]) -> Option<&'static str> {
    if any(candidates, CandidateState::Ok) || any(candidates, CandidateState::Busy) {
        return None;
    }
    let all = |state| !candidates.is_empty() && candidates.iter().all(|c| c.state == state);
    Some(if all(CandidateState::NodeUnreachable) {
        "node_unreachable"
    } else if all(CandidateState::NodeIncompatible) {
        "node_incompatible"
    } else {
        "no_executor"
    })
}

/// Годной пары нет, но есть занятая (строка 7 таблицы тика).
/// T1284, решение координатора: это лимит ёмкости, а не отсутствие исполнителя.
pub fn occupied(candidates: &[Candidate]) -> Option<&'static str> {
    (!any(candidates, CandidateState::Ok) && any(candidates, CandidateState::Busy))
        .then_some(LIMIT_REACHED)
}

/// Выдачи этого тика по парам.
#[derive(Default)]
pub struct Issues<'a> {
    count: BTreeMap<(&'a str, &'a str), u32>,
}

impl<'a> Issues<'a> {
    /// T1284 (5): годная пара с наименьшим числом выдач в этом тике, при равенстве — наименьшая
    /// `(node_id, host_id)`. Выбранной паре выдача засчитывается.
    pub fn assign(&mut self, candidates: &'a [Candidate]) -> Option<&'a Candidate> {
        let pair = |c: &'a Candidate| (c.node_id.as_str(), c.host_id.as_str());
        let chosen = candidates
            .iter()
            .filter(|c| c.state == CandidateState::Ok)
            .min_by_key(|c| (self.count.get(&pair(c)).copied().unwrap_or(0), pair(c)))?;
        *self.count.entry(pair(chosen)).or_insert(0) += 1;
        Some(chosen)
    }
}
