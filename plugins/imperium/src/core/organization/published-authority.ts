// Проверенное чтение ревизии профиля для слоёв права (P6A-12, ревью T1331): действия берутся только из тела опубликованной
// ревизии, сошедшегося с хэшем строки и своим профилем. Всё прочее — `undefined`, то есть прав нет. Отказ самого читателя
// не перехватывается: он прерывает единицу команды.
import type { SqlReader } from "../storage/sql-port.ts";
import { restoreRevision } from "./revision.ts";

export interface PublishedAuthority {
  readonly profileId: string;
  /** `agent_profile.kind`: от него класс инварианта субъекта. */
  readonly kind: string;
  readonly actions: readonly string[];
}

interface Row {
  readonly profile_id: string;
  readonly kind: string;
  readonly state: string;
  readonly content_hash: string;
  readonly body_json: string;
}

function bodyOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function readAuthority(reader: SqlReader, revisionId: string): PublishedAuthority | undefined {
  const row = reader.get<Row>(
    `SELECT r.profile_id, p.kind, r.state, r.content_hash, r.body_json FROM agent_profile_revision r
       JOIN agent_profile p ON p.id = r.profile_id WHERE r.id = ?`,
    [revisionId],
  );
  // Восстановление принимает и архивную: архив — изъятие прав владельцем (D924), поэтому состояние проверяется отдельно.
  if (row?.state !== "published") return undefined;
  const restored = restoreRevision(bodyOf(row.body_json), { state: row.state, content_hash: row.content_hash });
  if (!restored.ok || restored.value.profile_id !== row.profile_id) return undefined;
  return { profileId: row.profile_id, kind: row.kind, actions: restored.value.authority.permissions.map(({ action }) => action) };
}
