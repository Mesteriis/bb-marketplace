import { useEffect, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { profileMachine, type ProfileView } from "../core/connection-profile.ts";
import type { ProfileTestOutput, TlsCandidate } from "../core/wire/rpc.ts";
import { problemOf, type Problem } from "./model.ts";
import { secretInputOf, secretProblem, when, type ProfilesActions, type VaultState } from "./profile-actions.ts";
import { draftOf, formFromProfile, protocolName } from "./profile-model.ts";
import { Btn, Field, Notice, PfModal, ProblemNotice, Tag } from "./profile-ui.tsx";

type Result = Extract<ProfileTestOutput, { kind: "result" }>;
/** A step the server could not confirm is a warning, not a failure: it only means a capability stays off. */
const stepText: Record<string, (ok: boolean) => [string, string]> = {
  connect: (ok) => [ok ? "Провайдер ответил" : "Провайдер не ответил", ""],
  create: (ok) => ok ? ["Файл создан и прочитан", "содержимое совпало"] : ["Файл не создан или не совпал", "проверка записи не прошла"],
  put_if_absent: (ok) => ok ? ["Создание «только если нет»", "условная запись проверена"]
    : ["Создание «только если нет» — не подтверждено", "запись отказана; разрешить окно проверки можно в профиле — флажок «Создание файлов»"],
  replace: (ok) => ok ? ["Файл заменён по версии", "версия цели доказана"] : ["Замена по версии — не подтверждена", "атомарная замена не объявляется"],
  cleanup: (ok) => ok ? ["Пробный файл удалён", "в корне пробы ничего не осталось"] : ["Пробный файл не удалён", "он остался на сервере — удалите его вручную"],
  put_replace: (ok) => ok ? ["PutObject: замена по версии", "устаревшая версия отклонена, свежая принята"] : ["PutObject: замена по версии — не подтверждена", "сервер не соблюдает условие"],
  complete_create: (ok) => ok ? ["CompleteMultipartUpload: «только если нет»", "условие соблюдено"] : ["CompleteMultipartUpload: «только если нет» — не подтверждено", "сервер не соблюдает условие"],
  complete_replace: (ok) => ok ? ["CompleteMultipartUpload: замена по версии", "устаревшая версия отклонена, свежая принята"] : ["CompleteMultipartUpload: замена по версии — не подтверждена", "сервер не соблюдает условие"],
  delete_conditional: (ok) => ok ? ["Удаление по версии", "устаревшая версия отклонена"] : ["Удаление по версии — не подтверждено", "удаление остаётся с окном проверки"],
  versions_left: () => ["Версии пробного объекта остались", "в бакете включено версионирование: Commander историю бакета не трогает"],
  keeps_time: (ok) => ok ? ["Время файла сохраняется", "копия получит время оригинала"] : ["Время файла не сохраняется", "копия получит время записи; сверка по времени будет «неизвестно»"],
  keeps_time_parts: (ok) => ok ? ["Время файла сохраняется и при загрузке по частям", ""] : ["Время файла при загрузке по частям не сохраняется", "большие файлы получат время записи"],
  put_create: (ok) => ok ? ["PutObject: «только если нет»", "условие соблюдено"] : ["PutObject: «только если нет» — не подтверждено", "сервер не соблюдает условие"],
  versioning: () => ["Версионирование бакета прочитано", ""],
  tls: () => ["Сертификат сервера", "отпечаток получен до отправки секрета"],
};

/** The probe writes one object, so the owner first sees which one, then confirms; the result is stored in the profile. */
export function ProbeDialog(props: {
  profile: ProfileView; actions: ProfilesActions; close: () => void; onChanged: (profile: ProfileView) => void;
  onVault: (state: VaultState) => void; onPin: (profile: ProfileView, candidate: TlsCandidate) => void; onOpenProfile: (profile: ProfileView) => void;
}) {
  const { profile, actions } = props;
  const [phase, setPhase] = useState<{ kind: "loading" } | { kind: "confirm"; path: string; token: string } | { kind: "running" } | { kind: "result"; result: Result } | { kind: "failed"; problem: Problem }>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    actions.test(profile.id, profile.targetGeneration).then((reply) => {
      if (!live) return;
      if (reply.kind === "confirm") setPhase({ kind: "confirm", path: reply.probePath, token: reply.token });
      else {
        // A check that writes no trial object has nothing to confirm: it already ran.
        props.onVault("ok");
        props.onChanged(reply.profile);
        setPhase({ kind: "result", result: reply });
      }
    }, (failure) => { if (live) setPhase({ kind: "failed", problem: problemOf(failure) }); });
    return () => { live = false; };
  }, [actions, profile.id]);
  const root = "config" in profile ? "/" : profile.protocol === "s3" ? profile.bucket : profile.protocol === "smb" ? profile.share : profile.root;

  async function run(path: string, token: string) {
    setPhase({ kind: "running" });
    try {
      const reply = await actions.test(profile.id, profile.targetGeneration, { probePath: path, token });
      if (reply.kind !== "result") throw new Error("Unexpected reply");
      props.onVault("ok");
      props.onChanged(reply.profile);
      setPhase({ kind: "result", result: reply });
    } catch (failure) {
      const problem = secretProblem(failure);
      if (problem.code === "auth_failed") props.onVault("unavailable");
      setPhase({ kind: "failed", problem });
    }
  }

  if (phase.kind === "result") return <ProbeResultDialog result={phase.result} profile={profile} close={props.close} onPin={props.onPin} onOpenProfile={props.onOpenProfile} />;
  const confirm = phase.kind === "confirm" ? phase : null;
  return <PfModal title={`Проверить подключение ${profile.name}?`} icon="ArrowReloadHorizontal" busy={phase.kind === "running"} close={props.close}
    subtitle="Проверка делает пробную запись на сервере — иначе возможности не доказать."
    footer={<>
      <span className="pf-foot-note">Результат и дату проверки сохраним в профиле.</span>
      <Btn kbd="Esc" disabled={phase.kind === "running"} onClick={props.close}>Отмена</Btn>
      <Btn variant="primary" kbd="↵" disabled={!confirm} onClick={() => confirm && void run(confirm.path, confirm.token)}>{phase.kind === "running" ? "Проверяю…" : "Проверить и записать пробу"}</Btn>
    </>}>
    {phase.kind === "failed" && <ProblemNotice problem={phase.problem} />}
    {phase.kind === "loading" && <p className="pf-hint">Готовлю путь пробы…</p>}
    {(confirm || phase.kind === "running") && <>
      <section className="pf-card"><h4 className="pf-h4"><Icon name="Edit" />Что будет записано</h4>
        <dl className="pf-dl"><dt>Путь пробы</dt><dd className="pf-mono">{root} / {confirm?.path ?? "…"}</dd>
          <dt>Размер</dt><dd>1 КБ, случайное содержимое</dd>
          <dt>Шаги</dt><dd>создать → прочитать и сверить → заменить → удалить; по ходу определяются возможности</dd></dl></section>
      {profile.protocol === "s3" && <Notice tone="warn" icon="AlertTriangle" title="Бакет с версионированием оставит следы">
        Если в бакете включены версии, удаление пробного файла оставит старую версию и маркер удаления — они займут место, пока их не уберёт правило жизненного цикла. Commander не может их стереть сам.</Notice>}
      <Notice tone="info" icon="Lock" title="Секрет и TLS проверяются до записи">Отпечаток сверяется до отправки секрета. Пробная запись идёт только внутри пути пробы; другие объекты не трогаются.</Notice>
    </>}
  </PfModal>;
}

function ProbeResultDialog({ result, profile, close, onPin, onOpenProfile }: {
  result: Result; profile: ProfileView; close: () => void; onPin: (profile: ProfileView, candidate: TlsCandidate) => void; onOpenProfile: (profile: ProfileView) => void;
}) {
  const view = result.profile;
  const unconfirmed = view.write.state === "unconfirmed" || view.write.state === "unverified";
  const candidate = result.tls;
  return <PfModal title={`Проверка завершена · ${view.name}`} icon="Check" wide close={close}
    subtitle={view.probe ? `${when(view.probe.at)} · ${result.cleanup === "removed" ? "пробная запись удалена" : result.cleanup === "left" ? "пробный объект остался" : "записи не было"}` : "Сервер ничего не подтвердил"}
    footer={<>
      <Btn onClick={() => onOpenProfile(view)}>Открыть профиль</Btn>
      <Btn variant="primary" kbd="Esc" onClick={close}>Закрыть</Btn>
    </>}>
    {result.cleanup === "left" && <Notice tone="bad" icon="AlertTriangle" title="Пробный объект остался на сервере">Commander не смог доказать, что объект {view.probePath ?? ""} его собственный, и не стал его удалять. Удалите объект вручную.</Notice>}
    {result.cleanup !== "left" && !view.probe && (candidate
      ? <Notice tone="info" icon="Lock" title="Получен сертификат сервера">Пробная запись не выполнялась: сначала сверьте и закрепите отпечаток.</Notice>
      : <Notice tone="bad" icon="AlertTriangle" title="Сервер ничего не подтвердил">Проверка не дала результата; профиль не изменён.</Notice>)}
    {result.cleanup !== "left" && view.probe && unconfirmed && !("config" in view) && <Notice tone="warn" icon="AlertTriangle" title="Проверка прошла с оговоркой">Создавать новые файлы нельзя: проба не подтвердила атомарное «создать, если нет», а окно проверки владелец не разрешал.</Notice>}
    <section className="pf-card"><h4 className="pf-h4">{"config" in view ? "Проверка" : "Пробная запись"} · {"host" in view ? view.host : view.name}</h4>
      <ul className="pf-steps">{result.steps.map((step) => {
        const [title, note] = stepText[step.id]?.(step.ok) ?? [step.id, ""];
        return <li key={step.id} data-ok={step.ok}><Icon name={step.ok ? "Check" : "AlertTriangle"} /><div><strong>{title}</strong>{note && <small>{note}</small>}</div></li>;
      })}</ul></section>
    {view.probe && <dl className="pf-dl"><dt>Создание «только если нет»</dt><dd>{view.probe.atomicCreate ? "подтверждено" : "не подтверждено"}</dd>
      <dt>Замена по версии</dt><dd>{view.probe.atomicReplace ? "подтверждена" : "не подтверждена"}</dd>
      <dt>Дата проверки</dt><dd>{when(view.probe.at)} · записано в профиль</dd></dl>}
    {view.protocol === "s3" && view.probe && <Notice tone="info" icon="Info" title="Совет: правило жизненного цикла бакета">Включите в бакете правило AbortIncompleteMultipartUpload (например, через 1 день). Если связь оборвётся посреди загрузки большого файла, Commander после перезапуска не найдёт брошенную загрузку: правило уберёт её за вас.</Notice>}
    {candidate && <Btn icon="Hash" onClick={() => onPin(view, candidate)}>Показать сертификат сервера…</Btn>}
  </PfModal>;
}

const colon = (hex: string) => hex.toUpperCase().match(/../g)!.join(":");
/** 32 bytes as four rows of eight. */
const rowsOf = (hex: string) => [0, 1, 2, 3].map((row) => hex.toUpperCase().match(/../g)!.slice(row * 8, row * 8 + 8));
const normalize = (text: string) => text.replaceAll(/[\s:]/g, "").toLowerCase();

/** Pin a self-signed certificate (first time), or replace a pinned one that changed. Only the owner, only by hand. */
export function TlsPinDialog({ profile, candidate, actions, close, onChanged }: {
  profile: ProfileView; candidate: TlsCandidate; actions: ProfilesActions; close: () => void; onChanged: (profile: ProfileView) => void;
}) {
  const pinned = "tlsPin" in profile ? profile.tlsPin : null;
  const changed = pinned !== null && pinned.sha256 !== candidate.sha256;
  const [typed, setTyped] = useState("");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const mismatch = typed.trim() !== "" && normalize(typed) !== candidate.sha256;
  const match = typed.trim() !== "" && !mismatch;
  const allowed = candidate.selfSigned && !mismatch && (!changed || checked);

  async function pin() {
    setBusy(true);
    try {
      const draft = draftOf({ ...formFromProfile(profile), pin: { sha256: candidate.sha256, certPem: candidate.certPem } });
      if (!draft.ok) throw new Error("invalid");
      const { profile: next } = await actions.update(profile.id, draft.draft, profile.revision);
      onChanged(next);
      close();
    } catch (failure) {
      setProblem(problemOf(failure));
      setBusy(false);
    }
  }

  if (changed) return <PfModal title="Сертификат сервера изменился" icon="Lock" wide busy={busy} close={close} subtitle={`${profile.name} · ${profileMachine(profile)}`}
    footer={<><span className="pf-foot-note">Код: <code>tls_rejected</code></span><Btn variant="primary" kbd="Esc" onClick={close}>Закрыть</Btn></>}>
    <Notice tone="bad" icon="Lock" title="Подключение отклонено — пароль не отправлялся">Сертификат сервера не совпал с закреплённым отпечатком. Проверка идёт до логина, поэтому учётные данные остались у вас. Задания по этому подключению остановлены.</Notice>
    <div className="pf-compare">
      <section className="pf-card"><h4 className="pf-h4">Закреплён (лист) <Tag tone="ok">доверенный</Tag></h4>
        <Fingerprint hex={pinned.sha256} other={candidate.sha256} /></section>
      <section className="pf-card"><h4 className="pf-h4">Предъявлен сейчас (лист) <Tag tone="bad">не совпал</Tag></h4>
        <Fingerprint hex={candidate.sha256} other={pinned.sha256} /></section>
    </div>
    <p className="pf-hint"><Icon name="AlertTriangle" /> Так бывает при законном перевыпуске сертификата, замене сервера или подмене на пути. Сначала узнайте у администратора, какой отпечаток правильный.</p>
    <section className="pf-section"><h3><Icon name="Hash" />Закрепить новый отпечаток</h3>
      <p className="pf-hint">Только владелец и только вручную. После замены прежний отпечаток перестанет работать.</p>
      <label className="pf-check"><input type="checkbox" checked={checked} onChange={(event) => setChecked(event.currentTarget.checked)} /><span><strong>Я сверил новый отпечаток с администратором сервера</strong></span></label>
      {problem && <ProblemNotice problem={problem} />}
      <Btn variant="danger" disabled={!allowed || busy} onClick={() => void pin()}>Закрепить новый отпечаток</Btn></section>
  </PfModal>;

  return <PfModal title="Закрепить сертификат сервера?" icon="Hash" wide busy={busy} close={close}
    subtitle={`Первое подключение к ${profile.name}: сервер предъявил сертификат, которому нет доверия по умолчанию.`}
    footer={<>
      <span className="pf-foot-note">Позже отпечаток меняет только владелец. Если сертификат изменится — отказ <code>tls_rejected</code>, до пароля дело не дойдёт.</span>
      <Btn kbd="Esc" disabled={busy} onClick={close}>Отмена</Btn>
      <Btn variant="primary" kbd="↵" disabled={!allowed || busy} onClick={() => void pin()}>Закрепить</Btn>
    </>}>
    <Notice tone="ok" icon="Lock" title="Учётные данные ещё не отправлялись">Отпечаток проверяется до логина: пароль уйдёт на сервер только после вашего подтверждения.</Notice>
    <section className="pf-card"><dl className="pf-dl">
      <dt>Адрес</dt><dd className="pf-mono">{profileMachine(profile)} · {profile.name}</dd>
      <dt>Тема</dt><dd className="pf-mono">{candidate.subject}</dd>
      <dt>Действует до</dt><dd className="pf-mono">{candidate.notAfter}</dd>
      <dt>Тип</dt><dd>{candidate.selfSigned ? <Tag tone="warn" icon="AlertTriangle">самоподписанный</Tag> : <Tag tone="bad">выдан центром сертификации</Tag>}</dd>
      <dt>SHA-256 листа</dt><dd><Fingerprint hex={candidate.sha256} /></dd></dl></section>
    {!candidate.selfSigned && <Notice tone="bad" icon="AlertTriangle" title="Закрепить можно только самоподписанный сертификат">Сертификат выдан центром сертификации: закрепление таких сертификатов не поддерживается. Используйте системное хранилище доверенных.</Notice>}
    <Field label="Сверить с отпечатком от администратора (необязательно)" error={mismatch ? "Не совпало с предъявленным отпечатком" : undefined}
      hint={match ? "Совпало." : "Закрепляется сертификат самого сервера (лист), а не центр сертификации — так же для FTPS. Без сверки закрепляйте только в сети, которой доверяете."}>
      {(id, note) => <input id={id} aria-describedby={note} className="pf-mono" autoFocus value={typed} onChange={(event) => setTyped(event.currentTarget.value)} spellCheck={false}
        placeholder="Вставьте отпечаток SHA-256 — сравним по байтам" />}
    </Field>
    {problem && <ProblemNotice problem={problem} />}
  </PfModal>;
}

function Fingerprint({ hex, other }: { hex: string; other?: string }) {
  const own = rowsOf(hex);
  const against = other ? rowsOf(other) : null;
  return <div className="pf-fp pf-mono" role="img" aria-label={colon(hex)}>{own.map((bytes, row) => <div key={row}>{bytes.map((byte, index) =>
    <span key={index} data-diff={against && against[row][index] !== byte ? true : undefined}>{byte}{index < 7 ? ":" : ""}</span>)}</div>)}</div>;
}

/** The secret field alone: replace the secret of a profile that has one, or enter it for the first time. */
export function SecretDialog({ profile, actions, close, onChanged, onVault }: {
  profile: ProfileView; actions: ProfilesActions; close: () => void; onChanged: () => void; onVault: (state: VaultState) => void;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const label = profile.protocol === "s3" ? "Secret access key" : "Пароль";
  async function save() {
    if (!value) return;
    setBusy(true);
    setProblem(null);
    try {
      await actions.setSecret(profile.id, secretInputOf(profile.protocol, value), profile.targetGeneration);
      setValue("");
      onVault("ok");
      onChanged();
      close();
    } catch (failure) {
      const next = secretProblem(failure);
      if (next.code === "auth_failed") onVault("unavailable");
      setProblem(next);
      setBusy(false);
    }
  }
  return <PfModal title={profile.hasSecret ? "Заменить секрет" : "Ввести секрет"} icon="Key" busy={busy} close={close}
    subtitle={`${profile.name} · ${protocolName[profile.protocol]}`}
    footer={<>
      <Btn disabled={!value || busy} onClick={() => { setValue(""); setProblem(null); }}>Очистить</Btn>
      <Btn kbd="Esc" disabled={busy} onClick={close}>Отмена</Btn>
      <Btn variant="primary" kbd="↵" disabled={!value || busy} onClick={() => void save()}>{busy ? "Передаю в Credential Vault…" : problem ? "Повторить" : "Сохранить секрет"}</Btn>
    </>}>
    <form className="pf-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <Field label={label} hint={value ? `${value.length} символов. Значение скрыто целиком — ни начала, ни конца не показываем. Сверьте длину и сохраните.` : "Уходит в Credential Vault и больше не показывается. Не попадает в базу Commander, логи, задания и ответы агенту."}>
        {(id, note) => <input id={id} aria-describedby={note} type="password" autoComplete="off" spellCheck={false} autoFocus data-secret="true" disabled={busy}
          placeholder="Вставьте секрет" value={value} onChange={(event) => { setValue(event.currentTarget.value); setProblem(null); }} />}
      </Field>
      {problem && <Notice tone="bad" icon="AlertTriangle" title="Секрет не сохранён">{problem.message}</Notice>}
    </form>
  </PfModal>;
}

/** Closing a probe mark is the owner's word that the object was removed by hand; Commander cannot check it. */
export function ResolveProbeDialog({ profile, path, actions, close, onResolved }: { profile: ProfileView; path: string; actions: ProfilesActions; close: () => void; onResolved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  return <PfModal title="Пробный объект убран вручную?" icon="Trash2" busy={busy} close={close} subtitle={`${profile.name} · ${path}`}
    footer={<>
      <Btn variant="primary" autoFocus kbd="Esc" disabled={busy} onClick={close}>Не отмечать</Btn>
      <Btn variant="danger" disabled={busy} onClick={() => {
        setBusy(true);
        actions.resolveProbe(profile.id, path).then(() => { onResolved(); close(); }, (failure) => { setProblem(problemOf(failure)); setBusy(false); });
      }}>Убрано вручную</Btn>
    </>}>
    <Notice tone="warn" icon="AlertTriangle" title="Commander не проверяет это сам">Отметьте объект только после того, как удалили его на сервере. Пока метки не закрыты, новые проверки профиля могут быть отклонены.</Notice>
    {problem && <ProblemNotice problem={problem} />}
  </PfModal>;
}

export function RemoveDialog({ profile, actions, close, onRemoved }: { profile: ProfileView; actions: ProfilesActions; close: () => void; onRemoved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  return <PfModal title={`Удалить подключение ${profile.name}?`} icon="Trash2" busy={busy} close={close}
    subtitle="Профиль исчезнет из списка и из выбора endpoint."
    footer={<>
      <Btn variant="primary" autoFocus kbd="Esc" disabled={busy} onClick={close}>Не удалять</Btn>
      <Btn variant="danger" disabled={busy} onClick={() => {
        setBusy(true);
        actions.remove(profile.id).then(() => { onRemoved(); close(); }, (failure) => { setProblem(problemOf(failure)); setBusy(false); });
      }}>Удалить</Btn>
    </>}>
    <ul className="pf-conseq">
      <li><Icon name="Key" /><div><strong>Секрет будет удалён из Credential Vault</strong><p>Если Vault сейчас недоступен, удаление повторится при следующем запуске.</p></div></li>
      <li><Icon name="Folder" /><div><strong>Права агентов на профиль отзываются</strong></div></li>
      <li><Icon name="ListTodo" /><div><strong>Задания в очереди завершатся отказом not_found</strong></div></li>
    </ul>
    {problem && <ProblemNotice problem={problem} />}
  </PfModal>;
}
