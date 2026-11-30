import { profileFields } from "../core/extension/profile-schema.ts";
import { ExtensionProtocol } from "../core/protocol-kind.ts";
import type { ExtensionProfileProtocol } from "../core/wire/rpc.ts";
import { useRef, useState, type FormEvent } from "react";
import { Icon } from "@/components/ui/icon";
import { profileAddress, type ProfileView, type SecretInput } from "../core/connection-profile.ts";
import type { NetworkProtocol } from "../core/connection-profile.ts";
import { problemOf, type Problem } from "./model.ts";
import { secretInputOf, secretProblem, when, type ProfilesActions, type VaultState } from "./profile-actions.ts";
import {
  PROTOCOLS, blankForm, defaultPort, draftOf, formFromProfile, protectionOf, protocolName, targetRows, type FormProblems, type FormState, type FtpTls, type TargetRow,
} from "./profile-model.ts";
import { Btn, Field, Notice, PfModal, ProblemNotice, Segmented } from "./profile-ui.tsx";

const secretLabel = (protocol: NetworkProtocol) => protocol === "s3" ? "Secret access key" : "Пароль";
const loginLabel = (protocol: NetworkProtocol) => protocol === "s3" ? "Access key ID" : "Пользователь";
const secretOf = (form: FormState): SecretInput => secretInputOf(form.protocol, form.secret);

export interface FormProps {
  extensionProtocols?: ExtensionProfileProtocol[];
  mode: "create" | "edit";
  profile?: ProfileView;
  initialProtocol?: NetworkProtocol;
  actions: ProfilesActions;
  /** Called after the profile or its secret changed; the page reloads the list. */
  onChanged(profile: ProfileView): void;
  onVault(state: VaultState): void;
  /** Ask the page to start the check (create: after saving; edit: right away). */
  onTest(profile: ProfileView): void;
  onPin(profile: ProfileView): void;
  close(): void;
}

export function ProfileForm(props: FormProps) {
  const { actions } = props;
  const [saved, setSaved] = useState<ProfileView | undefined>(props.profile);
  const [form, setForm] = useState<FormState>(() => props.profile ? formFromProfile(props.profile) : blankForm(props.initialProtocol ?? "s3"));
  const [problems, setProblems] = useState<FormProblems>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | null>(null);
  const [secretError, setSecretError] = useState<Problem | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [wasReset, setWasReset] = useState(false);
  const [retarget, setRetarget] = useState<{ rows: TargetRow[]; grants: number; plans: number } | null>(null);
  const [wantPin, setWantPin] = useState(false);
  const submitted = useRef(false);
  const editing = saved !== undefined;
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((previous) => ({ ...previous, [key]: value }));
  const isExtension = ExtensionProtocol.safeParse(form.protocol).success;
  const extension = props.extensionProtocols?.find(({ kind }) => kind === form.protocol);
  const address = extension ? extension.address ?? "network" : saved ? profileAddress(saved) : "network";
  const hasNetwork = address === "network";
  const fields = Object.entries(extension?.profileSchema ?? {});
  const hasExtensionSecrets = fields.some(([, field]) => field.type === "secret");
  const hasNewSecret = isExtension ? Object.keys(form.extensionSecrets).length > 0 : form.secret.length > 0;
  const unavailable = isExtension && (!extension || (!!saved?.extensionState && !saved.addressMismatch));
  const consentMissing = (isExtension && hasNetwork && form.extensionTls === "none" && !form.plaintextConsent) || (form.protocol === "ftp" && form.ftpTls === "none" && !form.plaintextConsent)
    || (form.protocol === "smb" && form.encryption === "preferred" && !form.encryptionConsent);
  const secretShown = !editing || !saved.hasSecret || replacing;

  async function writeSecret(profile: ProfileView): Promise<boolean> {
    if (!hasNewSecret) return true;
    try {
      await actions.setSecret(profile.id, isExtension ? { fields: form.extensionSecrets } : secretOf(form), profile.targetGeneration);
      props.onVault("ok");
      setSecretError(null);
      setSaved((previous) => previous && { ...previous, revision: previous.revision + 1, hasSecret: true });
      setForm((previous) => ({ ...previous, secret: "", extensionSecrets: {} }));
      return true;
    } catch (failure) {
      const problem = secretProblem(failure);
      if (problem.code === "auth_failed") props.onVault("unavailable");
      setSecretError(problem);
      return false;
    }
  }

  async function save(confirmedRetarget = false) {
    submitted.current = true;
    if (unavailable) return;
    const extensionConfig = { ...form.extensionConfig };
    for (const [name, field] of fields) {
      if (field.type === "boolean" && field.required !== false && extensionConfig[name] === undefined) extensionConfig[name] = false;
    }
    if (extension && (!profileFields(extension.profileSchema, false).safeParse(extensionConfig).success
      || (hasNewSecret && !profileFields(extension.profileSchema, true).safeParse(form.extensionSecrets).success))) {
      setProblems({ extensionConfig: "Проверьте обязательные поля расширения" });
      return;
    }
    const draft = draftOf({ ...form, extensionConfig }, address);
    if (!draft.ok) { setProblems(draft.problems); return; }
    setProblems({});
    setError(null);
    if (editing && !confirmedRetarget) {
      const rows = targetRows(saved, { ...form, extensionConfig }, address);
      if (rows.some((row) => row.changed)) {
        setBusy(true);
        try {
          const impact = await actions.impact(saved.id);
          setRetarget({ rows, ...impact });
        } catch (failure) {
          setError(problemOf(failure));
        } finally { setBusy(false); }
        return;
      }
    }
    setBusy(true);
    try {
      let profile: ProfileView;
      let retargeted = false;
      if (editing) {
        const result = await actions.update(saved.id, draft.draft, saved.revision);
        profile = result.profile;
        retargeted = result.retargeted;
      } else {
        profile = await actions.create(draft.draft);
      }
      setSaved(profile);
      props.onChanged(profile);
      setRetarget(null);
      if (retargeted) setWasReset(true);
      const stored = await writeSecret(profile);
      if (!stored) return;
      if (retargeted && (!isExtension || hasExtensionSecrets) && !hasNewSecret) return;
      if (wantPin && !form.pin) { props.close(); props.onPin(profile); return; }
      props.close();
    } catch (failure) {
      setRetarget(null);
      setError(problemOf(failure));
    } finally { setBusy(false); }
  }

  const submit = (event: FormEvent) => { event.preventDefault(); if (!busy && !consentMissing && !unavailable) void save(); };
  const when_ = saved?.probe ? when(saved.probe.at) : null;

  return <>
    <PfModal title={editing ? `Подключение ${saved.name}` : "Новое подключение"} icon="Folder" wide busy={busy} close={props.close}
      subtitle={hasNetwork ? "Адрес и настройки хранятся в Commander. Секрет — только в Credential Vault." : undefined}
      footer={<>
        <div className="pf-foot-left">
          {editing && <Btn icon="ArrowReloadHorizontal" disabled={busy || unavailable || !!saved.addressMismatch} kbd="⌘T" onClick={() => props.onTest(saved)}>Проверить подключение</Btn>}
          {consentMissing
            ? <span className="pf-foot-note" data-tone="warn"><Icon name="AlertTriangle" />Отметьте согласие, чтобы сохранить</span>
            : <span className="pf-foot-note">{when_ ? `Проверено ${when_}` : editing ? "Проверка не выполнялась" : "Проверить можно после сохранения"}</span>}
        </div>
        <Btn disabled={busy} kbd="Esc" onClick={props.close}>Отмена</Btn>
        <Btn variant="primary" kbd="↵" disabled={busy || consentMissing || unavailable} onClick={() => void save()}>{wasReset && !hasNewSecret ? "Готово" : "Сохранить"}</Btn>
      </>}>
      <form className="pf-form" onSubmit={submit} onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "t" && editing && !unavailable && !saved.addressMismatch) { event.preventDefault(); props.onTest(saved); }
      }} noValidate>
        <div className="pf-row">
          <Field label="Название" grow hint="Видно вам и в панелях. Агенту имя профиля не передаётся." error={problems.name}>
            {(id, note) => <input id={id} aria-describedby={note} value={form.name} autoFocus onChange={(event) => set("name", event.currentTarget.value)} maxLength={120} />}
          </Field>
          <div className="pf-field">
            <span className="pf-label">Протокол</span>
            {props.extensionProtocols?.length || isExtension ? <select aria-label="Протокол" value={form.protocol} disabled={editing}
              onChange={(event) => {
                const protocol = event.currentTarget.value;
                setForm((previous) => ({ ...blankForm(protocol), name: previous.name, host: previous.host, username: previous.username }));
              }}>
              {PROTOCOLS.map((value) => <option key={value} value={value}>{protocolName[value]}</option>)}
              {props.extensionProtocols?.map(({ kind, title }) => <option key={kind} value={kind}>{title}</option>)}
              {isExtension && !extension && <option value={form.protocol}>{form.protocol}</option>}
            </select> : <Segmented label="Протокол" value={form.protocol} disabled={editing}
              options={PROTOCOLS.map((value) => ({ value, label: protocolName[value] }))}
              onChange={(protocol) => setForm((previous) => ({ ...blankForm(protocol), name: previous.name, host: previous.host, username: previous.username }))} />}
          </div>
        </div>

        {unavailable && <Notice tone="bad" icon="AlertTriangle" title={saved ? protectionOf(saved).text : "Расширение отключено"}>Подключение доступно после включения расширения.</Notice>}
        {saved?.addressMismatch && <Notice tone="warn" icon="AlertTriangle" title="Изменился формат адреса">
          Проверьте поля профиля и сохраните его для новой версии расширения.
        </Notice>}
        {hasNetwork && <section className="pf-section"><h3><Icon name="Folder" />Адресат</h3>
          <div className="pf-row">
            <Field label="Сервер" grow error={problems.host}>{(id, note) => <input id={id} aria-describedby={note} className="pf-mono" value={form.host} onChange={(event) => set("host", event.currentTarget.value)} spellCheck={false} />}</Field>
            <Field label="Порт" error={problems.port}>{(id, note) => <input id={id} aria-describedby={note} className="pf-mono pf-port" inputMode="numeric" value={form.port} onChange={(event) => set("port", event.currentTarget.value)} />}</Field>
          </div>
          {form.protocol === "s3" && <div className="pf-row">
            <Field label="Бакет" grow hint="Имя бакета, без пути." error={problems.bucket}>{(id, note) => <input id={id} aria-describedby={note} className="pf-mono" value={form.bucket} onChange={(event) => set("bucket", event.currentTarget.value)} spellCheck={false} />}</Field>
            <Field label="Регион" grow hint="Для SigV4. Для MinIO — us-east-1." error={problems.region}>{(id, note) => <input id={id} aria-describedby={note} className="pf-mono" value={form.region} onChange={(event) => set("region", event.currentTarget.value)} spellCheck={false} />}</Field>
          </div>}
          {(form.protocol === "webdav" || form.protocol === "ftp") && <Field label="Корень" hint="Каталог, выше которого Commander не поднимется." error={problems.root}>
            {(id, note) => <input id={id} aria-describedby={note} className="pf-mono" value={form.root} onChange={(event) => set("root", event.currentTarget.value)} spellCheck={false} />}</Field>}
          {form.protocol === "smb" && <div className="pf-row">
            <Field label="Share" grow hint="Имя общего ресурса, без пути." error={problems.share}>{(id, note) => <input id={id} aria-describedby={note} className="pf-mono" value={form.share} onChange={(event) => set("share", event.currentTarget.value)} spellCheck={false} />}</Field>
            <Field label="Домен" grow hint="Необязательно. Не секрет: хранится в профиле.">{(id, note) => <input id={id} aria-describedby={note} className="pf-mono" value={form.domain} onChange={(event) => set("domain", event.currentTarget.value)} spellCheck={false} />}</Field>
          </div>}
        </section>}

        {form.protocol === "ftp" && <section className="pf-section"><h3><Icon name="Lock" />Шифрование</h3>
          <Field label="TLS" hint="Явный — порт 21 переходит на TLS командой; неявный — TLS с первого байта, обычно порт 990. Канал данных шифруется так же.">
            {() => <Segmented label="TLS" value={form.ftpTls}
              options={[{ value: "explicit", label: "Явный (STARTTLS)" }, { value: "implicit", label: "Неявный (FTPS)" }, { value: "none", label: "Без шифрования", tone: "bad" }]}
              onChange={(ftpTls: FtpTls) => setForm((previous) => ({
                ...previous, ftpTls, plaintextConsent: ftpTls === "none" ? previous.plaintextConsent : false, pin: ftpTls === "none" ? null : previous.pin,
                port: previous.port === String(defaultPort("ftp", previous.ftpTls)) ? String(defaultPort("ftp", ftpTls)) : previous.port,
              }))} />}
          </Field>
          {form.ftpTls === "none" && <div className="pf-risk">
            <Notice tone="bad" icon="Lock" title="Пароль и файлы пойдут открытым текстом">
              Любой в сети между вами и сервером сможет прочитать логин, пароль и содержимое и подменить данные. Включайте только для сети, которой вы доверяете.
            </Notice>
            <label className="pf-check"><input type="checkbox" checked={form.plaintextConsent} onChange={(event) => set("plaintextConsent", event.currentTarget.checked)} />
              <span><strong>Я понимаю риск и разрешаю передачу без шифрования для этого подключения</strong>
                <small>Согласие ставите только вы, здесь. Агент и CLI от его имени изменить его не могут. Без согласия профиль не сохранится.</small></span></label>
          </div>}
        </section>}

        {form.protocol === "smb" && <section className="pf-section"><h3><Icon name="Lock" />Защита соединения</h3>
          <Field label="Подпись" hint="Обязательна: без подписи Commander не работает с сервером.">{() => <div className="pf-static"><Icon name="Lock" />Подпись SMB3 обязательна. Отключить нельзя.</div>}</Field>
          <Field label="Шифрование">
            {() => <Segmented label="Шифрование" value={form.encryption}
              options={[{ value: "required", label: "Обязательное" }, { value: "preferred", label: "Желательное", tone: "bad" }]}
              onChange={(encryption) => setForm((previous) => ({ ...previous, encryption, encryptionConsent: encryption === "preferred" ? previous.encryptionConsent : false }))} />}
          </Field>
          {form.encryption === "preferred" && <div className="pf-risk">
            <Notice tone="warn" icon="AlertTriangle" title="Шифрование не обязательно">Данные могут идти открыто, а NTLM не доказывает подлинность сервера. Лучше включить «обязательное».</Notice>
            <label className="pf-check"><input type="checkbox" checked={form.encryptionConsent} onChange={(event) => set("encryptionConsent", event.currentTarget.checked)} />
              <span><strong>Я понимаю риск и разрешаю данные без шифрования для этого подключения</strong>
                <small>Согласие ставите только вы. Без согласия профиль не сохранится.</small></span></label>
          </div>}
          <p className="pf-hint">NTLM не удостоверяет сервер до отправки ответа — и при обязательном шифровании. Доверяйте только своей сети.</p>
        </section>}

        {(form.protocol === "s3" || form.protocol === "webdav" || (form.protocol === "ftp" && form.ftpTls !== "none")) && <section className="pf-section"><h3><Icon name="Lock" />Защита соединения</h3>
          {form.protocol !== "ftp" && <div className="pf-static"><Icon name="Lock" /><span><strong>TLS включён всегда.</strong> Отключить проверку сертификата нельзя.</span></div>}
          <Field label="Сертификат сервера" hint="Самоподписанный сертификат принимается только закреплённым отпечатком — его вы подтвердите при первом подключении.">
            {() => <div className="pf-pin-row">
              <Segmented label="Сертификат сервера" value={form.pin || wantPin ? "pin" : "system"}
                options={[{ value: "system", label: "Системные доверенные" }, { value: "pin", label: "Закрепить отпечаток" }]}
                onChange={(value) => { if (value === "system") { set("pin", null); setWantPin(false); } else setWantPin(true); }} />
              {form.pin && <code className="pf-mono pf-pin">{form.pin.sha256.slice(0, 16).toUpperCase().match(/../g)!.join(":")}…</code>}
              {editing && (wantPin || form.pin) && <Btn onClick={() => props.onPin(saved)}>{form.pin ? "Заменить отпечаток…" : "Получить отпечаток…"}</Btn>}
              {!editing && wantPin && <span className="pf-hint">Отпечаток закрепится сразу после сохранения профиля.</span>}
            </div>}
          </Field>
        </section>}

        {isExtension && hasNetwork && <section className="pf-section"><h3><Icon name="Lock" />Защита соединения</h3>
          <Segmented label="TLS" value={form.extensionTls} disabled={unavailable}
            options={[{ value: "required", label: "Обязателен" }, { value: "none", label: "Открытый канал" }]}
            onChange={(tls) => setForm((previous) => ({ ...previous, extensionTls: tls, plaintextConsent: false, pin: tls === "none" ? null : previous.pin }))} />
          {form.extensionTls === "none"
            ? <label className="pf-check"><input type="checkbox" checked={form.plaintextConsent} onChange={(event) => set("plaintextConsent", event.currentTarget.checked)} />Согласен на открытый канал</label>
            : <details className="pf-extension-pin" open={form.pin ? true : undefined}>
              <summary>Закрепить самоподписанный сертификат</summary>
              <Field label="Сертификат (PEM)">{(id) => <textarea id={id} value={form.pin?.certPem ?? ""} onChange={(event) => {
                const certPem = event.currentTarget.value;
                set("pin", certPem ? { certPem, sha256: form.pin?.sha256 ?? "" } : null);
              }} />}</Field>
              {form.pin && <Field label="SHA-256 сертификата" error={problems.pin}>{(id) => <input id={id} value={form.pin?.sha256 ?? ""}
                onChange={(event) => form.pin && set("pin", { ...form.pin, sha256: event.currentTarget.value.trim().toLowerCase() })} />}</Field>}
            </details>}
        </section>}

        {extension && <section className="pf-section"><h3><Icon name="Folder" />{extension.title}</h3>
          {fields.filter(([, field]) => field.type !== "secret").map(([name, field]) => field.type === "boolean"
            ? <label className="pf-check" key={name}><input type="checkbox" checked={form.extensionConfig[name] === true}
              onChange={(event) => set("extensionConfig", { ...form.extensionConfig, [name]: event.currentTarget.checked })} />{field.title ?? name}</label>
            : <Field key={name} label={field.title ?? name}>
              {(id) => <input id={id} type={field.type === "number" ? "number" : "text"} step={field.type === "number" ? "any" : undefined}
                value={String(form.extensionConfig[name] ?? "")} onChange={(event) => {
                  const value = event.currentTarget.value;
                  const config = { ...form.extensionConfig };
                  if (!value) delete config[name];
                  else config[name] = field.type === "number" ? Number(value) : value;
                  set("extensionConfig", config);
                }} />}
            </Field>)}
          {problems.extensionConfig && <p className="pf-hint" role="alert">{problems.extensionConfig}</p>}
        </section>}

        {(hasNetwork || hasExtensionSecrets) && <section className="pf-section"><h3><Icon name="Key" />Доступ</h3>
          <div className="pf-row">
            {hasNetwork && <Field label={loginLabel(form.protocol)} grow hint="Не секрет: в профиле." error={problems.username}>{(id, note) => <input id={id} aria-describedby={note} className="pf-mono" value={form.username} onChange={(event) => set("username", event.currentTarget.value)} spellCheck={false} />}</Field>}
            {isExtension ? (hasExtensionSecrets && (secretShown
              ? fields.filter(([, field]) => field.type === "secret").map(([name, field]) => <Field key={name} label={field.title ?? name} grow>
                {(id) => <input id={id} type="password" autoComplete="off" data-secret="true" value={form.extensionSecrets[name] ?? ""}
                  onChange={(event) => {
                    const secrets = { ...form.extensionSecrets };
                    if (event.currentTarget.value) secrets[name] = event.currentTarget.value;
                    else delete secrets[name];
                    set("extensionSecrets", secrets);
                  }} />}
              </Field>)
              : <Btn onClick={() => setReplacing(true)}>Заменить секрет…</Btn>)) : secretShown
              ? <Field label={secretLabel(form.protocol)} grow hint={form.secret ? `${form.secret.length} символов. Значение скрыто целиком — ни начала, ни конца не показываем.` : "Уходит в Credential Vault, обратно не показывается."}>
                {(id, note) => <input id={id} aria-describedby={note} type="password" autoComplete="off" spellCheck={false} data-secret="true" disabled={busy}
                  placeholder="Вставьте секрет" value={form.secret} onChange={(event) => { set("secret", event.currentTarget.value); setSecretError(null); }} />}
              </Field>
              : <div className="pf-field pf-grow"><span className="pf-label">{secretLabel(form.protocol)}</span>
                <div className="pf-secret-set"><Icon name="Key" /><div><strong>Секрет задан</strong><small>Хранится в Credential Vault. Значение не показывается.</small></div>
                  <Btn onClick={() => setReplacing(true)}>Заменить…</Btn></div></div>}
          </div>
          {wasReset && (!isExtension || hasExtensionSecrets) && !saved?.hasSecret && !hasNewSecret && <Notice tone="warn" icon="Key" title="Секрет сброшен">Адресат профиля изменён. Прежний секрет не будет отправлен на новый адрес — введите его заново.</Notice>}
          {editing && (!isExtension || hasExtensionSecrets) && !saved.hasSecret && !wasReset && !hasNewSecret && <Notice tone="warn" icon="Key" title="Секрет не задан">Без секрета подключиться нельзя. Введите его выше.</Notice>}
          {secretError && <Notice tone="bad" icon="AlertTriangle" title="Секрет не сохранён">{secretError.message}</Notice>}
        </section>}

        {!isExtension && <section className="pf-section"><h3><Icon name="AlertTriangle" />Создание файлов</h3>
          <WriteSection profile={saved} form={form} onConsent={(value) => set("checkWindowConsent", value)} />
        </section>}
        {error && <ProblemNotice problem={error} />}
      </form>
    </PfModal>
    {retarget && saved && <RetargetDialog profile={saved} {...retarget} busy={busy} cancel={() => setRetarget(null)} confirm={() => void save(true)} />}
  </>;
}

function WriteSection({ profile, form, onConsent }: { profile: ProfileView | undefined; form: FormState; onConsent: (value: boolean) => void }) {
  const write = profile?.write;
  const state = write?.state ?? "unverified";
  const windowAllowed = form.protocol === "s3" || form.protocol === "webdav" || form.protocol === "ftp";
  if (state === "atomic" && profile?.probe) {
    return <>
      <Notice tone="ok" icon="Check" title={`Атомарно, подтверждено ${when(profile.probe.at)}`}>Проба доказала, что сервер создаёт файл «только если его нет». Окно проверки для создания не нужно.</Notice>
      {form.protocol === "smb" && <label className="pf-check"><input type="checkbox" checked={form.checkWindowConsent} onChange={(event) => onConsent(event.currentTarget.checked)} />
        <span><strong>Разрешить замену с окном проверки</strong><small>У SMB нет условного переименования: версия цели сверяется отдельным запросом перед заменой, и чужое изменение в этот миг может потеряться. Без разрешения замена существующих файлов отказана. Меняете только вы, агент не может.</small></span></label>}
    </>;
  }
  const title = state === "unverified" ? "Не проверено — запись отказана"
    : state === "stale" ? "Проба устарела — запись отказана до новой проверки"
      : `Проба ${profile?.probe ? when(profile.probe.at) : ""} не подтвердила атомарное создание`;
  return <>
    <Notice tone="warn" icon="AlertTriangle" title={title}>
      {state === "unverified" ? "Пока проба не подтвердила атомарное создание, Commander ничего не создаёт на этом сервере. Нажмите «Проверить подключение»."
        : "Сервер не гарантирует «создать, только если файла нет». По умолчанию запись отказана."}
    </Notice>
    {windowAllowed && <label className="pf-check"><input type="checkbox" checked={form.checkWindowConsent} onChange={(event) => onConsent(event.currentTarget.checked)} />
      <span><strong>Разрешить окно проверки</strong><small>Без разрешения запись отказана. Меняете только вы, агент не может.</small></span></label>}
  </>;
}

export function RetargetDialog({ profile, rows, grants, plans, busy, cancel, confirm }: {
  profile: ProfileView; rows: TargetRow[]; grants: number; plans: number; busy: boolean; cancel: () => void; confirm: () => void;
}) {
  return <PfModal title={`Сменить адресат профиля ${profile.name}?`} icon="AlertTriangle" busy={busy} close={cancel}
    subtitle="Хост, порт, бакет, share или корень — это адресат. Данные доступа привязаны к нему, поэтому новый адресат начинается с чистого листа."
    footer={<>
      <span className="pf-foot-note">Отменить нельзя: секрет и гранты придётся задавать заново.</span>
      <Btn variant="primary" autoFocus kbd="Esc" disabled={busy} onClick={cancel}>Не менять</Btn>
      <Btn variant="danger" disabled={busy} onClick={confirm}>Сменить адрес и сбросить секрет</Btn>
    </>}>
    <h4 className="pf-h4">Что меняется</h4>
    <table className="pf-diff"><thead><tr><th>Поле</th><th>Было</th><th>Станет</th></tr></thead><tbody>
      {rows.map((row) => <tr key={row.field}><th scope="row">{row.label}</th>
        <td className="pf-mono" data-changed={row.changed || undefined}>{row.changed ? <del>{row.was}</del> : row.was}</td>
        <td className="pf-mono" data-changed={row.changed || undefined}>{row.changed ? <ins>{row.now}</ins> : <>{row.now} · не менялся</>}</td></tr>)}
    </tbody></table>
    <h4 className="pf-h4 pf-warn"><Icon name="AlertTriangle" />Это другой адресат — последствия</h4>
    <ul className="pf-conseq">
      <li><Icon name="Key" /><div><strong>Секрет сбросится</strong><p>Прежний секрет не отправится на новый адрес. Введите его заново — до этого подключение невозможно.</p></div></li>
      <li><Icon name="Folder" /><div><strong>Права агентов отзовутся: {grants} {plural(grants, "грант", "гранта", "грантов")}</strong><p>Включая грант «все endpoints» — он перестанет действовать на этот профиль, пока вы не разрешите заново.</p></div></li>
      <li><Icon name="ListTodo" /><div><strong>Подтверждённые планы не запустятся: {plans} {plural(plans, "план", "плана", "планов")}</strong><p>Отказ changed_since_plan — составьте план заново.</p></div></li>
    </ul>
  </PfModal>;
}

export function plural(n: number, one: string, few: string, many: string) {
  const last = n % 10, tail = n % 100;
  return last === 1 && tail !== 11 ? one : last >= 2 && last <= 4 && (tail < 12 || tail > 14) ? few : many;
}
