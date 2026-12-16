import type { TransferState } from "../core/transfer-ports.ts";
import { newThreadName, stepLabel } from "./format.ts";
import { ACTIONS, BUTTON, ERROR_TEXT, WRAP } from "./styles.ts";

export interface TransferStatusProps {
  transfer: TransferState;
  newThreadTitle: string | null;
  busy: boolean;
  onTransfer(): void;
  onArchive(): void;
}

/** Where a transfer stands, with the one action its state allows. */
export function TransferStatus({ transfer, newThreadTitle, busy, onTransfer, onArchive }: TransferStatusProps) {
  const target = newThreadName(newThreadTitle);
  switch (transfer.step) {
    case "asking-old":
    case "spawning":
    case "waiting-copy":
      return <p className={`text-sm ${WRAP}`}>{stepLabel(transfer.step)}</p>;
    case "archived":
      return <p className={`text-sm ${WRAP}`}>{`Работа перенесена в ${target}. Этот тред заархивирован.`}</p>;
    case "moved":
      return (
        <div className="flex flex-col gap-2">
          <p className={`text-sm ${WRAP}`}>{`Работа перенесена в ${target}. Старый тред не заархивирован:`}</p>
          <ul className={`list-disc pl-5 text-sm ${WRAP}`}>
            {transfer.blockedBy.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          <div className={ACTIONS}>
            <button type="button" className={BUTTON} disabled={busy} onClick={onArchive}>
              В архив
            </button>
          </div>
        </div>
      );
    case "failed":
      return (
        <div className="flex flex-col gap-2">
          <p className={`text-sm font-medium ${WRAP}`}>{stepLabel("failed")}</p>
          {transfer.error === null ? null : <p className={ERROR_TEXT}>{transfer.error}</p>}
          <div className={ACTIONS}>
            <button type="button" className={BUTTON} disabled={busy} onClick={onTransfer}>
              Повторить перенос
            </button>
          </div>
        </div>
      );
  }
}
