import { createElement as h, useEffect, useId, useRef, useState } from "react";

export function RestoreDialog({ target, busy, onCancel, onRestore }: {
  target: string;
  busy: boolean;
  onCancel(): void;
  onRestore(): void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  return h("dialog", {
    ref: dialog,
    "aria-labelledby": titleId,
    onCancel: (event: React.SyntheticEvent) => {
      event.preventDefault();
      if (!busy) onCancel();
    },
  },
  h("h2", { id: titleId }, "Подтвердите восстановление"),
  h("p", null, "Целевой профиль: ", h("strong", null, target)),
  h("label", { className: "ledger-backup-confirm" },
    h("input", {
      type: "checkbox",
      checked: confirmed,
      disabled: busy,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => setConfirmed(event.currentTarget.checked),
    }),
    "Подтверждаю восстановление в отдельный пустой профиль",
  ),
  h("div", { className: "ledger-backup-actions" },
    h("button", { type: "button", disabled: busy, onClick: onCancel }, "Отменить"),
    h("button", {
      type: "button", className: "ledger-backup-primary", disabled: !confirmed || busy,
      onClick: () => { if (confirmed && !busy) onRestore(); },
    }, "Восстановить в отдельный профиль"),
  ));
}
