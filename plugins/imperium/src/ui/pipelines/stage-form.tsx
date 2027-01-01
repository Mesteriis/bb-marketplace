import { DEFAULT_CHANGE_BUDGET } from "../../core/domain/card-scope.ts";
import { quality as q } from "../i18n/ru/quality.ts";
import { QualityForm } from "./quality-form.tsx";
import { toggleQuality } from "./quality.ts";
import type { Issue } from "./issue.ts";
import { editor as t, kinds, modes } from "../i18n/ru/pipeline.ts";
import type { Stage, Role, Model } from "../pipeline/port.ts";
import { emptyRole } from "./definition.ts";

export type Options = { roles: readonly { roleId: string; name: string }[]; models: readonly Model[] };
export function Count({
  error,
  title,
  value,
  min = 1,
  max,
  set,
}: {
  error?: string;
  title: string;
  value: number;
  min?: number;
  max: number;
  set: (n: number) => void;
}) {
  return (
    <label>
      {title}
      {error && <span role="alert">{error}</span>}
      <input type="number" min={min} max={max} value={Number.isNaN(value) ? "" : value} onChange={(e) => set(e.target.valueAsNumber)} />
    </label>
  );
}
function Assign({ options, role, edit, remove, errors }: { errors: Issue[]; options: Options; role: Role; edit: (r: Role) => void; remove?: () => void }) {
  const { roles, models } = options;
  const idx = models.findIndex((m) => m.providerId === role.model.providerId && m.modelId === role.model.modelId);
  const previous = role.model.modelId ? `${role.model.providerId} · ${role.model.modelId}` : t.select;
  return (
    <div className="ip-assign">
      <label>
        {t.role}
        {errors.filter(e => !e.field.includes("model")).map((e,i) => <span role="alert" key={i}>{e.text}</span>)}
        <select
          value={role.roleId}
          onChange={(e) => edit({ ...role, roleId: e.target.value, roleTitle: e.target.selectedOptions[0].text })}
        >
          <option value="" disabled>
            {t.select}
          </option>
          {!roles.some((r) => r.roleId === role.roleId) && role.roleId && (
            <option value={role.roleId} disabled>
              {role.roleTitle}
            </option>
          )}
          {roles.map((r) => (
            <option key={r.roleId} value={r.roleId}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t.model}
        {role.needsModel && idx === -1 && <span role="status">{t.chooseModel}</span>}
        {errors.filter(e => e.field.includes("model")).map((e,i) => <span role="alert" key={i}>{e.text}</span>)}
        <select value={idx} onChange={(e) => edit({ ...role, model: models[Number(e.target.value)], needsModel: false })}>
          <option value={-1} disabled>
            {previous}
          </option>
          {models.map((m, i) => (
            <option key={i} value={i}>
              {m.providerId} · {m.modelId}
            </option>
          ))}
        </select>
      </label>
      {remove && <button onClick={remove}>{t.removeRole}</button>}
    </div>
  );
}

function LiveSettings({ live, options, issues, set, suggested }: {
  live: Stage["live"]; options: Options; issues: Issue[]; set: (live: Stage["live"]) => void; suggested?: Role;
}) {
  if (!live) return suggested && <button type="button" onClick={() => set({ ...suggested, returns: 2, cardMinutes: 30 })}>Добавить живую приёмку</button>;
  const numberError = (field: string) => issues.find(issue => issue.field === `live.${field}`)?.text;
  return <section className="ip-check" aria-label="Живая приёмка">
    <h4>Живая приёмка</h4>
    <Assign role={live} options={options} edit={role => set({ ...live, ...role })}
      errors={issues.filter(({ field }) => field === "live.role_id" || field === "live.model")} />
    <div className="ip-actions" style={{ alignItems: "end" }}>
      <Count title="Возвраты живой приёмки" min={0} max={10} value={live.returns} error={numberError("returns")} set={returns => set({ ...live, returns })} />
      <Count title="Срок живой приёмки, минуты" max={1440} value={live.cardMinutes} error={numberError("card_minutes")} set={cardMinutes => set({ ...live, cardMinutes })} />
    </div>
    <button type="button" onClick={() => set(undefined)}>Убрать живую приёмку</button>
  </section>;
}
export function StageForm({
  s,
  set,
  options,
  problem,
  issues = [],
  fixed = false,
  suggestedLive,
}: {
  s: Stage;
  set: (p: Partial<Stage>) => void;
  options: Options;
  problem?: string;
  issues?: Issue[];
  fixed?: boolean;
  suggestedLive?: Role;
}) {
  function assignment(group: "roles" | "verify", index: number) {
    return issues.filter(({ field }) => {
      const path = field.replace(/\[(\d+)\]/g, ".$1").split(".");
      if (path[0] === group) return path[1] === String(index);
      return group === "roles" && index === 0 && ["role", "role_id", "model"].includes(path[0]);
    });
  }
  const message = (field: string) =>
    issues
      .filter((item) => item.field === field || (field === "minutes" && /minutes/i.test(item.field)))
      .map((item) => item.text)
      .join(" ");
  return (
    <>
      <label>
        {t.name}
        <input value={s.title} onChange={(e) => set({ title: e.target.value })} />
      </label>
      <label>
        {t.kind}
        {message("kind") && <span role="alert">{message("kind")}</span>}
        <select
          value={s.kind}
          disabled={fixed}
          onChange={(e) => {
            const kind = e.target.value as Stage["kind"];
            set({
              kind,
              ...(kind === "owner" ? {} : { decision: undefined, live: undefined }),
              roles: kind === "owner" ? [] : s.roles.length ? s.roles : [emptyRole()],
              verify: kind === "owner" ? [] : s.verify.filter((v) => kind === "fanout" || v.kind !== "commands"),
              waitOwner: kind === "owner" || (s.kind !== "owner" && s.waitOwner),
            });
          }}
        >
          {Object.entries(kinds).map(([key, title]) => (
            <option key={key} value={key}>
              {title}
            </option>
          ))}
        </select>
      </label>
      {s.kind === "owner" && !fixed && <LiveSettings live={s.live} options={options} issues={issues} set={live => set({ live })} suggested={suggestedLive} />}
      {s.kind !== "owner" && (
        <>
          {message("roles") && <span role="alert">{message("roles")}</span>}
          {s.roles.map((role, i) => (
            <Assign
              key={i}
              errors={assignment("roles", i)}
              role={role}
              options={options}
              edit={(r) => set({ roles: s.roles.map((old, j) => (j === i ? r : old)) })}
              remove={() => set({ roles: s.roles.filter((_, j) => j !== i) })}
            />
          ))}
          <button onClick={() => set({ roles: [...s.roles, emptyRole()] })}>＋ {t.addRole}</button>
          <Count max={20} error={message("parallel")} title={t.parallel} value={s.parallel} set={(parallel) => set({ parallel })} />
          {!fixed && <>
          <b>{t.verify}</b>
          <p>{t.modelIndependence}</p>
          <label>
            <input type="checkbox" checked={s.verify.some(v => v.kind === "quality")}
              onChange={e => set({ verify: toggleQuality(s.verify, e.target.checked) })}/> {q.enable}
          </label>
          {message("verify") && <span role="alert">{message("verify")}</span>}
          {s.verify.map((v, i) => {
            const move = (offset: number) => {
              const verify = s.verify.slice();
              verify.splice(i, 1);
              verify.splice(i + offset, 0, v);
              set({ verify });
            };
            const remove = () => set({ verify: s.verify.filter((_, j) => i !== j) });
            return (
              <div key={i} className="ip-check">
                <div className="ip-actions">
                  <b>
                    {i + 1} · {v.kind === "commands" ? t.commands : v.kind === "quality" ? q.title : v.roleTitle || t.role}
                  </b>
                  <button aria-label={t.up + " · " + (i + 1)} disabled={i === 0} onClick={() => move(-1)}>
                    ↑
                  </button>
                  <button aria-label={t.down + " · " + (i + 1)} disabled={i === s.verify.length - 1} onClick={() => move(1)}>
                    ↓
                  </button>
                </div>
                {v.kind === "quality" ? <>
                  {assignment("verify", i).map((issue,n)=><span role="alert" key={n}>{issue.text}</span>)}
                  <QualityForm step={v} edit={next=>set({verify:s.verify.map((old,j)=>j===i ? next : old)})}/>
                </> : v.kind === "commands" ? (
                  <button onClick={remove}>{t.removeRole}</button>
                ) : (
                  <Assign
                    options={options}
                    errors={assignment("verify", i)}
                    role={v}
                    edit={(r) => set({ verify: s.verify.map((old, j) => (i === j ? { ...r, kind: "agent" } : old)) })}
                    remove={remove}
                  />
                )}
              </div>
            );
          })}
          {problem && <p role="alert">{problem}</p>}
          <button onClick={() => set({ verify: [...s.verify, { kind: "agent", ...emptyRole() }] })}>＋ {t.addCheck}</button>
          {s.kind === "fanout" && !s.verify.some((v) => v.kind === "commands") && (
            <button onClick={() => set({ verify: [...s.verify, { kind: "commands" }] })}>＋ {t.commands}</button>
          )}
          </>}
          {problem && fixed && <p role="alert">{problem}</p>}
          <label>
            {t.output}
            {message("produces") && <span role="alert">{message("produces")}</span>}
            <input disabled={fixed} value={s.produces ?? ""} onChange={(e) => set({ produces: e.target.value })} />
          </label>
          <Count max={10} error={message("returns")} title={t.returns} min={0} value={s.returns} set={(returns) => set({ returns })} />
          <Count max={1440} error={message("minutes")} title={t.minutes} value={s.cardMinutes} set={(cardMinutes) => set({ cardMinutes })} />
          {!fixed && <>
          <details>
            <summary>{t.scopeBudget}</summary>
            <Count max={100_000} title={t.scopeFiles} value={(s.changeBudget ?? DEFAULT_CHANGE_BUDGET).maxFiles}
              set={(maxFiles) => set({ changeBudget: { ...s.changeBudget ?? DEFAULT_CHANGE_BUDGET, maxFiles } })} />
            <Count max={10_000_000} title={t.scopeLines} value={(s.changeBudget ?? DEFAULT_CHANGE_BUDGET).maxLines}
              set={(maxLines) => set({ changeBudget: { ...s.changeBudget ?? DEFAULT_CHANGE_BUDGET, maxLines } })} />
            <label>
              {t.scopeProtected}
              <textarea value={(s.changeBudget ?? DEFAULT_CHANGE_BUDGET).protectedPaths.join("\n")}
                onChange={(e) => set({ changeBudget: { ...s.changeBudget ?? DEFAULT_CHANGE_BUDGET, protectedPaths: e.target.value === "" ? [] : e.target.value.split("\n") } })} />
            </label>
          </details>
          <label>
            <input type="checkbox" checked={s.waitOwner} onChange={(e) => set({ waitOwner: e.target.checked })} /> {t.wait}
          </label>
          <label>
            {t.access}
            <select value={s.permissionMode} onChange={(e) => set({ permissionMode: e.target.value as Stage["permissionMode"] })}>
              {Object.entries(modes).map(([key, title]) => (
                <option key={key} value={key}>
                  {title}
                </option>
              ))}
            </select>
          </label>
          {s.permissionMode === "full" && <p className="ip-wait">{t.full}</p>}
          </>}
        </>
      )}
    </>
  );
}
