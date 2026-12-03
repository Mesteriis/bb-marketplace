import { useEffect, useId, useRef, useState } from "react";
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
  const [statusError, setStatusError] = useState(false);
  const [open, setOpen] = useState(false);
  const [copyMessage, setCopyMessage] = useState("");
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = status?.port != null || status?.state === "waiting" || status?.state === "negotiating";
  const address = status?.port == null ? null : `127.0.0.1:${status.port}`;
  const label = statusError ? "Не удалось обновить состояние" : status === undefined ? "Проверка состояния" : LABELS[status.state];
  const parsedPort = relayPortSchema.safeParse(Number(port));

  useEffect(() => {
    if (busy) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (): Promise<void> => {
      try {
        const updated = await action(handle);
        if (!cancelled) {
          setStatus(updated);
          setStatusError(false);
        }
      } catch {
        if (!cancelled) setStatusError(true);
      }
      if (!cancelled && (open || active)) timer = setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [action, handle, open, active, busy]);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, [open]);

  const dismiss = (): void => {
    setOpen(false);
    trigger.current?.focus();
  };

  const copy = async (): Promise<void> => {
    if (address === null) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopyMessage("Адрес скопирован.");
    } catch {
      setCopyMessage("Не удалось скопировать адрес. Его можно выделить и скопировать вручную.");
    }
  };

  const change = async (target: number | null): Promise<void> => {
    setBusy(true);
    setError(false);
    setCopyMessage("");
    try {
      setStatus(await action(handle, target));
      setStatusError(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rh-rdp-relay" ref={root} onKeyDown={(event) => {
      if (open && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }
    }}>
      <button type="button" className="rh-rdp-relay-trigger" ref={trigger} aria-expanded={open} aria-controls={panelId}
        aria-label={`Ретрансляция. ${label}`} title={label} onClick={() => setOpen((value) => !value)}>
        <span className="rh-rdp-relay-dot" data-active={status?.state === "listening" && !statusError} aria-hidden="true" />
        Ретрансляция <span aria-hidden="true">⌄</span>
      </button>
      <section id={panelId} className="rh-rdp-relay-panel" aria-label="Управление ретрансляцией" hidden={!open}>
        <div className="rh-relay-row">
          <strong>Ретрансляция</strong>
          <button type="button" onClick={dismiss} aria-label="Закрыть панель ретрансляции">×</button>
        </div>
        {address !== null && (
          <div className="rh-relay-field">
            <span>Адрес на удалённой машине</span>
            <div className="rh-relay-row">
              <code>{address}</code>
              <button type="button" onClick={() => void copy()} aria-label="Скопировать адрес">Копировать</button>
            </div>
          </div>
        )}
        <label className="rh-relay-field">
          Порт сервиса на ноутбуке
          <input type="number" min={1} max={65535} value={port} placeholder={active ? "Не указан в этом окне" : undefined} disabled={busy || active} onChange={(event) => setPort(event.target.value)} />
        </label>
        <p className="rh-hint">Доступ закрывается вместе с сеансом.</p>
        <div className="rh-relay-row">
          <span role="status">{status === undefined ? "" : LABELS[status.state]}</span>
          <button type="button" className={active ? "rh-relay-stop" : undefined}
            disabled={!active && !parsedPort.success} aria-disabled={busy || undefined}
            onClick={() => {
              if (busy) return;
              if (active) void change(null);
              else if (parsedPort.success) void change(parsedPort.data);
            }}>
            {active ? "Остановить" : "Включить"}
          </button>
        </div>
        {(error || statusError) && <span className="rh-error" role="alert">Не удалось обновить ретрансляцию.</span>}
        {copyMessage !== "" && address !== null && <span role="status">{copyMessage}</span>}
      </section>
    </div>
  );
}
