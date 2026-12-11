import { Fragment, type ReactNode } from "react";
import { RowDetail } from "./detail-column.tsx";
import "./data-table.css";

export interface TableColumn {
  key: string;
  label: string;
  align?: "start" | "end";
}

export interface TableRow {
  id: string;
  cells: Record<string, ReactNode>;
  /** Settled rows read quieter. */
  muted?: boolean;
  /** A form or explanation opened under the row, across all columns. */
  detail?: ReactNode;
  /** Whose detail it is, where it stands apart from its row (the wide screen's column): «25.11.2026 · Nómina». */
  detailTitle?: string;
}

/** «31.10.2026»: a day is read whole, so its cell never breaks it across lines. */
const isDay = (cell: ReactNode) => typeof cell === "string" && /^\d{2}\.\d{2}\.\d{4}$/.test(cell);

export interface TableGroup {
  id: string;
  label?: ReactNode;
  rows: readonly TableRow[];
}

/**
 * A table grouped by a heading row (a day, «На проверке»). On a narrow pane each row turns into a block with
 * the column names as captions, so nothing scrolls sideways.
 */
export function DataTable({ label, columns, groups }: { label: string; columns: readonly TableColumn[]; groups: readonly TableGroup[] }) {
  return <table className="ledger-data-table" aria-label={label}>
    <thead><tr>{columns.map(column => <th key={column.key} scope="col" data-align={column.align}>{column.label}</th>)}</tr></thead>
    {groups.map(group => <tbody key={group.id}>
      {group.label && <tr className="ledger-table-group"><th scope="rowgroup" colSpan={columns.length}>{group.label}</th></tr>}
      {group.rows.map(row => <Fragment key={row.id}>
        <tr data-muted={row.muted || undefined} data-open={row.detail ? "" : undefined}>
          {columns.map(column => <td key={column.key} data-label={column.label} data-align={column.align}
            data-nowrap={isDay(row.cells[column.key]) || undefined}>{row.cells[column.key]}</td>)}
        </tr>
        {/* Inside a `DetailColumn` on a wide screen the content stands in its column; otherwise under the row. */}
        {row.detail && <RowDetail id={`${label}:${group.id}:${row.id}`} title={row.detailTitle} inline={content => <tr className="ledger-table-detail"><td colSpan={columns.length}>{content}</td></tr>}>{row.detail}</RowDetail>}
      </Fragment>)}
    </tbody>)}
  </table>;
}
