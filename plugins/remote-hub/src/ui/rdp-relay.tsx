import { useEffect, useState } from "react";
import { relayPortSchema, type RdpRelayStatus } from "../core/rdp-protocol.ts";
import type { SessionHandle } from "../core/rpc.ts";

export type RdpRelayAction = (handle: SessionHandle, port?: number | null) => Promise<RdpRelayStatus>;

const LABELS: Record<RdpRelayStatus["state"], string> = {
  off: "Выключена",
  waiting: "Ожидает компонент на удалённой машине",
  negotiating: "Открывается",
  listening: "Активна",
  service_unavailable: "Не удалось подключиться к сервису на ноутбуке",
  not_ready: "Рабочий стол ещё подключается",
  unavailable: "Компонент недоступен или канал запрещён",
  timeout: "Потеряна связь с компонентом",
  disconnected: "Канал закрыт",
  protocol_error: "Ошибка канала",
  closed: "RDP-сессия завершена",
};

export function RdpRelay(props: { handle: SessionHandle; action: RdpRelayAction; initialPort?: number }) {
  const { handle, action } = props;
  const [port, setPort] = useState(props.initialPort === undefined ? "" : String(props.initialPort));
  const [status, setStatus] = useState<RdpRelayStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [open, setOpen] = useState(false);
  const active = status?.port != null || status?.state === "waiting" || status?.state === "negotiating";
  const parsedPort = relayPortSchema.safeParse(Number(port));

  useEffect(() => {
    if (!open && !active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (): Promise<void> => {
      try {
        const updated = await action(handle);
        if (!cancelled) setStatus(updated);
      } catch {
        if (!cancelled) setError(true);
      }
      if (!cancelled) timer = setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [action, handle, open, active]);

  const change = async (target: number | null): Promise<void> => {
    setBusy(true);
    setError(false);
    try {
      setStatus(await action(handle, target));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="rh-rdp-relay" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Ретрансляция{status?.port != null ? ` · 127.0.0.1:${status.port} на удалённой машине` : ""}</summary>
      <div className="rh-header">
        <label>
          Порт сервиса на ноутбуке
          <input type="number" min={1} max={65535} value={port} disabled={busy || active} onChange={(event) => setPort(event.target.value)} />
        </label>
        {active ? (
          <button type="button" disabled={busy} onClick={() => void change(null)}>Остановить</button>
        ) : (
          <button type="button" disabled={busy || !parsedPort.success} onClick={() => {
            if (parsedPort.success) void change(parsedPort.data);
          }}>Включить</button>
        )}
        <span role="status">{status === undefined ? "" : LABELS[status.state]}</span>
        {error && <span role="alert">Не удалось обновить ретрансляцию.</span>}
      </div>
    </details>
  );
}
