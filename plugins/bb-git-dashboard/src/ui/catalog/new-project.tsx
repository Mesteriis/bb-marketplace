import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { clonePath } from "../../core/catalog/catalog.ts";
import { homeRelative } from "../../core/short-path.ts";
import type { CiForge } from "../../core/ci-templates/render.ts";
import type { MessageKey } from "../../core/i18n/dictionary.ts";
import { scaffoldCi } from "../../core/scaffolds/ci.ts";
import type { ScaffoldsView } from "../../core/scaffolds/contract.ts";
import { buildScaffold, effectiveValues, hiddenFlags, outputFiles } from "../../core/scaffolds/model.ts";
import { commonParams } from "../../core/scaffolds/common-params.ts";
import { validOwner } from "../../core/scaffolds/repository.ts";
import type { TemplateParam, TemplateValues } from "../../core/templating/engine.ts";
import { CodedError } from "../../core/workspace.ts";
import { message } from "../ci/ci-api.ts";
import { ConfirmDialog } from "../ci/confirm-dialog.tsx";
import { useLanguage, useT } from "../i18n/use-t.tsx";
import type { Scaffold } from "../../core/scaffolds/model.ts";
import { PageHead } from "../shell/page-head.tsx";
import { Icon } from "../system/icon.tsx";
import type { CatalogApi } from "./catalog-api.ts";

type Offered = ScaffoldsView["offered"][number];
type T = ReturnType<typeof useT>;
const forges: [CiForge | "", string][] = [["github", "GitHub"], ["gitlab", "GitLab"], ["gitea", "Gitea"], ["azure", "Azure"], ["", ""]];
const sourceKey = {github: "np.src.github", folder: "np.src.folder"} as const;
/** The common values every scaffold asks for: their labels are the plugin's own, so they are said in the chosen language. */
const commonLabel = (name: string): MessageKey | null => commonParams.some(param => param.name === name) ? ("np.p." + name) as MessageKey : null;
type Created = Awaited<ReturnType<CatalogApi["createScaffold"]>>;

/** A scaffold's own words in the interface language, where its template gives them; English otherwise. */
const own = (scaffold: Scaffold, language: string) => language === "ru" ? scaffold.i18n?.ru : undefined;

function Field({label, children}: {label: string; children: ReactNode}) {
  return <label className="git-np-field"><span>{label}</span>{children}</label>;
}

/** One scaffold parameter: a short list as a segment, a longer one as a select, a flag as a checkbox, else a field. */
function Param({param, value, onChange, t, translated}: {param: TemplateParam; value: string | boolean; onChange(value: string | boolean): void; t: T;
  /** The template's own label in the interface language, when it gives one. */
  translated?: string}) {
  // The common values are labelled in the chosen language by the plugin; a template's own by its labels.
  const key = commonLabel(param.name);
  const label = key ? t(key) : translated ?? param.label;
  if (param.kind === "flag") return <label className="git-np-check"><input type="checkbox" checked={value === true} onChange={event => onChange(event.target.checked)}/>
    <span>{label}</span></label>;
  if (param.kind === "choice" && param.choices.length <= 4) return <div className="git-np-field" role="group" aria-label={label}><span>{label}</span>
    <div className="g-seg">{param.choices.map(choice => <button key={choice} type="button" aria-pressed={String(value) === choice} onClick={() => onChange(choice)}>
      {param.name === "license" && choice === "none" ? t("np.no-license") : choice}</button>)}</div></div>;
  if (param.kind === "choice") return <Field label={label}><select className="g-inp" value={String(value)} onChange={event => onChange(event.target.value)}>
    {param.choices.map(choice => <option key={choice} value={choice}>{choice}</option>)}</select></Field>;
  return <Field label={label}><input className="g-inp" value={String(value)} maxLength={param.kind === "line" ? 200 : 100} onChange={event => onChange(event.target.value)}/></Field>;
}

/**
 * The form of one scaffold in three columns: where the project goes and its values, CI, author and repository; the files
 * as they will be written; the chosen file's text. "Check project…" asks the server for the preview, confirmed in a dialog.
 */
function ScaffoldForm({api, hostId, root, categories, entry, suggested, accounts, onCreated, picker, revision}: {api: CatalogApi; hostId: string; root: string;
  categories: string[]; entry: Offered; suggested: TemplateValues; accounts: ScaffoldsView["accounts"]; onCreated(made: Created): void; picker: ReactNode;
  /** The templates repository's revision shown, which a github: scaffold is made from. */
  revision: string | null}) {
  const t = useT();
  const params = useMemo(() => [...commonParams, ...entry.scaffold.params], [entry]);
  const [values, setValues] = useState<TemplateValues>(() => Object.fromEntries(params.map(param => [param.name, suggested[param.name] ?? param.default])));
  // The form keeps what was ticked; a flag whose requires does not hold is hidden and goes out as off, and comes back as
  // it was when its requirement holds again.
  const effective = useMemo(() => effectiveValues(entry.scaffold, values), [entry, values]);
  const hidden = useMemo(() => new Set(hiddenFlags(entry.scaffold, values)), [entry, values]);
  const [category, setCategory] = useState(categories.includes("") ? "" : categories[0] ?? "");
  const [forge, setForge] = useState<CiForge | "">("github");
  const [author, setAuthor] = useState({name: "", email: ""});
  // A repository on a forge: off unless asked for, private unless public is chosen.
  const [remote, setRemote] = useState({on: false, accountId: accounts[0]?.id ?? "", owner: "", visibility: "private" as "private" | "public"});
  const account = accounts.find(item => item.id === remote.accountId);
  const ownerReady = !remote.on || (account !== undefined && (account.kind !== "azure" || remote.owner.trim() !== "") && validOwner(account.kind, remote.owner.trim() || null));
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [preview, setPreview] = useState<{id: string; lines: string[]; files: {path: string; bytes: number}[]} | null>(null);
  // The same build the server makes, so a value that does not fit shows before anything is sent.
  const built = useMemo(() => {
    try {
      const {files} = buildScaffold(entry.scaffold, effective, suggested, entry.common);
      const made = scaffoldCi(files, entry.scaffold, forge || null, {name: String(effective.name), branch: "main"});
      const ci = made && "text" in made ? made : null;
      const all = outputFiles(files, ci);
      return {ok: true as const, files: all, ci, noCi: made && "reason" in made ? made.reason : null};
    } catch (cause) { return {ok: false as const, problem: cause instanceof CodedError ? t("np.check-values", {detail: cause.detail ?? ""}) : message(cause)}; }
  }, [entry, effective, suggested, forge, t]);
  const destination = clonePath(root, category, String(values.name));
  const authorReady = author.name.trim() !== "" && /^[^\s@<>]+@[^\s@<>]+$/.test(author.email.trim());
  const file = built.ok ? built.files.find(item => item.path === shown) ?? built.files.find(item => item.path === "README.md") ?? built.files[0] : undefined;
  const lines = file ? (file.text.endsWith("\n") ? file.text.slice(0, -1) : file.text).split("\n") : [];
  const set = (name: string) => (value: string | boolean) => setValues(previous => ({...previous, [name]: value}));
  const {language} = useLanguage();
  const words = own(entry.scaffold, language);
  const param = (item: TemplateParam) => <Param key={item.name} translated={words?.labels?.[item.name]} param={item} value={values[item.name] ?? item.default} onChange={set(item.name)} t={t}/>;
  const common = (name: string) => params.find(item => item.name === name);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setPending(true); setError("");
    api.prepareScaffold({hostId, key: entry.key, values: effective, category, ciForge: forge || null, author: {name: author.name.trim(), email: author.email.trim()},
      repository: remote.on && account ? {accountId: account.id, owner: remote.owner.trim() || null, visibility: remote.visibility} : null,
      revision: entry.source === "github" ? revision : null})
      .then(setPreview, failure => setError(message(failure))).finally(() => setPending(false));
  };
  const nameParam = common("name");
  return <div className="git-np">
    <form id="git-np-form" className="git-np-form" aria-label={t("np.form", {title: words?.title ?? entry.scaffold.title})} onSubmit={submit}>
      {picker}
      {(words?.description ?? entry.scaffold.description) && <p className="g-muted git-np-about">{words?.description ?? entry.scaffold.description}</p>}
      <div className="git-np-field" role="group" aria-label={t("np.category")}><span>{t("np.category")}</span>
        <div className="g-seg git-np-wrap">{categories.map(value => <button key={value} type="button" aria-pressed={category === value} onClick={() => setCategory(value)}>
          {value || t("ct.category-root")}</button>)}</div></div>
      {nameParam && <Field label={t("np.folder")}><input className="g-inp" value={String(values.name ?? "")} maxLength={100} onChange={event => set("name")(event.target.value)}/></Field>}
      {entry.scaffold.params.length > 0 && <><h3 className="git-np-group">{t("np.scaffold-params")}</h3>{entry.scaffold.params.filter(item => !hidden.has(item.name)).map(param)}</>}
      <h3 className="git-np-group">{t("np.common")}</h3>
      {commonParams.filter(item => item.name !== "name").map(item => param(params.find(own => own.name === item.name) ?? item))}
      <div className="git-np-field" role="group" aria-label="CI"><span>CI</span>
        <div className="g-seg git-np-wrap">{forges.map(([value, label]) => <button key={value || "none"} type="button" aria-pressed={forge === value} onClick={() => setForge(value)}>
          {value ? label : t("np.no-ci")}</button>)}</div></div>
      <h3 className="git-np-group">{t("np.author")}</h3>
      <div className="git-np-pair">
        <Field label={t("np.author-name")}><input className="g-inp" value={author.name} maxLength={200} onChange={event => setAuthor(previous => ({...previous, name: event.target.value}))}/></Field>
        <Field label={t("np.email")}><input className="g-inp" value={author.email} maxLength={200} type="email" placeholder="name@example.org" onChange={event => setAuthor(previous => ({...previous, email: event.target.value}))}/></Field>
      </div>
      {accounts.length > 0 && <>
        <h3 className="git-np-group">{t("np.repository")}</h3>
        <label className="git-np-check"><input type="checkbox" checked={remote.on} onChange={event => {
          setRemote(previous => ({...previous, on: event.target.checked}));
          // The CI follows the repository's forge.
          if (event.target.checked && account) setForge(account.kind);
        }}/><span>{t("np.repository-on")}</span></label>
        {remote.on && <>
          <Field label={t("np.account")}><select className="g-inp" value={remote.accountId} onChange={event => {
            const next = accounts.find(item => item.id === event.target.value);
            setRemote(previous => ({...previous, accountId: event.target.value}));
            if (next) setForge(next.kind);
          }}>{accounts.map(item => <option key={item.id} value={item.id}>{item.label} ({item.kind})</option>)}</select></Field>
          <div className="git-np-pair">
            <Field label={account?.kind === "azure" ? t("np.azure-project") : t("np.owner", {user: account?.username ?? "—"})}>
              <input className="g-inp" value={remote.owner} maxLength={255} placeholder={t(account?.kind === "gitlab" ? "np.owner-gitlab" : account?.kind === "azure" ? "np.azure-placeholder" : "np.owner-placeholder")}
                onChange={event => setRemote(previous => ({...previous, owner: event.target.value}))}/></Field>
            <div className="git-np-field" role="group" aria-label={t("np.visibility")}><span>{account?.kind === "azure" ? t("np.visibility-azure") : t("np.visibility")}</span>
              <div className="g-seg">{(["private", "public"] as const).map(value => <button key={value} type="button" aria-pressed={remote.visibility === value}
                onClick={() => setRemote(previous => ({...previous, visibility: value}))}>{t(value === "private" ? "np.private" : "np.public")}</button>)}</div></div>
          </div>
          {remote.visibility === "public" && <div className="g-banner bad git-np-note" role="alert">{t("np.public-warning")}</div>}
          {!ownerReady && <p className="g-muted">{account?.kind === "azure" ? t("np.owner-azure") : t("np.owner-hint")}</p>}
        </>}
      </>}
    </form>
    <section className="git-np-files" aria-labelledby="git-np-files-title">
      <h3 id="git-np-files-title" className="git-np-group">{t("np.files")} <span className="g-num g-muted">{built.ok ? built.files.length : ""}</span></h3>
      {!built.ok ? <div className="g-banner bad git-np-note" role="alert">{built.problem}</div>
        : <ul aria-label={t("np.files")}>{built.files.map(item => {
          const slash = item.path.lastIndexOf("/");
          return <li key={item.path}><button type="button" aria-pressed={file?.path === item.path} onClick={() => setShown(item.path)}>
            <Icon name="File" small/><span className="git-np-path"><span className="g-muted">{item.path.slice(0, slash + 1)}</span>{item.path.slice(slash + 1)}</span></button></li>;
        })}</ul>}
      {built.ok && built.noCi && <div className="g-banner warn git-np-note" role="status">{t("np.no-ci-reason", {reason: built.noCi})}</div>}
    </section>
    <section className="git-np-content" aria-labelledby="git-np-content-title">
      <div className="git-np-content-head"><h3 id="git-np-content-title" className="git-np-group">{t("np.content")} <span className="g-mono">{file?.path ?? ""}</span></h3>
        {file && <span className="g-muted">{t("np.lines", {n: lines.length})}</span>}</div>
      {file && <pre className="git-np-code" aria-label={t("np.content-of", {path: file.path})}>{file.text ? lines.map((line, index) =>
        <span key={index} className="git-np-line"><span className="git-np-number" aria-hidden="true">{index + 1}</span>{line + "\n"}</span>) : t("np.empty-file")}</pre>}
      <div className="git-np-foot">
        <p className="git-np-where"><Icon name="Folder" small/>{destination
          ? <span title={destination}>{t("ct.will-create")} <span className="g-mono">{homeRelative(destination)}</span>{t("np.where-tail")}</span>
          : <span className="g-warn">{t("ct.bad-name")}</span>}</p>
        {error && <div className="g-banner bad git-np-note" role="alert">{error}</div>}
        <div className="git-np-submit"><span className="g-muted">{t("np.again")}</span>
          <button type="submit" form="git-np-form" className="g-btn pri" disabled={pending || !built.ok || !destination || !authorReady || !ownerReady}
            title={!authorReady ? t("np.author-needed") : undefined}>{pending ? t("ct.working") : t("np.check")}</button></div>
      </div>
    </section>
    {preview && <ConfirmDialog title={t("np.create", {name: String(values.name)})} lines={preview.lines} onClose={() => setPreview(null)}
      onConfirm={async () => {
        // The preview is spent once Confirm runs: whatever happens, the dialog closes and the form says why.
        try { onCreated(await api.createScaffold(preview.id)); }
        catch (cause) { setError(message(cause)); }
      }}>
      <details><summary>{t("np.files-n", {n: preview.files.length})}</summary>
        <ul className="git-ci-lines">{preview.files.map(item => <li key={item.path} className="g-mono">{item.path} · {item.bytes} B</li>)}</ul></details>
    </ConfirmDialog>}
  </div>;
}

/** Where the templates come from: the repository's revision held, when GitHub last answered, and Refresh. */
function Templates({state, refreshing, onRefresh}: {state: ScaffoldsView["templates"]; refreshing: boolean; onRefresh(): void}) {
  const t = useT();
  const {language} = useLanguage();
  const when = (at: string) => new Date(at).toLocaleString(language, {dateStyle: "medium", timeStyle: "short"});
  const revision = state.revision;
  return <>
    <div className="git-np-templates" role="status" aria-label={t("np.templates")}>
      <span className="g-muted">{t("np.templates")}</span>
      {revision ? <span className="g-mono" title={revision.sha}>{t("np.templates-at", {repository: state.repository, sha: revision.sha.slice(0, 7),
        when: revision.committedAt ? when(revision.committedAt) : "—"})}</span> : <span>{state.repository} · {t("np.templates-never")}</span>}
      {state.checkedAt && <span className="g-muted">· {t("np.templates-checked", {when: when(state.checkedAt)})}</span>}
      <button type="button" className="g-btn sm" onClick={onRefresh} disabled={refreshing}><Icon name="RefreshCw" small/>
        {refreshing ? t("np.templates-refreshing") : t("np.templates-refresh")}</button>
    </div>
    {state.error && revision && <div className="g-banner warn git-np-note" role="alert">{t("np.templates-stale", {detail: state.error.detail})}</div>}
    {state.error && !revision && <div className="g-banner bad git-np-note" role="alert">{t("np.templates-none", {repository: state.repository, detail: state.error.detail})}</div>}
  </>;
}

/** New project: a scaffold, made into a folder of the projects folder with git init and a first commit, after a preview. */
export function NewProject({api, hostId, root, categories, onClose, onCreated}: {api: CatalogApi; hostId: string; root: string;
  categories: string[]; onClose(): void; onCreated(made: Created): void}) {
  const t = useT();
  const {language} = useLanguage();
  const [view, setView] = useState<ScaffoldsView | null>(null);
  const [error, setError] = useState("");
  const [key, setKey] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    let live = true;
    api.scaffolds(hostId).then(result => { if (live) { setView(result); setKey(result.offered[0]?.key ?? ""); } }, failure => { if (live) setError(message(failure)); });
    return () => { live = false; };
  }, [api, hostId]);
  // A new revision may drop the chosen template: the first one is chosen then.
  const refresh = () => {
    setRefreshing(true); setError("");
    api.refreshScaffolds(hostId).then(result => { setView(result); setKey(previous => result.offered.some(item => item.key === previous) ? previous : result.offered[0]?.key ?? ""); },
      failure => setError(message(failure))).finally(() => setRefreshing(false));
  };
  const entry = view?.offered.find(item => item.key === key);
  const picker = view && <Field label={t("np.scaffold")}><span className="git-np-pick">
    <select className="g-inp" value={key} onChange={event => setKey(event.target.value)}>
      {view.offered.map(item => <option key={item.key} value={item.key}>{own(item.scaffold, language)?.title ?? item.scaffold.title}</option>)}</select>
    {entry && <span className="g-chip line">{t(sourceKey[entry.source])}</span>}</span></Field>;
  return <div className="g-page git-new-project" role="region" aria-label={t("np.title")}>
    <nav className="git-ci-path git-np-crumbs" aria-label={t("np.path")}>
      <button type="button" className="g-btn ghost sm" onClick={onClose}>{t("section.catalog")}</button>
      <Icon name="ChevronRight" small/><span className="g-muted">{t("np.title")}</span>
    </nav>
    <PageHead title={t("np.title")} sub={t("np.sub")} actions={<button type="button" className="g-btn" onClick={onClose}><Icon name="ArrowLeft" small/>{t("np.back")}</button>}/>
    {!view && !error && <p className="g-state-page" role="status">{t("np.loading")}</p>}
    {error && <div className="g-banner bad" role="alert">{error}</div>}
    {view && view.rejected.length > 0 && <details className="g-banner warn git-np-rejected"><summary>{t("np.rejected", {n: view.rejected.length})}</summary>
      <ul>{view.rejected.map(item => <li key={item.source + item.name}><strong>{item.name}</strong> ({t(sourceKey[item.source])}): {item.issues.join(" ")}</li>)}</ul></details>}
    {view && <Templates state={view.templates} refreshing={refreshing} onRefresh={refresh}/>}
    {view && !view.offered.length && !(view.templates.error && !view.templates.revision) && <p className="g-state-page">{t("np.none")}</p>}
    {view && entry && <ScaffoldForm key={entry.key + "@" + (view.templates.revision?.sha ?? "")} revision={view.templates.revision?.sha ?? null} api={api} hostId={hostId} root={root} categories={categories} entry={entry} suggested={view.suggested}
      accounts={view.accounts} onCreated={onCreated} picker={picker}/>}
  </div>;
}
