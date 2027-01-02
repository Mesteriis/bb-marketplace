// К10 (T1575): `view.pipelines` и `view.pipeline` в формах contract.md. Только чтение таблиц конвейера.
import { withCurrentDefaultProtection, type ChangeBudget } from "../../domain/card-scope.ts";
import type { ModelCatalog } from "../../ports/roster.ts";
import type { QualityStep } from "../../domain/pipeline-checks.ts";
import { listRoles } from "../../storage/profiles.ts";
import type { SqlReader } from "../../storage/sql-port.ts";

export interface PipelineRow {
  readonly pipelineId: string;
  readonly name: string;
  readonly state: "active" | "archived";
  readonly version: number;
  readonly stageCount: number;
  /** Заявки, что идут: `running`, `paused`, `waiting_owner`. */
  readonly activeRuns: number;
  readonly builtinNewer: boolean;
}

/** Почему встроенного конвейера ещё нет. */
export interface BuiltinMissing {
  readonly reason: string;
  /** Права, которых не хватает. У нечитаемого каталога пусто. */
  readonly missing: readonly string[];
}

interface ModelView {
  readonly providerId: string;
  readonly modelId: string;
}
interface SeatView {
  readonly roleId: string;
  readonly roleTitle: string;
  readonly model: ModelView;
  readonly needsModel: boolean;
}
export interface StageView {
  readonly key: string;
  readonly title: string;
  readonly kind: string;
  readonly decision?: "new-project" | "existing-project";
  readonly live?: SeatView & { readonly returns: number; readonly cardMinutes: number };
  readonly source?: string;
  readonly roles: readonly SeatView[];
  readonly permissionMode: string;
  readonly parallel: number;
  readonly produces: string | null;
  readonly verify: readonly ({ readonly kind: "commands" } | ({ readonly kind: "agent" } & SeatView) | QualityStep)[];
  readonly waitOwner: boolean;
  readonly returns: number;
  readonly cardMinutes: number;
  readonly changeBudget?: ChangeBudget;
}
export interface PipelineView {
  readonly pipelineId: string;
  readonly name: string;
  readonly state: "active" | "archived";
  readonly version: number;
  readonly versions: readonly number[];
  readonly stages: readonly StageView[];
  readonly limits: { readonly cards: number; readonly runHours: number };
}

interface StoredSeat {
  readonly role: string;
  readonly model: { readonly provider_id: string; readonly model_id: string };
}
type StoredStage = Partial<Omit<StageView, "roles" | "verify" | "live">> & Pick<StageView, "key" | "title" | "kind"> & {
  readonly live?: StoredSeat & { readonly returns: number; readonly cardMinutes: number };
  readonly roles?: readonly StoredSeat[];
  readonly verify?: readonly ({ readonly kind: "commands" } | ({ readonly kind: "agent" } & StoredSeat) | QualityStep)[];
};
interface Stored {
  readonly stages: readonly StoredStage[];
  readonly limits: PipelineView["limits"];
}

const bodyOf = (reader: SqlReader, id: string, version: number): Stored | undefined => {
  const row = reader.get<{ body_json: string }>("SELECT body_json FROM pipeline_version WHERE pipeline_id = ? AND version = ?", [id, version]);
  return row === undefined ? undefined : (JSON.parse(row.body_json) as Stored);
};

export function readPipelineRows(reader: SqlReader, builtinNewer: (id: string, version: number) => boolean): PipelineRow[] {
  const rows = reader.all<{ id: string; name: string; state: PipelineRow["state"]; head_version: number; active: number }>(
    "SELECT p.id, p.name, p.state, p.head_version, (SELECT COUNT(*) FROM pipeline_run r WHERE r.pipeline_id = p.id AND r.state IN ('running','paused','waiting_owner')) AS active FROM pipeline p ORDER BY p.name, p.id",
  );
  return rows.map(({ id, name, state, head_version, active }) =>
    ({
      pipelineId: id, name, state, version: head_version, stageCount: bodyOf(reader, id, head_version)!.stages.length,
      activeRuns: active, builtinNewer: state === "active" && builtinNewer(id, head_version),
    }));
}

/** Рабочие поля стадии владельца отдаются пустыми, чтобы форма у стадий была одна. */
const EMPTY = { permissionMode: "full", parallel: 1, waitOwner: false, returns: 0, cardMinutes: 0 } as const;

function stageView(stage: StoredStage, titles: ReadonlyMap<string, string>, catalog: ModelCatalog | null): StageView {
  const seat = ({ role, model: { provider_id: providerId, model_id: modelId } }: StoredSeat): SeatView => ({
    roleId: role, roleTitle: titles.get(role) ?? role, model: { providerId, modelId },
    needsModel: catalog !== null && !catalog.unreadable.includes(providerId) && !catalog.models.some((one) => providerId === one.providerId && modelId === one.modelId),
  });
  const { roles = [], verify = [], produces, changeBudget, live, ...rest } = stage;
  return {
    ...EMPTY, ...rest, ...(changeBudget ? { changeBudget: withCurrentDefaultProtection(changeBudget) } : {}), produces: produces ?? null, roles: roles.map(seat),
    verify: verify.map((step) => step.kind === "agent" ? { kind: "agent" as const, ...seat(step) } : step),
    ...(live ? { live: { ...seat(live), returns: live.returns, cardMinutes: live.cardMinutes } } : {}),
  };
}

/** `null` — нет такого конвейера либо версии. */
export function readPipelineView(reader: SqlReader, id: string, version: number | undefined, catalog: ModelCatalog | null, builtin?: Stored): PipelineView | null {
  const head = reader.get<{ name: string; state: PipelineView["state"]; head_version: number }>("SELECT name, state, head_version FROM pipeline WHERE id = ?", [id]);
  if (head === undefined) return null;
  const shown = version ?? head.head_version;
  const body = builtin ?? bodyOf(reader, id, shown);
  if (body === undefined) return null;
  const titles = new Map(listRoles(reader).map((role) => [role.id, role.name]));
  const versions = reader.all<{ version: number }>("SELECT version FROM pipeline_version WHERE pipeline_id = ? ORDER BY version", [id]).map((row) => row.version);
  return { pipelineId: id, name: head.name, state: head.state, version: shown, versions, stages: body.stages.map((stage) => stageView(stage, titles, catalog)), limits: body.limits };
}
