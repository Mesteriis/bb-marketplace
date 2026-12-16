// A component stand for the banner and the Info section, outside BB: the real components, the host's
// theme tokens, canned states.
//
//   ?theme=dark|light   the host's two themes (default dark)
//
// The built CSS is scoped under [data-bb-plugin="makosh-thread-health"]; the wrapper below sets it.
import { useState, type CSSProperties, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { TransferState } from "../src/core/transfer-ports.ts";
import type { AttachmentWeight, Diagnosis } from "../src/core/types.ts";
import { HealthBanner } from "../src/ui/health-banner.tsx";
import { HealthSection } from "../src/ui/health-section.tsx";
import { attachments, healthy, incident } from "../tests/ui/fixtures.ts";

const theme = new URLSearchParams(location.search).get("theme") ?? "dark";
document.documentElement.classList.add(theme === "light" ? "light" : "dark");

const noop = () => {};
const LONG_PATH = `/Users/example/.bb/thread-storage/thr_new/${"results/2026-12-16/run-0001/".repeat(8)}report.json`;

const base: TransferState = {
  threadId: "thr_old",
  step: "waiting-copy",
  route: "new-agent",
  newThreadId: "thr_new",
  handoffPath: null,
  digestPath: null,
  blockedBy: [],
  error: null,
  startedAt: 1,
  copyDeadlineAt: null,
};
const at = (overrides: Partial<TransferState>): TransferState => ({ ...base, ...overrides });

interface Case {
  id: string;
  title: string;
  diagnosis: Diagnosis;
  attachments: AttachmentWeight | null;
  transfer: TransferState | null;
  newThreadTitle?: string | null;
  busy?: boolean;
  actionError?: string | null;
  /** No banner: the thread is healthy and nothing runs. */
  sectionOnly?: boolean;
}

const smallAttachments: AttachmentWeight = {
  totalBytes: 1_000_000,
  audio: { count: 4, bytes: 1_000_000 },
  image: { count: 0, bytes: 0 },
  other: { count: 0, bytes: 0 },
};
const NEW_TITLE = "Здоровье треда: продолжение";
const incidentCase = { diagnosis: incident, attachments };

const CASES: Case[] = [
  { id: "healthy", title: "Здоровый тред", diagnosis: healthy, attachments: smallAttachments, transfer: null, sectionOnly: true },
  { id: "incident", title: "Инцидент: 59,6 МБ и обрывы потока", ...incidentCase, transfer: null },
  { id: "asking-old", title: "Шаг: старый агент пишет передачу", ...incidentCase, transfer: at({ step: "asking-old", route: "old-agent" }) },
  { id: "spawning", title: "Шаг: создаётся новый тред", ...incidentCase, transfer: at({ step: "spawning", newThreadId: null }) },
  { id: "waiting-copy", title: "Шаг: новый агент копирует файлы", ...incidentCase, transfer: at({ step: "waiting-copy" }) },
  {
    id: "moved",
    title: "Перенесено, три причины, одна с длинным путём",
    ...incidentCase,
    transfer: at({
      step: "moved",
      blockedBy: ["Автоархивация выключена", "Архивация заберёт другие треды: 2", `Размер не совпал: ${LONG_PATH}`],
    }),
    newThreadTitle: NEW_TITLE,
  },
  {
    id: "failed",
    title: "Перенос остановлен",
    ...incidentCase,
    transfer: at({ step: "failed", error: "Тред выполняет ход. Остановите его и повторите." }),
  },
  { id: "archived", title: "Перенесено и заархивировано", ...incidentCase, transfer: at({ step: "archived" }), newThreadTitle: NEW_TITLE },
  { id: "busy", title: "Кнопки заняты", ...incidentCase, transfer: null, busy: true },
  {
    id: "busy-moved",
    title: "Кнопка «В архив» занята",
    ...incidentCase,
    transfer: at({ step: "moved", blockedBy: ["Автоархивация выключена"] }),
    newThreadTitle: NEW_TITLE,
    busy: true,
  },
  { id: "action-error", title: "Отказ записи", ...incidentCase, transfer: null, actionError: "Тред выполняет ход. Остановите его и повторите." },
];

const page: CSSProperties = {
  minHeight: "100vh",
  boxSizing: "border-box",
  padding: "20px 24px 40px",
  background: "var(--background, var(--canvas))",
  color: "var(--foreground)",
  fontFamily: "var(--font-sans, system-ui)",
};
const heading: CSSProperties = {
  margin: "0 0 8px",
  fontSize: 11,
  fontWeight: 600,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
  color: "var(--muted-foreground)",
};
const label: CSSProperties = { fontSize: 11, color: "var(--muted-foreground)", margin: "0 0 4px" };

/** What the host draws around a composer banner (chrome: "card"). */
function BannerCard({ children }: { children: ReactNode }) {
  return (
    <div
      data-stand-part="banner"
      style={{
        width: "min(100%, 760px)",
        boxSizing: "border-box",
        background: "var(--card, var(--popover))",
        border: "1px solid var(--border)",
        borderRadius: 14,
      }}
    >
      {children}
    </div>
  );
}

/** What the host draws around a thread Info section: a frame with its label. */
function InfoFrame({ children }: { children: ReactNode }) {
  return (
    <div
      data-stand-part="section"
      style={{
        width: "min(100%, 380px)",
        boxSizing: "border-box",
        border: "1px solid var(--border)",
        borderRadius: 10,
        padding: 12,
      }}
    >
      <h3 style={{ margin: "0 0 10px", fontSize: 13, fontWeight: 600 }}>Здоровье треда</h3>
      {children}
    </div>
  );
}

/** Pressing a button changes the state a little, as the plugin's server would, so keys have a visible effect. */
function Live({ item }: { item: Case }) {
  const [hidden, setHidden] = useState(false);
  const [presses, setPresses] = useState(0);
  const common = {
    diagnosis: item.diagnosis,
    transfer: item.transfer,
    newThreadTitle: item.newThreadTitle ?? null,
    busy: item.busy ?? false,
    actionError: item.actionError ?? null,
  };
  return (
    <div data-stand={item.id} style={{ marginTop: 28 }}>
      <h2 style={heading}>{item.title}</h2>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 16 }}>
        {item.sectionOnly ? null : (
          <BannerCard>
            <HealthBanner
              {...common}
              hidden={hidden}
              onTransfer={() => setPresses(presses + 1)}
              onDismiss={() => setHidden(true)}
              onArchive={noop}
              onOpenInfo={noop}
            />
          </BannerCard>
        )}
        <InfoFrame>
          <HealthSection
            {...common}
            attachments={item.attachments}
            onTransfer={() => setPresses(presses + 1)}
            onArchive={noop}
          />
        </InfoFrame>
      </div>
      <p data-stand-presses="" style={{ ...label, marginTop: 6 }}>{`нажатий «Перенести»: ${presses}`}</p>
    </div>
  );
}

const root = document.getElementById("root");
if (root !== null) {
  createRoot(root).render(
    <div data-bb-plugin="makosh-thread-health" data-bb-plugin-root="" style={page}>
      {CASES.map((item) => (
        <Live key={item.id} item={item} />
      ))}
    </div>,
  );
}
