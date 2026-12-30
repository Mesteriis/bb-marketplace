import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Показывает содержимое, только пока раздел вокруг виден: BB держит скрытые панели, и модальное окно в такой запирает всю страницу. */
export function WhileShown({ children }: { children: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(false);
  useLayoutEffect(() => {
    const host = anchor.current!;
    const sync = () => setShown(!host.parentElement?.closest('[hidden],[inert],[aria-hidden="true"],details:not([open])'));
    const observer = new MutationObserver(sync);
    for (let node = host.parentElement; node; node = node.parentElement) {
      observer.observe(node, { attributeFilter: ["hidden", "inert", "aria-hidden", "open"] });
    }
    sync();
    return () => observer.disconnect();
  }, []);
  return <><span ref={anchor} hidden />{shown && children}</>;
}
