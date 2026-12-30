//! Лимиты выдачи тика (PR-05b): свободные слоты и справедливость между кампаниями по правилу давности (ПТУ-7;
//! P6B-01 (3), R11-17; D421). Состояние справедливости ядро не хранит: получает и возвращает.

use std::collections::{BTreeMap, BTreeSet};

/// Наибольшее целое, которое кодек передаёт точно: счёт выдач за него не выходит.
pub(super) const MAX_SLOT_SEQ: u64 = (1 << 53) - 1;

/// Причина тика: задача готова, но запустить её сейчас негде или нечем (data-schema §0.1).
pub(super) const LIMIT_REACHED: &str = "limit_reached";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub parallel_capacity: u32,
    pub parallel_used: u32,
}

impl Limits {
    /// Занято больше ёмкости (её уменьшили на ходу) — свободных слотов нет.
    pub fn free_slots(&self) -> u32 {
        self.parallel_capacity.saturating_sub(self.parallel_used)
    }
}

/// Вид паузы кампании: от него зависит, кто вправе её снять (data-schema §0a.3).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pause {
    ByOwner,
    Unverified,
}

impl Pause {
    pub fn reason(self) -> &'static str {
        match self {
            Pause::ByOwner => "paused_by_owner",
            Pause::Unverified => "paused_unverified",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Campaign {
    pub id: String,
    pub pause: Option<Pause>,
}

/// Кампания, ждавшая слота, и счётчик выдач, с которого она ждёт.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Waiting {
    pub campaign_id: String,
    pub since: u64,
}

/// Состояние между тиками: вызывающий хранит его и возвращает как есть.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Fairness {
    pub last_campaign: Option<String>,
    /// Серия кампании `last_campaign`: выдач ей подряд.
    pub run: u32,
    /// Всего выдач.
    pub slot_seq: u64,
    pub waiting: Vec<Waiting>,
}

impl Fairness {
    /// Каждая ждущая названа один раз и не из будущего; без последней кампании нет и серии. Кампании не из
    /// снимка — не отказ: вызывающий возвращает состояние без толкования (D427).
    pub fn is_valid(&self) -> bool {
        let mut seen = BTreeSet::new();
        let waiting = self
            .waiting
            .iter()
            .all(|w| seen.insert(&w.campaign_id) && w.since <= self.slot_seq);
        waiting && (self.last_campaign.is_some() || self.run == 0)
    }
}

/// Кампании одного тика: кто получает следующий слот и чей стаж переходит дальше. `R` — место задачи в очереди.
/// Претендент — задача, которую останавливает только ёмкость; кандидат — претендент с парой `ok`.
pub struct Rotation<'a, R> {
    fair_run_limit: u32,
    slot_seq: u64,
    run: u32,
    last: Option<&'a str>,
    /// Стаж из прошлого тика.
    carried: BTreeMap<&'a str, u64>,
    /// Стаж кампаний с претендентом: то, что уйдёт в `waiting`.
    since: BTreeMap<&'a str, u64>,
    /// Кампании с претендентом без пары `ok`: стаж переживает выдачу последнего кандидата.
    held: BTreeSet<&'a str>,
    /// Кампания с кандидатом → место первого из них.
    lanes: BTreeMap<&'a str, R>,
    /// Первые кандидаты кампаний по очереди.
    heads: BTreeSet<(R, &'a str)>,
    /// Кампании по давности ожидания; при равенстве — по очереди.
    ages: BTreeSet<(u64, R, &'a str)>,
}

impl<'a, R: Ord + Copy> Rotation<'a, R> {
    /// Последнюю кампанию не из снимка (`known`) читает как отсутствующую, с серией 0.
    pub fn new<V>(state: &'a Fairness, fair_run_limit: u32, known: &BTreeMap<&str, V>) -> Self {
        let last = state.last_campaign.as_deref();
        let last = last.filter(|&id| known.contains_key(id));
        let carried = state.waiting.iter();
        Rotation {
            fair_run_limit,
            slot_seq: state.slot_seq,
            run: last.map_or(0, |_| state.run),
            last,
            carried: carried.map(|w| (w.campaign_id.as_str(), w.since)).collect(),
            since: BTreeMap::new(),
            held: BTreeSet::new(),
            lanes: BTreeMap::new(),
            heads: BTreeSet::new(),
            ages: BTreeSet::new(),
        }
    }

    /// Стаж кампании с претендентом; не ждавшая раньше ждёт с начала тика и вперёд не прыгает. Зовётся до
    /// первой выдачи.
    fn enter(&mut self, campaign: &'a str) -> u64 {
        let since = self.carried.get(campaign).copied();
        *self
            .since
            .entry(campaign)
            .or_insert(since.unwrap_or(self.slot_seq))
    }

    /// Кампания с претендентом без пары `ok`: слот получить не может, стаж держит.
    pub fn hold(&mut self, campaign: &'a str) {
        self.enter(campaign);
        self.held.insert(campaign);
    }

    /// Кампания с кандидатом.
    pub fn join(&mut self, campaign: &'a str, head: R) {
        let since = self.enter(campaign);
        self.place(campaign, since, head);
    }

    fn place(&mut self, campaign: &'a str, since: u64, head: R) {
        self.lanes.insert(campaign, head);
        self.heads.insert((head, campaign));
        self.ages.insert((since, head, campaign));
    }

    /// Кампания следующего слота и признак «слот получила не первая по очереди задача».
    pub fn next(&self) -> Option<(&'a str, bool)> {
        let first = self.heads.first()?.1;
        let chosen = self
            .overdue()
            .or_else(|| self.relieve(first))
            .unwrap_or(first);
        Some((chosen, chosen != first))
    }

    /// (а): дольше всех ждущая, если ждёт не меньше `(K − 1) · (L + 1)` выдач.
    fn overdue(&self) -> Option<&'a str> {
        let &(since, _, campaign) = self.ages.first()?;
        let others = self.lanes.len() as u64 - 1;
        let threshold = others.saturating_mul(u64::from(self.fair_run_limit) + 1);
        (self.slot_seq - since >= threshold).then_some(campaign)
    }

    /// (б): первая по очереди набрала серию — дольше всех ждущая из других.
    fn relieve(&self, first: &str) -> Option<&'a str> {
        if self.last != Some(first) || self.run < self.fair_run_limit {
            return None;
        }
        let mut others = self.ages.iter().map(|&(.., campaign)| campaign);
        others.find(|&campaign| campaign != first)
    }

    /// Слот отдан; `head` — место следующего кандидата той же кампании.
    pub fn issued(&mut self, campaign: &'a str, head: Option<R>) {
        let since = self.since.remove(campaign);
        if let Some((old, since)) = self.lanes.remove(campaign).zip(since) {
            self.heads.remove(&(old, campaign));
            self.ages.remove(&(since, old, campaign));
        }
        self.slot_seq = self.slot_seq.saturating_add(1);
        self.run = if self.last == Some(campaign) {
            self.run.saturating_add(1)
        } else {
            1
        };
        self.last = Some(campaign);
        self.restart(campaign, head);
    }

    /// Получившая слот ждёт заново, пока у неё остался претендент.
    fn restart(&mut self, campaign: &'a str, head: Option<R>) {
        if head.is_some() || self.held.contains(campaign) {
            self.since.insert(campaign, self.slot_seq);
        }
        if let Some(head) = head {
            self.place(campaign, self.slot_seq, head);
        }
    }

    /// Состояние после всех выдач тика: ждущими остаются кампании с претендентами.
    pub fn into_state(self) -> Fairness {
        let waiting = self.since.iter().map(|(id, &since)| Waiting {
            campaign_id: (*id).to_string(),
            since,
        });
        Fairness {
            waiting: waiting.collect(),
            last_campaign: self.last.map(str::to_string),
            run: self.run,
            slot_seq: self.slot_seq,
        }
    }
}
