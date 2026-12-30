// D1051: команда переживает свою форму («Закрыть», Escape, перемонтаж панели). Исход, которого форма не дождалась, порт
// передаёт открытой сейчас либо следующей форме — один раз.
import { useEffect, useRef, useState } from "react";

export type Unheard = { readonly title: string; readonly outcome: string };

interface Box {
  left: Unheard[];
  open: (() => void) | undefined;
}

/** По порту формы: он один на плагин и переживает любую из форм. */
const boxes = new WeakMap<object, Box>();

function boxOf(port: object): Box {
  const box = boxes.get(port) ?? { left: [], open: undefined };
  boxes.set(port, box);
  return box;
}

export function useUnheard(port: object) {
  const [earlier, setEarlier] = useState<readonly Unheard[]>([]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const box = boxOf(port);
    const take = () => {
      const taken = box.left.splice(0);
      if (taken.length > 0) setEarlier((shown) => [...shown, ...taken]);
    };
    box.open = take;
    take();
    return () => {
      mounted.current = false;
      box.open = undefined;
    };
  }, [port]);
  return {
    earlier,
    /** Исход пришёл, а формы уже нет: его назовёт другая. */
    leave(title: string, outcome: string): void {
      if (mounted.current) return;
      const box = boxOf(port);
      box.left.push({ title, outcome });
      box.open?.();
    },
    heard: () => setEarlier([]),
  };
}
