// T1554: стол владельца окна чата живёт, пока его кто-то держит, — открытое окно или идущая цепочка. Стол свой, поэтому
// сессия панели Империума не трогается, а команды уходят и тогда, когда панель не открыта.
import type { OwnerDesk } from "../owner/desk.ts";
import type { OwnerSessionPort } from "../ports.ts";

/** Takes the desk; the returned function lets it go. The session ends when nobody holds it (D854). */
export type HoldDesk = () => () => void;

export function heldDesk(desk: OwnerDesk, session: OwnerSessionPort): HoldDesk {
  let holders = 0;
  let disconnect: (() => void) | undefined;
  return () => {
    holders += 1;
    if (holders === 1) disconnect = desk.connect(session);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      holders -= 1;
      if (holders === 0) disconnect?.();
    };
  };
}
