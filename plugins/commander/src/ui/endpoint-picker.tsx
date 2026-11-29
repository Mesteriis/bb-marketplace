import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";
import type { ProfileView } from "../core/connection-profile.ts";
import type { EndpointView } from "./model.ts";
import { protectionOf, protocolName, type Tone } from "./profile-model.ts";
import { Tag } from "./profile-ui.tsx";

const providerName: Record<string, string> = { local: "локально", sftp: "SFTP", archive: "архив" };

/** The tag at the end of a connection's row: what the owner most needs to know before choosing it. */
function profileTag(profile: ProfileView | undefined, provider: string): { tone: Tone | "muted"; icon?: string; text: string } {
  if (!profile) return { tone: "muted", text: protocolName[provider as keyof typeof protocolName] ?? provider };
  if (!profile.hasSecret) return { tone: "warn", icon: "Key", text: "нужен секрет" };
  if (profile.warnings.includes("ftp_plaintext")) return { tone: "bad", text: "без шифрования" };
  if (profile.warnings.includes("smb_encryption_preferred")) return { tone: "warn", text: "шифрование желательное" };
  const protection = protectionOf(profile);
  return protection.tone === "info" ? { tone: "info", icon: "Hash", text: "отпечаток" } : { tone: "muted", text: protocolName[profile.protocol] };
}

/**
 * The endpoint choice of a panel: devices first, then the network connections, and the way to add or manage them.
 * `onProfiles` is absent where connections are not available (the compact thread tab keeps the plain list).
 */
export function EndpointPicker(props: {
  label: string; endpoints: EndpointView[]; current?: EndpointView; profiles?: ProfileView[];
  onSelect: (id: string) => void; onProfiles?: (intent: "add" | "manage") => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const isConnection = (endpoint: EndpointView) => endpoint.provider === "s3" || endpoint.provider === "webdav" || endpoint.provider === "smb" || endpoint.provider === "ftp";
  const items = useMemo(() => props.endpoints.filter((endpoint) => (endpoint.label + " " + endpoint.machine).toLowerCase().includes(query.trim().toLowerCase())), [props.endpoints, query]);
  const devices = items.filter((endpoint) => !isConnection(endpoint));
  const connections = items.filter(isConnection);
  const ordered = [...devices, ...connections];

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const close = () => { setOpen(false); setQuery(""); trigger.current?.focus(); };
  const choose = (id: string) => { close(); props.onSelect(id); };
  const profiles = (intent: "add" | "manage") => { setOpen(false); setQuery(""); props.onProfiles?.(intent); };
  const hotkeys = (event: React.KeyboardEvent) => {
    if (!props.onProfiles) return false;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "n") { event.preventDefault(); event.stopPropagation(); profiles("add"); return true; }
    if (event.ctrlKey && event.key.toLowerCase() === "f") { event.preventDefault(); event.stopPropagation(); profiles("manage"); return true; }
    return false;
  };

  function row(endpoint: EndpointView) {
    const index = ordered.indexOf(endpoint);
    const profile = props.profiles?.find((item) => `${item.protocol}:${item.id}` === endpoint.id);
    const here = endpoint.id === props.current?.id;
    const tag = isConnection(endpoint) ? profileTag(profile, endpoint.provider) : null;
    return <li key={endpoint.id} id={`${listId}-${index}`} role="option" aria-selected={here} data-active={index === active || undefined}
      onPointerEnter={() => setActive(index)} onClick={() => choose(endpoint.id)}>
      <Icon name={endpoint.provider === "local" ? "Laptop" : "ComputerCloud"} />
      <span className="cm-pick-name">{endpoint.label}</span><span className="cm-pick-kind">{providerName[endpoint.provider] ?? protocolName[endpoint.provider as keyof typeof protocolName]}</span>
      <span className="cm-fill" />
      {here ? <Tag tone="info">здесь</Tag> : tag && <Tag tone={tag.tone} icon={tag.icon}>{tag.text}</Tag>}
    </li>;
  }

  return <div className="cm-picker" ref={root}>
    <button ref={trigger} type="button" className="cm-picker-trigger" aria-label={props.label} aria-haspopup="listbox" aria-expanded={open} title={props.current?.machine}
      onClick={() => { setOpen((value) => !value); setActive(Math.max(0, ordered.findIndex((endpoint) => endpoint.id === props.current?.id))); }}
      onKeyDown={(event) => { if (hotkeys(event)) return; if (event.key === "ArrowDown" && !open) { event.preventDefault(); setOpen(true); } }}>
      <span>{props.current?.label ?? "—"}</span><Icon name="ChevronDown" />
    </button>
    {open && <div className="cm-picker-pop" onKeyDown={(event) => {
      if (hotkeys(event)) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
      else if (event.key === "ArrowDown") { event.preventDefault(); setActive((value) => Math.min(ordered.length - 1, value + 1)); }
      else if (event.key === "ArrowUp") { event.preventDefault(); setActive((value) => Math.max(0, value - 1)); }
      else if (event.key === "Enter" && ordered[active]) { event.preventDefault(); choose(ordered[active].id); }
    }}>
      <label className="cm-pick-search"><Icon name="Search" /><input autoFocus role="combobox" aria-expanded aria-controls={listId} aria-activedescendant={ordered[active] ? `${listId}-${active}` : undefined}
        aria-label="Найти endpoint" placeholder="Найти endpoint" value={query} onChange={(event) => { setQuery(event.currentTarget.value); setActive(0); }} /></label>
      <ul id={listId} role="listbox" aria-label={props.label}>
        {devices.length > 0 && <li role="presentation" className="cm-pick-group">Устройства</li>}
        {devices.map(row)}
        {connections.length > 0 && <li role="presentation" className="cm-pick-group">Подключения</li>}
        {connections.map(row)}
        {ordered.length === 0 && <li role="presentation" className="cm-pick-group">Ничего не найдено</li>}
      </ul>
      {props.onProfiles && <div className="cm-pick-foot">
        <button type="button" onClick={() => profiles("add")}><Icon name="Plus" /><span>Добавить подключение…</span><small>S3, WebDAV, SMB, FTP</small><kbd>⌘N</kbd></button>
        <button type="button" onClick={() => profiles("manage")}><Icon name="ListTodo" /><span>Управлять подключениями…</span><kbd>Ctrl+F</kbd></button>
      </div>}
    </div>}
  </div>;
}
