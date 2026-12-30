// T1548: одно обычное «Подтвердить» перед необратимым, когда фразу сервер не спрашивает.
import { DialogFrame } from "../board/dialog.tsx";
import type { S1Translator } from "./text.ts";

export function ConfirmWindow({ t, title, onClose, onConfirm }: {
  readonly t: S1Translator;
  readonly title: string;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <DialogFrame title={title} onClose={onClose}>
      <div data-part="actions">
        <button type="button" data-part="cancel" onClick={onClose}>{t("common.cancel")}</button>
        <button type="button" onClick={onConfirm}>{t("s1.confirm")}</button>
      </div>
    </DialogFrame>
  );
}
