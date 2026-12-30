//! `decide(snapshot, signal, policy, now) → {actions, wakeAt, preconditions}` (PR-05a, ADR-0012 §2,
//! литералы T1149).
//!
//! Каждое действие привязано к одной задаче снимка (`task_id`); действие без задачи или с чужой задачей — отказ.
//!
//! Таблица «фаза × правило → намерения» (тесты — `exec_table.rs`). В `inbox`, `accepted`, `archived`,
//! `cancelled` нет ни действий, ни таймеров. «Дольше порога» — строго больше; `wakeAt` всегда позже `now`.
//!
//! | правило | фазы | сигнал | намерение (причина) |
//! |---|---|---|---|
//! | S7 | analysis, ready, work, review | бюджет исчерпан | escalate (budget_exceeded) |
//! | S4 | те же | отпечаток повторён `same_failure_limit` раз | escalate (same_failure_limit) |
//! | S6 | те же | dispatch=unknown дольше T_settle×4 | escalate (unknown_attempt_state) |
//! | S2 | ready | без исполнителя дольше T и прошлая эскалация старше окна | escalate (no_executor) |
//! | S3 | analysis, work, review | передача не принята дольше T, `nudges < max_nudges` | nudge_recipient (handoff_unaccepted) |
//! | S3 | те же | то же, `nudges ≥ max_nudges` | propose_replacement (max_nudges) |
//! | S5 | review | нет независимой проверки дольше T и получатель не назначен | create_assignment (acceptance_pending) |
//! | S1 | analysis, work, review | тред завершён без результата дольше T | retry (finished_without_result) до `max_continuations`, затем escalate (max_continuations) |
//! | S8 | те же | тишина дольше T, фактов нет, запросы не исчерпаны | request_status (unknown_attempt_state) |
//! | S8 | те же | запрос отправлен, срок не истёк | wait_until (unknown_attempt_state), wakeAt = срок + 1 |
//! | S8 | те же | фактов нет, запросы исчерпаны (`max_status_requests`) | escalate (unknown_attempt_state) |
//! | S8 | те же | факт объясняет тишину | wait_until (причина факта); retry и escalate нет |
//! | S8 | те же | проверка: исполнитель не работает | как S1 (одно действие на задачу) |
//!
//! Завершённый тред: факты проверки S1 не отменяют; исключение — `rate_limited` (P6B-06 (3): `turn.failed`
//! по ограничению частоты → ожидание, а не перезапуск).
//! S1 и S8 применяются, пока результата нет: непринятая передача (S3) означает, что он получен.
//! «Получатель не назначен» — в снимке нет ни непринятой передачи, ни треда попытки (молчит или завершён).
//!
//! Запреты запуска (create_assignment, reserve_slot, retry, reassign) действуют на все правила:
//! `availability ≠ runnable` (кроме `waiting_decision/acceptance_pending` в review: там разрешено
//! создать ревью), бюджет исчерпан, dispatch=unknown, отпечаток повторён. Запуск на задачу не более одного.
//! По одной тишине (без невыполненной проверки) escalate и retry не выдаются (решение T1137).
//! `reserve_slot` зарезервирован за тиком PR-05b, `reassign` — за правилом ADR-0003 §6: S1–S8 их не выдают.

use super::task_machine::{Availability, TaskPhase};
use std::collections::BTreeSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    Evaluate,
}

/// Пороги (ADR-0012 §2): `t_ms` — T, `t_settle_ms` — T_settle (S6 использует T_settle×4).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Policy {
    pub t_ms: u64,
    pub t_settle_ms: u64,
    pub same_failure_limit: u32,
    pub max_continuations: u32,
    pub max_nudges: u32,
    /// Число запросов статуса до эскалации (не меньше 1). Значения по умолчанию в ядре нет.
    pub max_status_requests: u32,
    /// Окно S2 «один раз за окно» (не меньше 1). Значения по умолчанию в ядре нет.
    pub no_executor_window_ms: u64,
}

impl Policy {
    /// Нули отвергаются: `same_failure_limit = 0` сделал бы каждую чистую задачу «повторяющейся ошибкой»,
    /// `max_status_requests = 0` — эскалацию по одной тишине, `no_executor_window_ms = 0` — окно без длины.
    pub fn validate(&self) -> Result<(), DecideError> {
        if self.same_failure_limit == 0
            || self.max_status_requests == 0
            || self.no_executor_window_ms == 0
        {
            return Err(DecideError::InvalidPolicy);
        }
        Ok(())
    }
}

/// Факт, объясняющий тишину (решение T1137, шаг 2).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Explanation {
    ToolBusy,
    ApprovalRequired,
    RateLimited,
    NodeUnreachable,
}

/// Факты проверки статуса (T1137): нет, запрошена (со сроком), объяснена фактом из закрытого перечня, исполнитель не работает.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatusCheck {
    None,
    Requested { until_ms: u64 },
    Explained { by: Explanation },
    NotWorking,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dispatch {
    None,
    Unknown { since_ms: u64 },
    Sent,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskFact {
    pub id: String,
    pub rev: u64,
    pub phase: TaskPhase,
    pub availability: Availability,
    /// `task.block_reason` (data-schema §0a.3).
    pub block_reason: Option<&'static str>,
    pub phase_since_ms: u64,
    pub independent_review: bool,
    pub fingerprint_repeats: u32,
    pub dispatch: Dispatch,
    pub budget_exceeded: bool,
    /// Момент, когда тред завершился без результата (S1).
    pub finished_without_result_since_ms: Option<u64>,
    pub continuations: u32,
    pub ready_without_executor_since_ms: Option<u64>,
    /// Когда S2 последний раз эскалировал эту задачу (вызывающий берёт из `commissar_intervention`).
    pub no_executor_escalated_at_ms: Option<u64>,
    pub handoff_unaccepted_since_ms: Option<u64>,
    pub nudges: u32,
    pub quiet_since_ms: Option<u64>,
    pub status_check: StatusCheck,
    /// Сколько запросов статуса уже отправлено за эту тишину.
    pub status_requests: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    pub tasks: Vec<TaskFact>,
}

/// Закрытый перечень намерений (PR-05a, T1149). «Ничего не делать» — это отсутствие действий.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Intent {
    CreateAssignment,
    ReserveSlot,
    Retry,
    Reassign,
    Escalate,
    WaitUntil,
    RequestStatus,
    NudgeRecipient,
    ProposeReplacement,
}

/// Причины фактов «инструмент занят» и rate limit (решение владельца, T1149 В1): перечень S1–S8, не `block_reason`.
const TOOL_BUSY: &str = "tool_busy";
const RATE_LIMITED: &str = "rate_limited";

/// Причины правил S1–S8, которых нет среди `block_reason` (по алфавиту).
pub const RULE_REASONS: &[&str] = &[
    "finished_without_result",
    "handoff_unaccepted",
    "max_continuations",
    "max_nudges",
    RATE_LIMITED,
    "same_failure_limit",
    TOOL_BUSY,
];

impl Explanation {
    /// Код причины `wait_until` по факту.
    fn reason(self) -> &'static str {
        match self {
            Explanation::ApprovalRequired => "approval_required",
            Explanation::NodeUnreachable => "node_unreachable",
            Explanation::ToolBusy => TOOL_BUSY,
            Explanation::RateLimited => RATE_LIMITED,
        }
    }
}

impl Intent {
    /// Запускающие решения: отменяются воротами (доступность, бюджет, неизвестный исход, предел повторов).
    pub fn is_launch(self) -> bool {
        matches!(
            self,
            Intent::CreateAssignment | Intent::ReserveSlot | Intent::Retry | Intent::Reassign
        )
    }
}

/// Действие: намерение, относящееся к одной задаче снимка, и причина.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Action {
    pub task_id: String,
    pub intent: Intent,
    pub reason: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Precondition {
    pub entity: &'static str,
    pub id: String,
    pub rev: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Decision {
    pub actions: Vec<Action>,
    pub wake_at_ms: Option<u64>,
    pub preconditions: Vec<Precondition>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecideError {
    DuplicateTaskId,
    InvalidPolicy,
    /// Действие без задачи или с задачей вне снимка.
    ForeignIntent,
}

/// Проверка привязки: каждое действие относится к задаче снимка, причина непуста.
pub fn check_bound(decision: &Decision, snapshot: &Snapshot) -> Result<(), DecideError> {
    let ids: BTreeSet<&str> = snapshot.tasks.iter().map(|t| t.id.as_str()).collect();
    for action in &decision.actions {
        let known = ids.contains(action.task_id.as_str());
        if action.task_id.is_empty() || !known || action.reason.is_empty() {
            return Err(DecideError::ForeignIntent);
        }
    }
    Ok(())
}

/// Решение по снимку. Детерминированно: задачи сортируются по `id`, действия — по (задача, намерение, причина).
/// Время — только аргумент `now_ms`. «Дольше порога» — строго больше: при равенстве правило ещё не срабатывает.
pub fn decide(
    snapshot: &Snapshot,
    signal: Signal,
    policy: &Policy,
    now_ms: u64,
) -> Result<Decision, DecideError> {
    let Signal::Evaluate = signal;
    policy.validate()?;
    let mut tasks: Vec<&TaskFact> = snapshot.tasks.iter().collect();
    tasks.sort_by(|a, b| a.id.cmp(&b.id));
    if tasks.windows(2).any(|w| w[0].id == w[1].id) {
        return Err(DecideError::DuplicateTaskId);
    }

    let mut actions = Vec::new();
    let mut wake_at_ms: Option<u64> = None;
    let mut preconditions = Vec::new();
    for task in tasks {
        let (task_actions, timers) = evaluate(task, policy, now_ms);
        // wakeAt всегда строго позже now (T1149), в том числе при нулевом пороге.
        for at in timers
            .into_iter()
            .map(|at| at.max(now_ms.saturating_add(1)))
        {
            wake_at_ms = Some(wake_at_ms.map_or(at, |w| w.min(at)));
        }
        if !task_actions.is_empty() {
            preconditions.push(Precondition {
                entity: "task",
                id: task.id.clone(),
                rev: task.rev,
            });
        }
        actions.extend(task_actions);
    }
    actions.sort_by(|a, b| (&a.task_id, a.intent, a.reason).cmp(&(&b.task_id, b.intent, b.reason)));

    let decision = Decision {
        actions,
        wake_at_ms,
        preconditions,
    };
    check_bound(&decision, snapshot)?;
    Ok(decision)
}

/// Ворота запускающих решений (единственное место запретов запуска).
fn launch_allowed(t: &TaskFact, p: &Policy, intent: Intent) -> bool {
    available_for(t, intent)
        && !t.budget_exceeded
        && !matches!(t.dispatch, Dispatch::Unknown { .. })
        && t.fingerprint_repeats < p.same_failure_limit
}

/// §0a.3: запуск только для `runnable`. Одно исключение (глоссарий §3): в review ожидание
/// `acceptance_pending` — это «нет независимой проверки», и ревью можно назначить.
fn available_for(t: &TaskFact, intent: Intent) -> bool {
    t.availability == Availability::Runnable
        || (intent == Intent::CreateAssignment
            && t.phase == TaskPhase::Review
            && t.availability == Availability::WaitingDecision
            && t.block_reason == Some("acceptance_pending"))
}

/// Действия и таймеры `wakeAt` одной задачи по таблице модуля.
fn evaluate(t: &TaskFact, p: &Policy, now: u64) -> (Vec<Action>, Vec<u64>) {
    let mut rules = Rules {
        t,
        p,
        now,
        actions: Vec::new(),
        timers: Vec::new(),
    };
    if matches!(
        t.phase,
        TaskPhase::Analysis | TaskPhase::Ready | TaskPhase::Work | TaskPhase::Review
    ) {
        rules.safety();
        rules.no_executor();
        rules.handoff();
        rules.missing_review();
        rules.unfinished_attempt();
    }
    rules
        .actions
        .retain(|a| !a.intent.is_launch() || launch_allowed(t, p, a.intent));
    (rules.actions, rules.timers)
}

struct Rules<'a> {
    t: &'a TaskFact,
    p: &'a Policy,
    now: u64,
    actions: Vec<Action>,
    timers: Vec<u64>,
}

impl Rules<'_> {
    fn act(&mut self, intent: Intent, reason: &'static str) {
        self.actions.push(Action {
            task_id: self.t.id.clone(),
            intent,
            reason,
        });
    }

    fn wait(&mut self, reason: &'static str, until: u64) {
        self.act(Intent::WaitUntil, reason);
        self.timers.push(until);
    }

    /// Порог пройден? Если нет — ставит таймер на первый момент, когда будет пройден.
    fn older_than(&mut self, since: u64, limit: u64) -> bool {
        let passed = self.now.saturating_sub(since) > limit;
        if !passed {
            self.timers
                .push(since.saturating_add(limit).saturating_add(1));
        }
        passed
    }

    /// S7, S4, S6 — не зависят от фазы работы над задачей.
    fn safety(&mut self) {
        if self.t.budget_exceeded {
            // остановка и вопрос владельцу; повышение предела не выдаётся
            self.act(Intent::Escalate, "budget_exceeded");
        }
        if self.t.fingerprint_repeats >= self.p.same_failure_limit {
            self.act(Intent::Escalate, "same_failure_limit");
        }
        if let Dispatch::Unknown { since_ms } = self.t.dispatch
            && self.older_than(since_ms, self.p.t_settle_ms.saturating_mul(4))
        {
            self.act(Intent::Escalate, "unknown_attempt_state");
        }
    }

    /// S2: один раз за окно; момент прошлой эскалации ведёт вызывающий.
    fn no_executor(&mut self) {
        if self.t.phase == TaskPhase::Ready
            && let Some(since) = self.t.ready_without_executor_since_ms
            && self.older_than(since, self.p.t_ms)
            && self
                .t
                .no_executor_escalated_at_ms
                .is_none_or(|at| self.older_than(at, self.p.no_executor_window_ms))
        {
            self.act(Intent::Escalate, "no_executor");
        }
    }

    /// S3: напоминания до предела, затем предложение замены (замену выполняет не ядро). Не запуски.
    fn handoff(&mut self) {
        if self.t.phase != TaskPhase::Ready
            && let Some(since) = self.t.handoff_unaccepted_since_ms
            && self.older_than(since, self.p.t_ms)
        {
            if self.t.nudges < self.p.max_nudges {
                self.act(Intent::NudgeRecipient, "handoff_unaccepted");
                self.timers.push(self.now.saturating_add(self.p.t_ms));
            } else {
                self.act(Intent::ProposeReplacement, "max_nudges");
            }
        }
    }

    /// Получатель назначен: есть непринятая передача или тред попытки (молчит или завершён).
    /// Второе живое назначение запрещено (data-schema §3).
    fn assignee_present(&self) -> bool {
        self.t.handoff_unaccepted_since_ms.is_some()
            || self.t.finished_without_result_since_ms.is_some()
            || self.t.quiet_since_ms.is_some()
    }

    /// S5: назначить независимое ревью.
    fn missing_review(&mut self) {
        if self.t.phase == TaskPhase::Review
            && !self.t.independent_review
            && !self.assignee_present()
            && self.older_than(self.t.phase_since_ms, self.p.t_ms)
        {
            self.act(Intent::CreateAssignment, "acceptance_pending");
        }
    }

    /// S1 и S8 — одна ветка: продолжение на задачу не выдаётся дважды.
    fn unfinished_attempt(&mut self) {
        if self.t.phase == TaskPhase::Ready || self.t.handoff_unaccepted_since_ms.is_some() {
            return;
        }
        let ended = self.t.finished_without_result_since_ms;
        // S1: срок результата после завершения
        let finished = ended.is_some_and(|since| self.older_than(since, self.p.t_ms));
        // S8: у завершённого треда тишина объяснена завершением
        let silent = ended.is_none()
            && self
                .t
                .quiet_since_ms
                .is_some_and(|since| self.older_than(since, self.p.t_ms));
        if !finished && !silent {
            return;
        }
        match self.t.status_check {
            // P6B-06 (3): «turn.failed rate-limit → ожидание, а не перезапуск» — единственное исключение S1.
            StatusCheck::Explained {
                by: by @ Explanation::RateLimited,
            } => self.wait_for_fact(by),
            _ if finished => self.continue_attempt(),
            StatusCheck::Explained { by } => self.wait_for_fact(by),
            StatusCheck::NotWorking => self.continue_attempt(),
            StatusCheck::Requested { until_ms } if self.now <= until_ms => {
                self.await_answer(until_ms);
            }
            StatusCheck::Requested { .. } | StatusCheck::None => self.request_or_escalate(),
        }
    }

    fn wait_for_fact(&mut self, by: Explanation) {
        self.wait(by.reason(), self.now.saturating_add(self.p.t_ms));
    }

    fn continue_attempt(&mut self) {
        if self.t.continuations < self.p.max_continuations {
            self.act(Intent::Retry, "finished_without_result");
        } else {
            self.act(Intent::Escalate, "max_continuations");
        }
    }

    /// Запрос отправлен и срок не истёк (`now ≤ until`): ждём; проснуться строго после срока.
    fn await_answer(&mut self, until_ms: u64) {
        self.wait("unknown_attempt_state", until_ms.saturating_add(1));
    }

    /// Фактов нет и ожидающего запроса нет: пока запросы не исчерпаны — запрос статуса, затем вопрос
    /// владельцу (не запуск).
    fn request_or_escalate(&mut self) {
        if self.t.status_requests < self.p.max_status_requests {
            self.act(Intent::RequestStatus, "unknown_attempt_state");
            self.timers.push(self.now.saturating_add(self.p.t_ms));
        } else {
            self.act(Intent::Escalate, "unknown_attempt_state");
        }
    }
}
