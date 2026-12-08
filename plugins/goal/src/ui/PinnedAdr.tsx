import React, { useState } from "react";
import type { Pin } from "../core/brief";
export function PinnedAdr({
  pin,
  read,
}: {
  pin: Pin;
  read: (id: string) => Promise<{ revision: number; content: string }>;
}) {
  const [card, setCard] = useState<{
      revision: number;
      content: string;
    } | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  async function toggle() {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (card) return;
    setLoading(true);
    setError("");
    try {
      setCard(await read(pin.id));
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }
  return (
    <div>
      <button
        className="text-left underline"
        aria-expanded={open}
        aria-label={"Прочитать " + pin.title}
        onClick={toggle}
      >
        {pin.title} · v{pin.revision}
      </button>
      {open && (
        <div>
          {loading ? (
            "Загрузка…"
          ) : error ? (
            <p role="alert">{error}</p>
          ) : (
            card && (
              <>
                {card.revision !== pin.revision && (
                  <p>
                    В библиотеке v{card.revision}, в брифе закреплена v
                    {pin.revision}. Ниже текст v{card.revision}.
                  </p>
                )}
                <p className="whitespace-pre-wrap break-words">
                  {card.content}
                </p>
              </>
            )
          )}
        </div>
      )}
    </div>
  );
}
