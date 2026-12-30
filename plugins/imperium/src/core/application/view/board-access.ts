// P4-04b: какие проекты и строки читает субъект — общее у чтения доски и списков P4-05b.
import type { SqlReader } from "../../storage/sql-port.ts";
import type { CommandScope } from "../envelope.ts";
import { proveScope, type ParentLink } from "../ops/scope.ts";

/**
 * Проверки того же проверяющего, что у `execute`, для действия `task.view`; подаёт вызывающий. `allowsRelated` — проверка
 * родителя, как у `view.filter`; не подана — родитель проверяется первой функцией, это строже.
 */
export interface BoardAccess {
  readonly allowsTarget: (scope: CommandScope) => boolean;
  readonly allowsRelated?: (scope: CommandScope) => boolean;
}

export interface ReadableProject {
  readonly id: string;
  readonly name: string;
  /** Видна ли субъекту строка этого проекта: правило списка `view.filter` с областью `{project}`. */
  readonly visible: (row: ParentLink & { readonly id: string }) => boolean;
}

/** Значения JSON-массива параметром: перечень любой длины одним запросом. */
export const listedIds = "(SELECT value FROM json_each(?))";

/** Проекты, чьё чтение субъекту разрешено, в порядке создания. Отказавший проект не назван ничем. */
export function readableProjects(reader: SqlReader, access: BoardAccess): ReadableProject[] {
  const rows = reader.all<{ id: string; name: string }>("SELECT id, name FROM project ORDER BY created_at, rowid");
  return rows.filter(({ id }) => access.allowsTarget({ project: id })).map(({ id, name }) => ({
    id, name, visible: proveScope({ ...access, tx: reader, envelope: { name: "view.filter", scope: { project: id } } }, { kind: "list" }),
  }));
}
