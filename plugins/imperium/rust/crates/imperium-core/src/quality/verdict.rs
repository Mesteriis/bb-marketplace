use super::{
    Cause, GateReasonCode as Code, Input, Mode, Status, decision_id, error_fingerprint, input_id,
};
use std::collections::{BTreeMap, BTreeSet};

pub type ProfileKey = (String, Option<String>);
pub type SymbolKey = (String, String, String);
pub struct Expected {
    pub base_commit: String,
    pub snapshot_sha256: String,
    pub policy_sha256: String,
}
pub struct BaseMeasure {
    pub base_commit: String,
    pub rules_version: String,
    pub symbols: BTreeMap<SymbolKey, u64>,
}
pub struct GateFacts {
    pub input: Input,
    pub expected: Expected,
    pub mode: Mode,
    pub policy: BTreeMap<ProfileKey, bool>,
    pub profiles: BTreeMap<ProfileKey, Observation>,
    pub base: Option<BaseMeasure>,
}
pub enum Observation {
    Ran(Vec<Finding>),
    NotApplicable,
    Missing(Cause),
    Error(Cause),
}
pub struct Finding {
    pub id: String,
    pub evidence: Evidence,
}
pub enum Evidence {
    Metric {
        key: SymbolKey,
        observed: u64,
        threshold: u64,
    },
    Violation(String),
    Debt,
    Info,
}

#[derive(Debug, PartialEq, Eq)]
pub struct GateVerdict {
    pub status: Status,
    pub blocking: bool,
    pub deferred: bool,
    pub charge: u8,
    pub gaps: Vec<String>,
    pub reasons: Vec<Code>,
    pub finding_ids: Vec<String>,
    pub error_fingerprint: Option<String>,
    pub observed_violations: usize,
    pub decision_id: String,
}

impl GateFacts {
    fn stale(&self) -> Vec<Code> {
        let mut reasons = vec![];
        if self.expected.snapshot_sha256 != self.input.snapshot_sha256 {
            reasons.push(Code::StaleSnapshot);
        }
        if self.expected.policy_sha256 != self.input.policy_sha256 {
            reasons.push(Code::StalePolicy);
        }
        if self.expected.base_commit != self.input.base_commit
            || self.base.as_ref().is_some_and(|b| {
                b.base_commit != self.input.base_commit
                    || b.rules_version != self.input.rules_version
            })
        {
            reasons.push(Code::StaleBase);
        }
        reasons
    }
    fn violation(&self, e: &Evidence) -> Option<Code> {
        match e {
            Evidence::Metric {
                key,
                observed,
                threshold,
            } if observed > threshold => {
                if self.mode != Mode::NoRegression {
                    return Some(Code::ViolationRequired);
                }
                Some(match self.base.as_ref()?.symbols.get(key) {
                    None => Code::RegressionNewSymbol,
                    Some(v) if observed > v => Code::RegressionKnownSymbol,
                    Some(_) => Code::DebtCarried,
                })
            }
            Evidence::Violation(rule) => Some(violation_reason(rule)),
            Evidence::Debt if self.mode == Mode::Strict => Some(Code::ViolationRequired),
            Evidence::Debt => Some(Code::DebtCarried),
            _ => None,
        }
    }
}

#[derive(Default)]
struct Summary {
    errors: BTreeSet<String>,
    missing: BTreeSet<String>,
    waiting: BTreeSet<String>,
    gaps: BTreeSet<String>,
    ids: BTreeSet<String>,
    violations: BTreeSet<Code>,
    policy_changes: BTreeSet<Code>,
    debt: bool,
}
fn gap(key: &ProfileKey, cause: &str) -> String {
    format!("{}:{}:{cause}", key.0, key.1.as_deref().unwrap_or_default())
}
impl Summary {
    fn record(
        &mut self,
        f: &GateFacts,
        item: &Finding,
        key: &ProfileKey,
        required: bool,
        missing_base: bool,
    ) {
        let Some(code) = f.violation(&item.evidence) else {
            return;
        };
        // D104 В9/В13. Изменения подтверждает контроллер по диффу базы.
        // Они независимы от запуска команд и замера сложности.
        if code.is_policy_change() {
            self.policy_changes.insert(code);
            self.ids.insert(item.id.clone());
            return;
        }
        if missing_base {
            return;
        }
        if code == Code::DebtCarried {
            self.debt |= required;
        } else if !required {
            self.gaps.insert(gap(key, "violation"));
        } else {
            self.ids.insert(item.id.clone());
            self.violations.insert(code);
        }
    }

    fn collect(&mut self, f: &GateFacts, key: &ProfileKey, required: bool) {
        let obs = f
            .profiles
            .get(key)
            .unwrap_or(&Observation::Missing(Cause::MissingData));
        match obs {
            Observation::Ran(items) => {
                let missing_base =
                    key.0 == "static" && f.mode == Mode::NoRegression && f.base.is_none();
                if missing_base {
                    let target = if required {
                        &mut self.missing
                    } else {
                        &mut self.gaps
                    };
                    target.insert(gap(key, "missing_data"));
                }
                for item in items {
                    self.record(f, item, key, required, missing_base);
                }
            }
            Observation::NotApplicable => {
                // ADR-0014 §3.1. Язык задаёт анализатор, а не наблюдение участника.
                let language = if key.0 == "i18n" { "json" } else { "ts/js" };
                self.gaps
                    .insert(format!("profile_not_applicable:{language}"));
            }
            _ => {
                let (cause, target) = match obs {
                    Observation::Error(c) => (*c, &mut self.errors),
                    Observation::Missing(Cause::NoCapacityBeforeClaim)
                        if f.mode != Mode::Observe =>
                    {
                        (Cause::NoCapacityBeforeClaim, &mut self.waiting)
                    }
                    Observation::Missing(c) => (*c, &mut self.missing),
                    _ => (Cause::MissingData, &mut self.missing),
                };
                let detail = gap(key, cause.as_str());
                if required {
                    target.insert(detail);
                } else {
                    self.gaps.insert(detail);
                }
            }
        }
    }
    fn status(&self, stale: bool, empty: bool) -> Status {
        if !self.errors.is_empty() {
            Status::ToolError
        } else if stale {
            Status::Stale
        } else if empty || !self.missing.is_empty() {
            Status::Insufficient
        } else if !self.ids.is_empty() {
            Status::Red
        } else if !self.waiting.is_empty() {
            Status::Insufficient
        } else {
            Status::Passed
        }
    }
}

// D334: когнитивная сложность 11 на Rust 1.98.0 — известный долг.
#[allow(clippy::cognitive_complexity)]
pub fn decide(f: &GateFacts) -> GateVerdict {
    let mut s = Summary::default();
    for (key, required) in &f.policy {
        s.collect(f, key, *required);
    }
    let stale = f.stale();
    let status = s.status(!stale.is_empty(), f.profiles.is_empty());
    let policy_block = !s.policy_changes.is_empty();
    let blocking = policy_block
        || status == Status::Stale
        || (status != Status::Passed && f.mode != Mode::Observe);
    let deferred = status == Status::Insufficient && s.missing.is_empty() && !s.waiting.is_empty();
    let charge = u8::from(
        blocking
            && !policy_block
            && !deferred
            && stale.is_empty()
            && matches!(status, Status::Insufficient | Status::ToolError),
    );
    if !deferred {
        s.gaps.append(&mut s.waiting);
    }
    if status != Status::Insufficient {
        s.gaps.append(&mut s.missing);
    }
    let mut reasons = match status {
        Status::ToolError => vec![Code::ProfileToolError],
        Status::Stale => stale,
        Status::Insufficient => vec![Code::ProfileInsufficient],
        Status::Red => s.violations.into_iter().collect(),
        Status::Passed => vec![Code::GatePassed],
    };
    reasons.extend(s.policy_changes);
    if status == Status::Red && !blocking {
        reasons.push(Code::GatePassedObserve);
    }
    if s.debt && matches!(status, Status::Passed | Status::Red) {
        reasons.push(Code::DebtCarried);
    }
    if f.input.policy_sha256 == hex_digest_empty_policy() {
        reasons.push(Code::PolicyMissingDefaultObserve);
    }
    reasons.sort_unstable_by_key(|r| r.as_str());
    reasons.dedup();
    let observed_violations = s.ids.len();
    let finding_ids = if status == Status::Red {
        s.ids.into_iter().collect()
    } else {
        vec![]
    };
    GateVerdict {
        status,
        blocking,
        deferred,
        charge,
        gaps: s.gaps.into_iter().collect(),
        reasons,
        observed_violations,
        error_fingerprint: (status == Status::Red).then(|| error_fingerprint(&finding_ids)),
        decision_id: decision_id(&input_id(&f.input), status, blocking, f.mode, &finding_ids),
        finding_ids,
    }
}
pub fn hex_digest_empty_policy() -> String {
    super::hex_digest(b"A:\nB:")
}

// Имя правила не может назначить код успеха, долга или отказа инструмента.
fn violation_reason(rule: &str) -> Code {
    use Code::*;
    match Code::parse(rule) {
        Some(
            code @ (BudgetExceeded
            | ScopeForbidden
            | ScopeReadOnly
            | ScopeRegisterLimit
            | ProtectedSymbolHit
            | BehaviorTestRemoved
            | BehaviorAssertionWeakened
            | BehaviorTestDisabled
            | BehaviorBaselineChanged
            | BehaviorLintDisabled
            | PolicyChangedInCandidate
            | PolicyChangedInCandidateControl
            | I18nMissingKey
            | I18nFallbackUsed
            | I18nSyntax
            | I18nPlaceholderName
            | I18nPlaceholderType
            | I18nPluralCategory
            | I18nExtraKey
            | I18nCatalogFormat
            | I18nSourceLocaleMismatch
            | CheckFailed
            | PerfP95Exceeded
            | PerfRegression
            | PerfErrorRate
            | ArchitectureForbiddenEdge),
        ) => code,
        _ => ViolationRequired,
    }
}

impl Code {
    pub fn is_policy_change(self) -> bool {
        matches!(
            self,
            Self::PolicyChangedInCandidate | Self::PolicyChangedInCandidateControl
        )
    }
}
