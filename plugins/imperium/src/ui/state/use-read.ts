// One read of a port as a screen holds it (P4-14, P4-15).
import { useCallback, useEffect, useRef, useState } from "react";

interface Held<T> {
  readonly data?: T | undefined;
  readonly failed: boolean;
  readonly scope?: string;
}

/**
 * Reads on a new key or scope and when the source appears (D1096); a failed refresh keeps what was read, a late answer is
 * dropped. What was read for another `scope` (another task or project) is not shown.
 */
export function useRead<T>(read: (() => Promise<T>) | undefined, key: string, scope = "") {
  const [state, setState] = useState<Held<T>>({ failed: false });
  const asked = useRef(0);
  const current = useRef({ read, scope });
  current.current = { read, scope };
  const load = useCallback(() => {
    const { read: ask, scope: of } = current.current;
    // Before the check: with the source gone the answer on its way is late too.
    const mine = ++asked.current;
    if (ask === undefined) return setState({ failed: false });
    new Promise<T>((resolve) => resolve(ask())).then(
      (data) => { if (mine === asked.current) setState({ data, failed: false, scope: of }); },
      () => { if (mine === asked.current) setState((old) => ({ ...(old.scope === of ? old : {}), failed: true, scope: of })); },
    );
  }, []);
  const connected = read !== undefined;
  useEffect(load, [load, key, scope, connected]);
  const shown: Held<T> = state.scope === scope ? state : { failed: false };
  return { data: shown.data, failed: shown.failed, load };
}
