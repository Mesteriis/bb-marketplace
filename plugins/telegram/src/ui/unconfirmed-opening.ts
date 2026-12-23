// A chat opened by a mouse press is unconfirmed until the button is released over its row.
import { createContext, useEffect, useMemo, useRef, useState } from "react";

/** True while a chat opened by a mouse press waits for the release: nothing may be marked as seen. */
export const OpeningUnconfirmed = createContext(false);

type Pressed = {
  chatId: string;
  /** What opening does beyond showing the chat: it must survive the release. */
  commit: () => void;
  /** Puts back what was open before the press. */
  restore: () => void;
};

export function useUnconfirmedOpening(activeId: string) {
  const [pending, setPending] = useState<Pressed>();
  const latest = useRef<Pressed>(undefined);
  const confirmedChat = useRef<string>(undefined);
  const opening = useMemo(() => {
    function take() {
      const pressed = latest.current;
      latest.current = undefined;
      setPending(undefined);
      return pressed;
    }
    function confirm() {
      const pressed = take();
      if (!pressed) return;
      confirmedChat.current = pressed.chatId;
      pressed.commit();
    }
    return {
      begin(pressed: Pressed) {
        confirmedChat.current = undefined;
        latest.current = pressed;
        setPending(pressed);
      },
      confirm,
      cancel(chatId?: string) {
        if (!latest.current || (chatId !== undefined && latest.current.chatId !== chatId)) return;
        take()?.restore();
      },
      /** Another way of opening takes over: the pressed chat is neither confirmed nor undone. */
      drop() { if (latest.current) take(); },
      /** True when a click finishes a press that has already opened this chat. */
      clicked(chatId: string, pointer: boolean) {
        if (latest.current?.chatId === chatId) {
          confirm();
          confirmedChat.current = undefined;
          return true;
        }
        const done = pointer && confirmedChat.current === chatId;
        confirmedChat.current = undefined;
        return done;
      },
    };
  }, []);
  useEffect(() => {
    if (!pending) return;
    const release = (event: PointerEvent) => { if (!event.button) opening.confirm(); };
    const abandon = () => opening.cancel();
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", abandon);
    window.addEventListener("blur", abandon);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", abandon);
      window.removeEventListener("blur", abandon);
    };
  }, [pending, opening]);
  // A notification or a link may open something else while the button is still down.
  useEffect(() => { if (pending && pending.chatId !== activeId) opening.drop(); }, [activeId, pending, opening]);
  return { unconfirmed: !!pending, opening };
}
