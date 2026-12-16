import type { TransferState } from "../core/transfer-ports.ts";
import { newThreadName, stepLabel } from "./format.ts";
import { ACTIONS, BUTTON, ERROR_TEXT, LINK_BUTTON, WRAP } from "./styles.ts";

export interface TransferStatusProps {
  transfer: TransferState;
  newThreadTitle: string | null;
  busy: boolean;
  onTransfer(): void;
  onArchive(): void;
  /** Opens the new thread; without it the title is plain text. */
  onOpenNewThread?: () => void;
}

const NEW_THREAD_FAILED = "Новый тред завершился сбоем";

/** «Title» as a link when the host can open the thread, else the plain name. */
function NewThreadLink({ title, open }: { title: string | null; open: (() => void) | undefined }) {
  if (open === undefined) return <>{newThreadName(title)}</>;
  if (title === null) {
    return (
      <button type="button" className={LINK_BUTTON} onClick={open}>
        новый тред
      </button>
    );
  }
  return (
    <>
      «
      <button type="button" className={LINK_BUTTON} onClick={open}>
        {title}
      </button>
      »
    </>
  );
}

/** Where a transfer stands, with the one action its state allows. */
export function TransferStatus({ transfer, newThreadTitle, busy, onTransfer, onArchive, onOpenNewThread }: TransferStatusProps) {
  const open = transfer.newThreadId === null ? undefined : onOpenNewThread;
  const target = <NewThreadLink title={newThreadTitle} open={open} />;
  switch (transfer.step) {
    case "asking-old":
    case "spawning":
    case "waiting-copy":
      return <p className={`text-sm ${WRAP}`}>{stepLabel(transfer.step)}</p>;
    case "archived":
      return <p className={`text-sm ${WRAP}`}>Работа перенесена в {target}. Этот тред заархивирован.</p>;
    case "moved":
      return (
        <div className="flex flex-col gap-2">
          <p className={`text-sm ${WRAP}`}>
            {transfer.blockedBy.includes(NEW_THREAD_FAILED) ? (
              "Новый тред создан, но завершился сбоем. Старый тред не заархивирован:"
            ) : (
              <>Работа перенесена в {target}. Старый тред не заархивирован:</>
            )}
          </p>
          <ul className={`list-disc pl-5 text-sm ${WRAP}`}>
            {transfer.blockedBy.map((reason, index) => (
              // Reasons may repeat, so the position is the key.
              <li key={index}>{reason}</li>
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
