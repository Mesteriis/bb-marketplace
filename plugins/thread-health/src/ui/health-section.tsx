import type { TransferState } from "../core/transfer-ports.ts";
import type { AttachmentWeight, Diagnosis } from "../core/types.ts";
import { formatMb } from "./format.ts";
import { SignTable } from "./sign-table.tsx";
import { ACTIONS, BUTTON, ERROR_TEXT, TABLE, TD, TH, WRAP } from "./styles.ts";
import { TransferStatus } from "./transfer-status.tsx";

export interface HealthSectionProps {
  diagnosis: Diagnosis;
  attachments: AttachmentWeight | null;
  transfer: TransferState | null;
  newThreadTitle: string | null;
  busy: boolean;
  actionError: string | null;
  onTransfer(): void;
  onArchive(): void;
  /** Opens the new thread of a transfer. */
  onOpenNewThread?: () => void;
}

const STATUS_LABELS: Record<Diagnosis["status"], string> = {
  healthy: "Здоров",
  attention: "Нужно внимание",
  overloaded: "Перегружен",
};

function AttachmentBreakdown({ attachments }: { attachments: AttachmentWeight }) {
  const rows = [
    ["Аудио", attachments.audio],
    ["Изображения", attachments.image],
    ["Прочее", attachments.other],
  ] as const;
  return (
    <table aria-label="Вложения" className={TABLE}>
      <thead>
        <tr>
          <th scope="col" className={TH}>Вид</th>
          <th scope="col" className={TH}>Количество</th>
          <th scope="col" className={TH}>Размер</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, bucket]) => (
          <tr key={name}>
            <td className={TD}>{name}</td>
            <td className={TD}>{bucket.count}</td>
            <td className={TD}>{formatMb(bucket.bytes)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The body of the thread's Info section; the host draws the frame around it. */
export function HealthSection(props: HealthSectionProps) {
  const { diagnosis, attachments, transfer, newThreadTitle, busy, actionError } = props;
  return (
    <div className="flex flex-col gap-3 text-foreground">
      <p className={`text-sm font-medium ${WRAP}`}>{STATUS_LABELS[diagnosis.status]}</p>
      <SignTable signs={diagnosis.signs} />
      {attachments === null ? (
        <p className={`text-xs text-muted-foreground ${WRAP}`}>Вес вложений считается только для тредов Codex.</p>
      ) : (
        <AttachmentBreakdown attachments={attachments} />
      )}
      {transfer === null ? (
        <div className={ACTIONS}>
          <button type="button" className={BUTTON} disabled={busy} onClick={props.onTransfer}>
            Перенести в новый тред
          </button>
        </div>
      ) : (
        <TransferStatus
          transfer={transfer}
          newThreadTitle={newThreadTitle}
          busy={busy}
          onTransfer={props.onTransfer}
          onArchive={props.onArchive}
          onOpenNewThread={props.onOpenNewThread}
        />
      )}
      {actionError === null ? null : <p className={ERROR_TEXT}>{actionError}</p>}
    </div>
  );
}
