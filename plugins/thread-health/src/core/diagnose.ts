import { formatMb } from "./format.ts";
import type { Thresholds } from "./thresholds.ts";
import type { Diagnosis, Severity, Sign, ThreadSnapshot, TurnStat } from "./types.ts";

function heavyHistory(snapshot: ThreadSnapshot, t: Thresholds): Sign {
  const base = { id: "heavy-history", warnAt: t.heavyWarnBytes, criticalAt: t.heavyCriticalBytes } as const;
  if (!snapshot.attachments) {
    return { ...base, severity: "unknown", value: null, text: "Нет данных о вложениях" };
  }
  const bytes = snapshot.attachments.totalBytes;
  const severity: Severity = bytes >= t.heavyCriticalBytes ? "critical" : bytes >= t.heavyWarnBytes ? "warn" : "ok";
  const text =
    severity === "ok" ? `Вложения в истории: ${formatMb(bytes)}` : `Каждый запрос несёт ${formatMb(bytes)} вложений`;
  return { ...base, severity, value: bytes, text };
}

function streamDrops(turns: TurnStat[], t: Thresholds): Sign {
  const base = { id: "stream-drops", warnAt: t.dropsWarn, criticalAt: t.failedTurnsCritical } as const;
  const total = turns.reduce((sum, turn) => sum + turn.streamDrops, 0);
  const tail = turns.slice(-t.failedTurnsCritical);
  const critical =
    tail.length >= t.failedTurnsCritical && tail.every((turn) => turn.status === "failed" && turn.streamDrops >= 1);
  const severity: Severity = critical ? "critical" : total >= t.dropsWarn ? "warn" : "ok";
  const text =
    severity === "ok"
      ? `Обрывов потока за последние ходы: ${total}`
      : `${total} обрывов потока за последние ходы`;
  return { ...base, severity, value: total, text };
}

function contextLimit(snapshot: ThreadSnapshot, t: Thresholds): Sign {
  const base = { id: "context-limit", warnAt: t.contextWarnPct, criticalAt: t.contextCriticalPct } as const;
  const ctx = snapshot.context;
  if (!ctx || ctx.windowTokens <= 0) {
    return { ...base, severity: "unknown", value: null, text: "Нет данных о контексте" };
  }
  const pct = Math.floor((ctx.usedTokens * 100) / ctx.windowTokens);
  const recentlyCompacted = ctx.turnsSinceCompaction !== null && ctx.turnsSinceCompaction < t.compactionRecentTurns;
  const severity: Severity =
    pct >= t.contextCriticalPct && recentlyCompacted ? "critical" : pct >= t.contextWarnPct ? "warn" : "ok";
  const text =
    severity === "critical"
      ? `Контекст заполнен на ${pct}%, сжатие уже не помогает`
      : `Контекст заполнен на ${pct}%`;
  return { ...base, severity, value: pct, text };
}

function slowStart(turns: TurnStat[], t: Thresholds): Sign {
  const base = { id: "slow-start", warnAt: t.slowStartMs, criticalAt: null } as const;
  const last = turns.at(-1)?.firstItemDelayMs ?? null;
  const tail = turns.slice(-t.slowStartTurns);
  const slow =
    tail.length >= t.slowStartTurns &&
    tail.every((turn) => turn.firstItemDelayMs !== null && turn.firstItemDelayMs >= t.slowStartMs);
  const seconds = last === null ? null : Math.round(last / 1000);
  const text = slow
    ? `Ответ начинается с задержкой ${seconds} с несколько ходов подряд`
    : seconds === null
      ? "Нет данных о задержке старта"
      : `Задержка старта ответа: ${seconds} с`;
  return { ...base, severity: slow ? "warn" : "ok", value: last, text };
}

export function diagnose(snapshot: ThreadSnapshot, thresholds: Thresholds): Diagnosis {
  const signs: Sign[] = [
    heavyHistory(snapshot, thresholds),
    streamDrops(snapshot.turns, thresholds),
    contextLimit(snapshot, thresholds),
    slowStart(snapshot.turns, thresholds),
  ];
  const warns = signs.filter((s) => s.severity === "warn").length;
  const showBanner = signs.some((s) => s.severity === "critical") || warns >= 2;
  const status = showBanner ? "overloaded" : warns === 1 ? "attention" : "healthy";
  return { status, signs, showBanner };
}
