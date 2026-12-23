// What leaving the open chat would throw away. A press that can be taken back must not open another chat then.
import { useEffect } from "react";

let holders = 0;

/** True while some panel holds work that does not survive leaving its chat. */
export const hasUnsavedWork = () => holders > 0;

export function useUnsavedWork(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return;
    holders++;
    return () => { holders--; };
  }, [unsaved]);
}
