import type { LiveRow } from "../../domain/live.ts";
import type { ControlPlan } from "../../ports/pipeline-runs.ts";
import { readLiveRepair } from "../../storage/live-store.ts";
import { coveredRequirementPlan } from "../../storage/pipeline-requirement-plan.ts";
import { wholeCheckOf } from "../../storage/pipeline-whole-check.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { CardFacts } from "./advance.ts";
import { noted } from "./control.ts";
import type { PipelineRun } from "./types.ts";

const REPAIR_CHARS = 4_000;

function clipped(text: string, limit: number): string {
  const signs = [...text];
  return signs.length <= limit ? text : signs.slice(0, limit - 1).join("") + "…";
}

export function liveRepairNote(rows: readonly LiveRow[]): string {
  const failures = rows.filter(row => row.state === "fail");
  if (failures.length === 0) return "";
  const idChars = failures.reduce((sum, { id }) => sum + id.length, 0);
  const full = { observation: "\nНаблюдение: ", gap: "\n\n" };
  const short = { observation: " / ", gap: "\n" };
  const overhead = ({ observation, gap }: typeof full) => idChars + (2 + observation.length + gap.length) * failures.length - gap.length;
  const format = REPAIR_CHARS - overhead(full) >= 2 * failures.length ? full : short;
  // Если сами номера заполняют предел, оставляем у каждого хотя бы обозначение обрезки обоих полей.
  const room = Math.max(2, Math.floor((REPAIR_CHARS - overhead(format)) / failures.length));
  const half = Math.floor(room / 2);
  return failures.map(({ id, did = "", saw = "" }) => {
    const didRoom = Math.max(half, room - [...saw].length);
    const sawRoom = room - Math.min([...did].length, didRoom);
    return `${id}: ${clipped(did, didRoom)}${format.observation}${clipped(saw, sawRoom)}`;
  }).join(format.gap);
}

const REPAIR_COMMANDS = 10;

/** Без команд карточку нечем проверить. Берём их у карточек проваленных требований, иначе у проекта, иначе у всех работ. */
export function liveRepairCommands(reader: SqlReader, runId: string, cards: readonly CardFacts[], rows: readonly LiveRow[]): string[] {
  const failed = new Set(rows.filter(row => row.state === "fail").map(({ id }) => id));
  const keys = new Set((coveredRequirementPlan(reader, runId)?.positions ?? [])
    .filter(({ covers }) => covers.some(id => failed.has(id))).map(({ key }) => key));
  const works = cards.filter(card => card.kind === "work" && card.phase !== "cancelled" && card.phase !== "archived");
  const own = works.filter(card => card.plan_key !== null && keys.has(card.plan_key)).flatMap(card => card.commands ?? []);
  const project = wholeCheckOf(reader, runId)?.projectCheck?.command;
  const found = own.length ? own : project ? [project] : works.flatMap(card => card.commands ?? []);
  return [...new Set(found)].slice(0, REPAIR_COMMANDS);
}

export function repeatLiveRepair(reader: SqlReader, run: PipelineRun, cards: readonly CardFacts[], stage: string, note: string | null): ControlPlan {
  const repair = run.limits && readLiveRepair(reader, run.campaign_id, run.limits.cards, cards);
  if (!repair || repair.stage !== stage) return { ok: false, code: "run_state_conflict" };
  const reportNote = liveRepairNote(repair.rows);
  return { ok: true, actions: [{ kind: "extra", stage_key: stage, plan_key: repair.planKey, round: 1,
    what: note === null ? reportNote : noted(reportNote, note),
    commands: liveRepairCommands(reader, run.campaign_id, cards, repair.rows) }] };
}
