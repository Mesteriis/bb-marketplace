import { useEffect, useRef, useState } from "react";
import { boardT } from "../board/card.tsx";

export function PhraseField({ label, name, reveal = false }: { label: string; name: string; reveal?: boolean }) {
  const field = useRef<HTMLInputElement>(null);
  const [shown, show] = useState(false);
  useEffect(() => {
    const input = field.current!;
    return () => { input.value = ""; };
  }, []);
  return (
    <div data-part="secret-field">
      <label>{label}
        <input ref={field} name={name} type={shown ? "text" : "password"} autoComplete="off"
          required spellCheck={false} autoCapitalize="none" />
      </label>
      {reveal ? <button type="button" aria-label={boardT(shown ? "board.confirm.hide" : "board.confirm.show")}
        aria-pressed={shown} onClick={() => show(!shown)}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <path d="M2 12Q12 -3 22 12Q12 27 2 12M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0" />
          {shown ? <path d="M3 3L21 21" /> : null}
        </svg>
      </button> : null}
    </div>
  );
}
