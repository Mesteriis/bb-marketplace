import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { profileMachine, type NetworkProtocol, type ProfileView } from "../core/connection-profile.ts";
import type { AgentGrant, ExtensionProfileProtocol, TlsCandidate } from "../core/wire/rpc.ts";
import type { Problem } from "./model.ts";
import { day, when, type ProfilesActions, type VaultState } from "./profile-actions.ts";
import { CapabilityDialog } from "./capability-matrix.tsx";
import { ProbeDialog, RemoveDialog, ResolveProbeDialog, SecretDialog, TlsPinDialog } from "./profile-dialogs.tsx";
import { ProfileForm } from "./profile-form.tsx";
import { PROTOCOLS, attentionCount, endpointIdOf, pageTitle, protectionOf, protocolBadge, protocolName } from "./profile-model.ts";
import { Btn, Notice, PfModal, ProblemNotice, Tag, usePageTitle } from "./profile-ui.tsx";
import "./profiles.css";

export interface ProfilesPageProps {
  profiles: ProfileView[] | null;
  extensionProtocols?: ExtensionProfileProtocol[];
  error: Problem | null;
  vault: VaultState;
  grants: AgentGrant[];
  actions: ProfilesActions;
  onReload(): void;
  onVault(state: VaultState): void;
  /** Start with the form for a new profile open (⌘N in the endpoint picker). */
  startNew?: NetworkProtocol | boolean;
  /** Back to the two panels. */
  onBack?(): void;
}

type Dialog =
  | { kind: "form"; mode: "create"; protocol?: NetworkProtocol }
  | { kind: "form"; mode: "edit"; profile: ProfileView }
  | { kind: "probe"; profile: ProfileView }
  | { kind: "pin"; profile: ProfileView; candidate: TlsCandidate }
  | { kind: "secret"; profile: ProfileView }
  | { kind: "remove"; profile: ProfileView }
  | { kind: "resolve"; profile: ProfileView; path: string }
  | { kind: "capabilities"; profile: ProfileView }
  | { kind: "help" };

const agentsOf = (grants: AgentGrant[], profile: ProfileView) => grants.filter((grant) => grant.endpoint === endpointIdOf(profile)).length;

export function ProfilesPage(props: ProfilesPageProps) {
  const { profiles, actions } = props;
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState(false);
  const [filter, setFilter] = useState<NetworkProtocol | null>(null);
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<Dialog | null>(() => props.startNew ? { kind: "form", mode: "create", protocol: typeof props.startNew === "string" ? props.startNew : undefined } : null);
  const search = useRef<HTMLInputElement>(null);
  const page = useRef<HTMLDivElement>(null);
  usePageTitle(pageTitle(profiles ?? []));

  const extensionKinds = new Map(profiles?.flatMap((profile) => "config" in profile
    ? [[profile.protocol, profile.protocol] as const] : []));
  for (const { kind, title } of props.extensionProtocols ?? []) extensionKinds.set(kind, title);
  const activeFilter = filter !== null && !PROTOCOLS.includes(filter) && !extensionKinds.has(filter) ? null : filter;

  const shown = useMemo(() => (profiles ?? []).filter((profile) => (activeFilter === null || profile.protocol === activeFilter)
    && (query.trim() === "" || (profile.name + " " + ("host" in profile ? profile.host : "")).toLowerCase().includes(query.trim().toLowerCase()))), [profiles, activeFilter, query]);
  const current = shown.find((profile) => profile.id === selected) ?? shown[0] ?? null;

  function move(delta: number) {
    if (!shown.length) return;
    const index = Math.max(0, shown.findIndex((profile) => profile.id === current?.id));
    setSelected(shown[Math.min(shown.length - 1, Math.max(0, index + delta))].id);
  }
  function onKeyDown(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (dialog || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === "n") { event.preventDefault(); setDialog({ kind: "form", mode: "create" }); return; }
    if (mod && event.key === "Backspace" && current) { event.preventDefault(); setDialog({ kind: "remove", profile: current }); return; }
    if (mod || event.altKey) return;
    if (event.key === "ArrowDown" || event.key === "j") { event.preventDefault(); move(1); }
    else if (event.key === "ArrowUp" || event.key === "k") { event.preventDefault(); move(-1); }
    else if (event.key === "Enter" && current) { event.preventDefault(); setDialog({ kind: "form", mode: "edit", profile: current }); }
    else if (event.key.toLowerCase() === "t" && current) { event.preventDefault(); setDialog({ kind: "probe", profile: current }); }
    else if (event.key === "/") { event.preventDefault(); search.current?.focus(); }
    else if (event.key === "?") { event.preventDefault(); setDialog({ kind: "help" }); }
    else if (event.key.toLowerCase() === "r" && props.error) { event.preventDefault(); props.onReload(); }
    else if (event.key === "Escape" && detail) setDetail(false);
  }
  useEffect(() => { if (!dialog) page.current?.focus({ preventScroll: true }); }, [dialog]);

  const total = profiles?.length ?? 0;
  const attention = attentionCount(profiles ?? []);
  const changed = (profile: ProfileView) => { setSelected(profile.id); props.onReload(); };
  const close = () => setDialog(null);

  return <div className="pf-page" ref={page} tabIndex={-1} onKeyDown={onKeyDown} data-detail={detail || undefined}>
    <header className="pf-head" inert={dialog !== null}>
      {props.onBack && <button type="button" className="pf-back" aria-label="Назад к панелям" onClick={props.onBack}><Icon name="ArrowLeft" /></button>}
      <h1><span className="pf-crumb">Commander</span><span className="pf-sep">/</span>Подключения</h1>
      <button type="button" className="pf-chip" onClick={() => setDialog({ kind: "help" })}><Icon name="Keyboard" />Ctrl+F — подключения · ? — клавиши</button>
      <span className="pf-fill" />
      <Btn variant="primary" kbd="⌘N" onClick={() => setDialog({ kind: "form", mode: "create" })}>Новое подключение</Btn>
    </header>

    {props.vault === "unavailable" && <div className="pf-banner" inert={dialog !== null}><Notice tone="warn" icon="Key" title="Credential Vault недоступен">
      Список виден, но секреты проверить нельзя: подключения не откроются, новые секреты не сохранятся. Ничего не отправлено и не записано.</Notice>
      <Btn kbd="R" onClick={() => props.onVault("unknown")}>Повторить</Btn></div>}

    <div className="pf-body" inert={dialog !== null}>
      <div className="pf-main">
        <div className="pf-tools">
          <label className="pf-search"><Icon name="Search" /><span className="pf-sr">Найти подключение</span>
            <input ref={search} placeholder="Найти подключение" value={query} onChange={(event) => setQuery(event.currentTarget.value)} /></label>
          <div className="pf-seg" role="group" aria-label="Протокол">
            <button type="button" aria-pressed={activeFilter === null} onClick={() => setFilter(null)}>Все</button>
            {[...PROTOCOLS, ...extensionKinds.keys()].map((value) => <button key={value} type="button" aria-pressed={activeFilter === value}
              onClick={() => setFilter(value)}>{extensionKinds.get(value) ?? protocolName[value]}</button>)}
          </div>
        </div>

        {profiles === null && !props.error && <Skeleton />}
        {props.error && <div className="pf-state"><Notice tone="bad" icon="AlertTriangle" title="Не удалось прочитать профили">
          База Commander не ответила. Профили не потеряны — они не были изменены. Подключения и задания по ним сейчас недоступны.</Notice>
          <div className="pf-state-actions"><Btn variant="primary" kbd="R" onClick={props.onReload}>Повторить</Btn></div>
          <p className="pf-code">Код: {props.error.code} · повтор безопасен</p></div>}
        {profiles !== null && !props.error && total === 0 && <Empty onNew={(protocol) => setDialog({ kind: "form", mode: "create", protocol })} />}
        {profiles !== null && !props.error && total > 0 && <table className="pf-table" role="grid" aria-label="Подключения">
          <thead><tr><th>Имя</th><th className="pf-col-type">Тип</th><th>Адресат</th><th>Защита</th><th className="pf-col-secret">Секрет</th><th className="pf-col-agents">Агенты</th></tr></thead>
          <tbody>{shown.map((profile) => {
            const protection = protectionOf(profile);
            const agents = agentsOf(props.grants, profile);
            return <tr key={profile.id} aria-selected={profile.id === current?.id} data-selected={profile.id === current?.id || undefined}
              onClick={() => { setSelected(profile.id); setDetail(true); }} onDoubleClick={() => setDialog({ kind: "form", mode: "edit", profile })}>
              <td className="pf-name"><span className="pf-type pf-narrow-type">{protocolBadge[profile.protocol] ?? profile.protocol}</span>{profile.name}</td>
              <td className="pf-col-type"><span className="pf-type">{protocolBadge[profile.protocol] ?? profile.protocol}</span></td>
              <td className="pf-addr"><span className="pf-mono">{profileMachine(profile)}</span>
                <span className="pf-resource"> {resourceOf(profile)}</span></td>
              <td><Tag tone={protection.tone} icon={protection.tone === "info" ? "Hash" : protection.tone === "ok" ? "Lock" : protection.tone === "bad" ? "Lock" : "AlertTriangle"}>{protection.text}</Tag></td>
              <td className="pf-col-secret">{profile.secretSupported === false ? "—" : props.vault === "unavailable" ? <Tag tone="warn" icon="Key">секрет: ?</Tag>
                : profile.hasSecret ? <span className="pf-secret"><Icon name="Key" />задан</span> : <Tag tone="warn" icon="Key">нужен секрет</Tag>}</td>
              <td className="pf-col-agents">{agents || "—"}</td></tr>;
          })}</tbody></table>}
        {profiles !== null && total > 0 && shown.length === 0 && <p className="pf-hint pf-pad">Ничего не найдено.</p>}
        <footer className="pf-status">
          <span>{total} {total === 1 ? "подключение" : total >= 2 && total <= 4 ? "подключения" : "подключений"}{attention > 0 && <> · <span className="pf-warn">{attention} {attention === 1 ? "требует" : "требуют"} внимания</span></>}</span>
          <span className="pf-fill" />
          <span className="pf-vault" data-state={props.vault}>{props.vault === "ok" ? "Credential Vault доступен" : props.vault === "unavailable" ? "Credential Vault недоступен" : "Credential Vault: проверяется при вводе секрета"}</span>
        </footer>
      </div>

      <aside className="pf-inspector" aria-label="Профиль">
        {current && <Inspector profile={current} grants={agentsOf(props.grants, current)} wildcard={props.grants.some((grant) => grant.endpoint === "*")} vault={props.vault}
          onEdit={() => setDialog({ kind: "form", mode: "edit", profile: current })}
          onTest={() => setDialog({ kind: "probe", profile: current })} onRemove={() => setDialog({ kind: "remove", profile: current })}
          onSecret={() => setDialog("config" in current ? { kind: "form", mode: "edit", profile: current } : { kind: "secret", profile: current })} onCapabilities={() => setDialog({ kind: "capabilities", profile: current })}
          onResolve={(path) => setDialog({ kind: "resolve", profile: current, path })} />}
      </aside>
    </div>

    {dialog?.kind === "form" && <ProfileForm key={dialog.mode === "edit" ? dialog.profile.id : "new"} mode={dialog.mode} profile={dialog.mode === "edit" ? dialog.profile : undefined}
      extensionProtocols={props.extensionProtocols} initialProtocol={dialog.mode === "create" ? dialog.protocol : undefined} actions={actions} onChanged={changed} onVault={props.onVault} close={close}
      onTest={(profile) => setDialog({ kind: "probe", profile })} onPin={(profile) => setDialog({ kind: "probe", profile })} />}
    {dialog?.kind === "probe" && <ProbeDialog profile={dialog.profile} actions={actions} close={close} onChanged={changed} onVault={props.onVault}
      onPin={(profile, candidate) => setDialog({ kind: "pin", profile, candidate })} onOpenProfile={(profile) => setDialog({ kind: "form", mode: "edit", profile })} />}
    {dialog?.kind === "pin" && <TlsPinDialog profile={dialog.profile} candidate={dialog.candidate} actions={actions} close={close} onChanged={changed} />}
    {dialog?.kind === "secret" && <SecretDialog profile={dialog.profile} actions={actions} close={close} onChanged={() => props.onReload()} onVault={props.onVault} />}
    {dialog?.kind === "remove" && <RemoveDialog profile={dialog.profile} actions={actions} close={close} onRemoved={() => { setSelected(null); setDetail(false); props.onReload(); }} />}
    {dialog?.kind === "resolve" && <ResolveProbeDialog profile={dialog.profile} path={dialog.path} actions={actions} close={close} onResolved={() => props.onReload()} />}
    {dialog?.kind === "capabilities" && <CapabilityDialog profile={dialog.profile} close={close} />}
    {dialog?.kind === "help" && <HelpDialog close={close} />}
  </div>;
}

function resourceOf(profile: ProfileView): string {
  return "config" in profile ? profile.protocol : profile.protocol === "s3" ? "бакет " + profile.bucket : profile.protocol === "smb" ? "share " + profile.share : profile.root;
}

function Skeleton() {
  return <div className="pf-skeleton" role="status" aria-label="Читаю профили"><p className="pf-hint"><Icon name="ArrowReloadHorizontal" />Читаю профили…</p>
    {Array.from({ length: 6 }, (_, index) => <div key={index} className="pf-skeleton-row"><i /><i /><i /></div>)}</div>;
}

function Empty({ onNew }: { onNew: (protocol?: NetworkProtocol) => void }) {
  return <div className="pf-empty"><Icon name="Folder" /><h2>Подключений пока нет</h2>
    <p>Добавьте S3, WebDAV, SMB или FTP. Адрес и настройки хранятся в Commander, секрет — в Credential Vault и после ввода не показывается.</p>
    <Btn variant="primary" kbd="⌘N" onClick={() => onNew()}>Новое подключение</Btn>
    <div className="pf-quick">{PROTOCOLS.map((protocol) => <Btn key={protocol} onClick={() => onNew(protocol)}>{protocolName[protocol]}</Btn>)}</div></div>;
}

function Section({ icon, title, children }: { icon: string; title: string; children: ReactNode }) {
  return <section className="pf-isec"><h3><Icon name={icon} />{title}</h3>{children}</section>;
}
const Row = ({ label, children }: { label: string; children: ReactNode }) => <div className="pf-irow"><span>{label}</span><span>{children}</span></div>;

function Inspector({ profile, grants, wildcard, vault, onEdit, onTest, onRemove, onSecret, onResolve, onCapabilities }: {
  profile: ProfileView; grants: number; wildcard: boolean; vault: VaultState;
  onEdit(): void; onTest(): void; onRemove(): void; onSecret(): void; onResolve(path: string): void; onCapabilities(): void;
}) {
  const probe = profile.probe;
  const write = profile.write;
  const isExtension = "config" in profile;
  const protection = protectionOf(profile);
  return <div className="pf-inspect">
    <div className="pf-ibody">
            <h2><span className="pf-type">{protocolBadge[profile.protocol] ?? profile.protocol}</span>{profile.name}</h2>
      <p className="pf-hint pf-mono">{profileMachine(profile)} · {resourceOf(profile)}</p>
      {"host" in profile && <Section icon="Folder" title="Адресат">
        <Row label="Сервер">{profile.host}:{profile.port}</Row>
        {!("config" in profile) && profile.protocol === "s3" && <><Row label="Бакет">{profile.bucket}</Row><Row label="Регион">{profile.region}</Row></>}
        {!("config" in profile) && profile.protocol === "smb" && <><Row label="Share">{profile.share}</Row><Row label="Домен">{profile.domain ?? "—"}</Row></>}
        {!("config" in profile) && (profile.protocol === "webdav" || profile.protocol === "ftp") && <Row label="Корень">{profile.root}</Row>}
        <Row label="Пользователь">{profile.username}</Row>
      </Section>}
      <Section icon="Lock" title="Защита">
        {!("host" in profile) ? <Row label="Адрес">Без сетевого адреса</Row> : !("config" in profile) && profile.protocol === "smb" ? <>
          <Row label="Подпись">обязательна</Row>
          <Row label="Шифрование">{profile.encryption === "required" ? "обязательное" : "желательное — данные могут идти открыто"}</Row>
          {profile.encryption === "preferred" && <Notice tone="warn" icon="AlertTriangle" title="Шифрование не обязательно">Данные могут идти открыто, а NTLM не доказывает подлинность сервера. Согласие владельца дано; лучше включить «обязательное».</Notice>}
        </> : <>
          <Row label="TLS">{"config" in profile && profile.tls === "none" ? "нет" : profile.protocol === "ftp" ? profile.tls === "none" ? "нет" : profile.tls === "implicit" ? "неявный" : "явный (STARTTLS)" : "обязателен"}</Row>
          <Row label="Сертификат">{"tlsPin" in profile && profile.tlsPin ? `самоподписанный, отпечаток листа закреплён` : protection.tone === "bad" ? "—" : "системный, доверенный"}</Row>
          {profile.protocol === "ftp" && profile.tls === "none" && <Notice tone="bad" icon="Lock" title="Без шифрования">Логин, пароль и файлы идут открытым текстом. Согласие владельца дано.</Notice>}
        </>}
        <Row label="Создание файлов">{isExtension ? "Только чтение" : write.state === "atomic" && probe ? `атомарно, подтверждено ${day(probe.at)}`
          : write.state === "window" ? "с окном проверки — по согласию владельца"
            : probe ? `не подтверждено (проба ${day(probe.at)}) — запись отказана` : "не проверено — запись отказана"}</Row>
      </Section>
      {profile.secretSupported !== false && <Section icon="Key" title="Секрет">
        {profile.hasSecret ? <div className="pf-secret-set"><Icon name="Key" /><div><strong>Секрет задан</strong><small>Хранится в Credential Vault{profile.secretAt ? ` · введён ${when(profile.secretAt)}` : ""}. Значение не показывается.</small></div></div>
          : <div className="pf-secret-set" data-missing><Icon name="Key" /><div><strong>Секрет не задан</strong><small>Без секрета подключиться нельзя.</small></div></div>}
        <Btn disabled={!!profile.extensionState} onClick={onSecret}>{profile.hasSecret ? "Заменить…" : "Ввести секрет…"}</Btn>
        {vault === "unavailable" && <p className="pf-hint">Credential Vault недоступен — секрет сейчас не сохранится.</p>}
      </Section>}
      <Section icon="Folder" title="Доступ агентов">
        <p className="pf-hint">{grants ? `Грантов на профиль: ${grants}. Агент видит профиль только по гранту.` : "Грантов нет — агенты профиль не видят."}{wildcard && !grants ? " Грант «все endpoints» не распространяется на профиль, пока вы не выдадите его заново." : ""}</p>
      </Section>
      <Section icon="ArrowReloadHorizontal" title="Проверка">
        {probe ? <p className="pf-probe">{profile.probeStale ? <Tag tone="warn">устарела</Tag> : !isExtension && write.state === "unconfirmed" ? <Tag tone="warn">с оговоркой</Tag> : <Tag tone="ok" icon="Check">успешно</Tag>} <span className="pf-hint">{when(probe.at)}{!isExtension && " · пробная запись удалена"}</span></p>
          : <p className="pf-hint">Проверка не выполнялась.</p>}
        {profile.probeMarks.length > 0 && <div className="pf-leftover"><p className="pf-hint">Пробные объекты, которые могли остаться на сервере (удалите вручную):</p>
          {profile.probeMarks.map((path) => <div key={path} className="pf-leftover-row"><code className="pf-mono">{path}</code><Btn onClick={() => onResolve(path)}>Убрано вручную…</Btn></div>)}</div>}
      </Section>
      <Section icon="ListTodo" title="Возможности">
        {!profile.matrix
          ? <p className="pf-hint">{profile.extensionState ? protection.text : "Провайдер этого протокола ещё не подключён: матрица появится вместе с ним."}</p>
          : <><p className="pf-hint">{isExtension ? "Только чтение." : write.write ? (write.window ? "Запись с окном проверки — по согласию владельца." : "Запись атомарна, подтверждено проверкой.") : "Запись отказана до проверки подключения."}</p>
            <Btn icon="ListTodo" onClick={onCapabilities}>Матрица возможностей…</Btn></>}
      </Section>
    </div>
    <div className="pf-iactions">
      <Btn icon="ArrowReloadHorizontal" kbd="T" disabled={!!profile.extensionState} onClick={onTest}>Проверить</Btn>
      <Btn icon="Edit" kbd="↵" onClick={onEdit}>Изменить</Btn>
      <span className="pf-fill" />
      <Btn variant="danger" icon="Trash2" onClick={onRemove}>Удалить</Btn>
    </div>
  </div>;
}

function HelpDialog({ close }: { close: () => void }) {
  const rows: [string, string][] = [
    ["Строка (или j / k)", "↑ ↓"], ["Изменить", "↵"], ["Новое подключение", "⌘N"], ["Проверить", "T"], ["Удалить…", "⌘⌫"], ["Поиск", "/"], ["Открыть подключения", "Ctrl+F"],
    ["Дальше по порядку 1–9", "Tab"], ["Переключатель протокола и TLS", "← →"], ["Сохранить", "↵"], ["Отмена", "Esc"], ["Флажок согласия", "Пробел"], ["Проверить подключение", "⌘T"],
  ];
  return <PfModal title="Клавиши · Подключения" icon="Keyboard" close={close} footer={<Btn variant="primary" kbd="Esc" onClick={close}>Закрыть</Btn>}>
    <dl className="pf-keys">{rows.map(([label, keys]) => <div key={label}><dt>{label}</dt><dd><kbd>{keys}</kbd></dd></div>)}</dl>
    <p className="pf-hint">Однобуквенные клавиши молчат в поле ввода. В диалогах опасного действия ↵ нажимает «Не менять» / «Не удалять». Фокус при открытии — первое поле; при закрытии возвращается на кнопку или строку.</p>
  </PfModal>;
}
