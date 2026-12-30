import { useEffect, useState } from "react";
import { stalledFor } from "../i18n/ru/pipeline.ts";
import type { Waiting } from "./port.ts";

export function StallTitle({ wait }: { wait: Waiting }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return stalledFor(wait.since, wait.params?.cause, now);
}
