import { useId, useState } from "react";
import type { TransferState } from "../core/transfer-ports.ts";
import type { Diagnosis } from "../core/types.ts";
import { bannerTitle } from "./format.ts";
import { SignTable } from "./sign-table.tsx";
import { ACTIONS, BUTTON, BUTTON_PRIMARY, BUTTON_QUIET, ERROR_TEXT, WRAP } from "./styles.ts";
import { TransferStatus } from "./transfer-status.tsx";

export interface HealthBannerProps {
  diagnosis: Diagnosis;
  transfer: TransferState | null;
  hidden: boolean;
  newThreadTitle: string | null;
  /** A write is in flight: the buttons wait for it. */
  busy: boolean;
  /** The message of the last failed write, shown as text. */
  actionError: string | null;
  onTransfer(): void;
  onDismiss(): void;
  onArchive(): void;
  onOpenInfo(): void;
  /** Opens the new thread of a transfer. */
  onOpenNewThread?: () => void;
}

/** The banner above the composer: an overloaded thread, or the transfer that follows. */
export function HealthBanner(props: HealthBannerProps) {
  const { diagnosis, transfer, hidden, newThreadTitle, busy, actionError } = props;
  const [expanded, setExpanded] = useState(false);
  const tableId = useId();
  if (transfer === null && !(diagnosis.showBanner && !hidden)) return null;

  const failed = transfer?.step === "failed";
  return (
    <section
      role={failed ? "alert" : "status"}
      aria-label="Здоровье треда"
      className="flex flex-col gap-2 p-3 text-foreground"
    >
      {transfer === null ? (
        <>
          <div className="flex flex-col gap-1">
            <p className={`text-sm font-medium ${WRAP}`}>{bannerTitle(diagnosis.signs)}</p>
            <p className={`text-sm text-muted-foreground ${WRAP}`}>Стоит продолжить в новом треде с передачей.</p>
          </div>
          {expanded ? <SignTable id={tableId} signs={diagnosis.signs} /> : null}
          <div className={ACTIONS}>
            <button type="button" className={BUTTON_PRIMARY} disabled={busy} onClick={props.onTransfer}>
              Перенести в новый тред
            </button>
            <button
              type="button"
              className={BUTTON}
              aria-expanded={expanded}
              aria-controls={tableId}
              onClick={() => {
                setExpanded(!expanded);
                if (!expanded) props.onOpenInfo();
              }}
            >
              {expanded ? "Свернуть" : "Подробнее"}
            </button>
            <button type="button" className={BUTTON_QUIET} disabled={busy} onClick={props.onDismiss}>
              Скрыть
            </button>
          </div>
        </>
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
    </section>
  );
}
