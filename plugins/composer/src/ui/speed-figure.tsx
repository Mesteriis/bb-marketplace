// "⚡ ≈ 42 tok/s" for the bottom line: bright while the model writes, dimmed with
// the last figure while a tool runs and between turns. Nothing before a figure.
import { speedLabel, type Speed } from "../core/speed";

const EXACT = "Answer speed: the turn's exact output tokens over the time the model spent writing, the latest minute";
const ESTIMATE = "Answer speed, estimated: the characters the agent wrote at the tokens per character its exact counts showed, over the latest minute of writing";

export function SpeedFigure({ speed, running }: { speed: Speed; running: boolean }) {
  if (speed.rate === null) return null;
  const bright = running && speed.live;
  return (
    <span
      data-mc-speed=""
      title={speed.exact ? EXACT : ESTIMATE}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        whiteSpace: "nowrap",
        fontSize: "12.5px",
        fontVariantNumeric: "tabular-nums",
        color: bright ? "var(--foreground)" : "var(--muted-foreground)",
        opacity: bright ? 1 : 0.7,
        transition: "opacity 150ms ease, color 150ms ease",
      }}
    >
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: "none" }}>
        <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />
      </svg>
      {speedLabel(speed).replace("⚡ ", "")}
    </span>
  );
}
