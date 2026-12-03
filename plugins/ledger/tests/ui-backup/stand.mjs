import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import { BackupScreen } from "../../src/ui/backup/index.tsx";

const first = { snapshotId: "snapshot-a", capturedAt: "2026-11-30T19:45:00Z" };
const second = { snapshotId: "snapshot-b", capturedAt: "2026-11-29T18:00:00Z" };

function Stand() {
  const [access, setAccess] = useState("allowed");
  const [empty, setEmpty] = useState(true);
  const [recovered, setRecovered] = useState(false);
  const [failure, setFailure] = useState(null);
  const [listed, setListed] = useState(true);
  const [status, setStatus] = useState({ state: "idle" });
  const [git, setGit] = useState({ state: "ready" });
  const [snapshots, setSnapshots] = useState([first, second]);

  return h("main", null,
    h("h1", null, "Резервные копии"),
    h("button", { onClick: () => setAccess(value => value === "allowed" ? "denied" : "allowed") }, "Переключить доступ"),
    h("button", { onClick: () => setEmpty(value => !value) }, "Изменить состояние профиля"),
    h("button", { onClick: () => setFailure("restore") }, "Включить сбой восстановления"),
    h("button", { onClick: () => setFailure("preview") }, "Включить несовпадение предпросмотра"),
    h("button", { onClick: () => setFailure("forbidden") }, "Включить отказ RPC"),
    h("button", { onClick: () => setListed(value => !value) }, "Переключить список"),
    h(BackupScreen, {
      access,
      snapshots: { status: "ready", value: listed ? snapshots : [] },
      status,
      git,
      target: empty ? { state: "empty", id: recovered ? "profile-next" : "profile-test", label: "Профиль для проверки" } : { state: "occupied" },
      save: async () => {
        await window.record("save");
        setStatus({ state: "saved", snapshotId: first.snapshotId });
        setSnapshots([first, second]);
      },
      retry: async () => { await window.record("retry"); },
      sync: async id => {
        await window.record("sync", id);
        setGit({ state: "synced", snapshotId: id });
      },
      preview: async id => {
        await window.record("preview", id);
        if (failure === "forbidden") throw Object.assign(new Error("/private/hidden"), { code: "forbidden" });
        return { snapshotId: failure === "preview" ? first.snapshotId : id, capturedAt: second.capturedAt, bytes: 2048, counts: { invoices: 3, documents: 5 } };
      },
      restore: async (id, targetId) => {
        await window.record("restore", id, targetId);
        if (failure === "restore") {
          setFailure(null);
          throw new Error("/private/hidden");
        }
        setEmpty(false);
        setRecovered(true);
      },
      openRestored: async targetId => { await window.record("open", targetId); },
    }),
  );
}

createRoot(document.getElementById("root")).render(h(Stand));
