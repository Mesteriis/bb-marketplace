import { useEffect, useRef, useState } from "react";
import { boardT } from "../board/card.tsx";
export function Countdown({ until, done }: { until: number; done: () => void }) {
  const finish = useRef(done);
  finish.current = done;
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const tick = () => {
      const time = performance.now();
      if (time >= until) { finish.current(); return; }
      setNow(time);
      timer = setTimeout(tick, Math.min(250, until - time));
    };
    let timer: ReturnType<typeof setTimeout>;
    tick();
    return () => clearTimeout(timer);
  }, [until]);
  return <p role="timer">{boardT("board.confirm.left", { seconds: Math.max(0, Math.ceil((until - now) / 1000)) })}</p>;
}
