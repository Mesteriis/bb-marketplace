//! Тик планировщика (PR-05b): очередь готовых задач, выдача слотов и решение в форме PR-05a. Чистая функция
//! снимка и политики; применяет намерения P6B-01. Таймеров нет: времени освобождения слота во входе нет (D377).
//! Действия и размещения идут в порядке очереди; у выбранной задачи `reserve_slot` стоит перед
//! `create_assignment`: резерв берётся раньше назначения (D406).

use super::decision::{Action, Decision, Intent, Precondition};
use super::limits::{Campaign, Fairness, LIMIT_REACHED, Limits, MAX_SLOT_SEQ, Pause, Rotation};
use super::ready::{QueueTask, Standing, is_consistent, standing};
use super::select_executor::{Candidate, Issues};
use super::task_machine::TaskPhase;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};

/// Причины тика (data-schema §0.1).
const SELECTED: &str = "selected";
const SELECTED_FAIR: &str = "selected_fair";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TickSnapshot {
    pub tasks: Vec<QueueTask>,
    pub campaigns: Vec<Campaign>,
    pub limits: Limits,
    pub fairness: Fairness,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TickPolicy {
    /// Слотов подряд у одной кампании при чужой очереди, от 1 (ПТУ-7; умолчание задаёт вызывающий).
    pub fair_run_limit: u32,
}

/// Выбранная пара для `create_assignment` (T1284 (1)): ровно одна на каждое, в порядке этих действий.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Placement {
    pub task_id: String,
    pub node_id: String,
    pub host_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tick {
    pub decision: Decision,
    pub placements: Vec<Placement>,
    /// Состояние справедливости после всех выдач тика.
    pub fairness: Fairness,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TickError {
    /// Пустой id задачи (действие без задачи запрещено PR-05a) либо пустой узел или host кандидата.
    EmptyId,
    DuplicateId,
    UnknownCampaign,
    InconsistentTask,
    BadFairness,
    /// Счёт выдач вышел бы за целые, точно представимые кодеком.
    SlotCountOverflow,
    InvalidPolicy,
}

/// T1284 (2): больше `priority` — раньше; затем `(создана, id)`.
type Rank<'a> = (Reverse<i64>, u64, &'a str);

fn rank(task: &QueueTask) -> Rank<'_> {
    (Reverse(task.priority), task.created_ms, task.id.as_str())
}

/// Решение тика: задачи фазы `ready` без живого назначения получают запуск либо `wait_until` с причиной, прочие —
/// ничего.
pub fn tick(snapshot: &TickSnapshot, policy: &TickPolicy) -> Result<Tick, TickError> {
    if policy.fair_run_limit == 0 {
        return Err(TickError::InvalidPolicy);
    }
    let pauses = campaign_pauses(&snapshot.campaigns)?;
    countable(&snapshot.fairness, snapshot.limits)?;
    let mut outcome = Outcome::default();
    let mut queue = Queue::default();
    let mut ids = BTreeSet::new();
    for task in &snapshot.tasks {
        claim(&mut ids, &task.id)?;
        let pause = admit(task, &pauses)?;
        // Строка 0 таблицы: назначенная задача действий не получает, её слот уже в `parallel_used`.
        if task.phase != TaskPhase::Ready || task.has_live_assignment {
            continue;
        }
        queue.take(task, standing(task, pause), &mut outcome);
    }
    let rotation = Rotation::new(&snapshot.fairness, policy.fair_run_limit, &pauses);
    let fairness = queue.issue(snapshot.limits.free_slots(), rotation, &mut outcome);
    Ok(outcome.finish(fairness))
}

/// Состояние согласовано, и выдачи этого тика не выведут счёт за точные целые.
fn countable(fairness: &Fairness, limits: Limits) -> Result<(), TickError> {
    if !fairness.is_valid() {
        return Err(TickError::BadFairness);
    }
    let after = fairness
        .slot_seq
        .saturating_add(u64::from(limits.parallel_capacity));
    if after > MAX_SLOT_SEQ {
        return Err(TickError::SlotCountOverflow);
    }
    Ok(())
}

/// Задача согласована и называет кампанию снимка; возвращает вид паузы кампании.
fn admit(
    task: &QueueTask,
    pauses: &BTreeMap<&str, Option<Pause>>,
) -> Result<Option<Pause>, TickError> {
    named(&task.executors)?;
    let pause = pauses
        .get(task.campaign_id.as_str())
        .ok_or(TickError::UnknownCampaign)?;
    if !is_consistent(task) {
        return Err(TickError::InconsistentTask);
    }
    Ok(*pause)
}

/// Каждый id задачи — непустой и встречается один раз.
fn claim<'a>(ids: &mut BTreeSet<&'a str>, id: &'a str) -> Result<(), TickError> {
    if id.is_empty() {
        return Err(TickError::EmptyId);
    }
    if !ids.insert(id) {
        return Err(TickError::DuplicateId);
    }
    Ok(())
}

/// Пару с пустым узлом или host применить нельзя; одна пара дважды — два состояния одного кандидата.
fn named(candidates: &[Candidate]) -> Result<(), TickError> {
    let mut pairs = BTreeSet::new();
    for c in candidates {
        if c.node_id.is_empty() || c.host_id.is_empty() {
            return Err(TickError::EmptyId);
        }
        if !pairs.insert((&c.node_id, &c.host_id)) {
            return Err(TickError::DuplicateId);
        }
    }
    Ok(())
}

/// Кампания → вид её паузы; одна кампания дважды — отказ.
fn campaign_pauses(campaigns: &[Campaign]) -> Result<BTreeMap<&str, Option<Pause>>, TickError> {
    let mut pauses = BTreeMap::new();
    for campaign in campaigns {
        if pauses
            .insert(campaign.id.as_str(), campaign.pause)
            .is_some()
        {
            return Err(TickError::DuplicateId);
        }
    }
    Ok(pauses)
}

type Entry<'a> = (Rank<'a>, &'a QueueTask);

/// Кандидаты по кампаниям (у каждой очереди старшая задача в конце вектора) и кампании с занятым узлом.
#[derive(Default)]
struct Queue<'a> {
    lanes: BTreeMap<&'a str, Vec<Entry<'a>>>,
    held: BTreeSet<&'a str>,
}

impl<'a> Queue<'a> {
    fn take(&mut self, task: &'a QueueTask, standing: Standing, outcome: &mut Outcome<'a>) {
        match standing {
            Standing::Stopped(reason) => outcome.wait(task, reason),
            Standing::Busy(reason) => {
                outcome.wait(task, reason);
                self.held.insert(&task.campaign_id);
            }
            Standing::Candidate => self.add(task),
        }
    }

    fn add(&mut self, task: &'a QueueTask) {
        self.lanes
            .entry(&task.campaign_id)
            .or_default()
            .push((rank(task), task));
    }

    /// Раздаёт свободные слоты; кому не хватило — `limit_reached`. Возвращает состояние справедливости.
    fn issue(
        mut self,
        slots: u32,
        mut rotation: Rotation<'a, Rank<'a>>,
        outcome: &mut Outcome<'a>,
    ) -> Fairness {
        for campaign in &self.held {
            rotation.hold(campaign);
        }
        for (campaign, lane) in &mut self.lanes {
            lane.sort_by_key(|entry| Reverse(entry.0));
            if let Some(head) = lane.last() {
                rotation.join(campaign, head.0);
            }
        }
        let mut issues = Issues::default();
        for _ in 0..slots {
            let Some((campaign, fair)) = rotation.next() else {
                break;
            };
            let lane = self.lanes.entry(campaign).or_default();
            let Some((_, task)) = lane.pop() else {
                break;
            };
            rotation.issued(campaign, lane.last().map(|entry| entry.0));
            // Готовая задача всегда имеет годную пару: иначе это не кандидат (`standing`).
            let Some(candidate) = issues.assign(&task.executors) else {
                break;
            };
            outcome.start(task, candidate, if fair { SELECTED_FAIR } else { SELECTED });
        }
        for (_, task) in self.lanes.values().flatten() {
            outcome.wait(task, LIMIT_REACHED);
        }
        rotation.into_state()
    }
}

/// Что решено по задаче очереди.
enum Verdict<'a> {
    Wait(&'static str),
    Start(&'a Candidate, &'static str),
}

#[derive(Default)]
struct Outcome<'a> {
    verdicts: Vec<(Rank<'a>, &'a QueueTask, Verdict<'a>)>,
}

impl<'a> Outcome<'a> {
    fn wait(&mut self, task: &'a QueueTask, reason: &'static str) {
        self.verdicts
            .push((rank(task), task, Verdict::Wait(reason)));
    }

    fn start(&mut self, task: &'a QueueTask, candidate: &'a Candidate, reason: &'static str) {
        self.verdicts
            .push((rank(task), task, Verdict::Start(candidate, reason)));
    }

    /// Порядок выхода — порядок очереди, а не порядок выдачи и не порядок снимка.
    fn finish(mut self, fairness: Fairness) -> Tick {
        self.verdicts.sort_by_key(|(rank, ..)| *rank);
        let mut tick = Tick {
            decision: Decision {
                actions: Vec::new(),
                wake_at_ms: None,
                preconditions: Vec::new(),
            },
            placements: Vec::new(),
            fairness,
        };
        for (_, task, verdict) in self.verdicts {
            write(&mut tick, task, verdict);
        }
        tick
    }
}

fn action(task: &QueueTask, intent: Intent, reason: &'static str) -> Action {
    Action {
        task_id: task.id.clone(),
        intent,
        reason,
    }
}

/// Действия, предусловие и размещение одной задачи. Резерв и запуск идут только парой (PR-05a, «Ворота
/// запускающих решений»).
fn write(tick: &mut Tick, task: &QueueTask, verdict: Verdict<'_>) {
    tick.decision.preconditions.push(Precondition {
        entity: "task",
        id: task.id.clone(),
        rev: task.rev,
    });
    let actions = &mut tick.decision.actions;
    match verdict {
        Verdict::Wait(reason) => actions.push(action(task, Intent::WaitUntil, reason)),
        Verdict::Start(candidate, reason) => {
            actions.push(action(task, Intent::ReserveSlot, reason));
            actions.push(action(task, Intent::CreateAssignment, reason));
            tick.placements.push(Placement {
                task_id: task.id.clone(),
                node_id: candidate.node_id.clone(),
                host_id: candidate.host_id.clone(),
            });
        }
    }
}
