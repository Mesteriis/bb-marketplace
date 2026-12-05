import { useState } from "react";
import type { QuestionnaireView } from "../../core/radar/opportunity-contract.ts";
import { opportunityTopic, type OpportunityTopic } from "../../core/radar/opportunity.ts";
import { ccaa, ccaaLabels, looksLikeAddress, province, provinceLabels, safePlaceName, type Questionnaire } from "../../core/radar/questionnaire.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import type { Loaded } from "./opportunity.tsx";
import { centsOf, eurosText, levelLabels, opportunityTopicLabels, profileGaps, profileLines, residenceLabels, tenureLabels, yearOf } from "./opportunity-model.ts";

type Study = { who: "owner" | "spouse" | "child"; child: string; institution: "public" | "private"; region: string; level: keyof typeof levelLabels;
  since: string; fee: string };
type Person = { birthYear: string; citizenship: string; residence: string };
type Draft = { region: string; province: string; municipality: string; shareMunicipality: boolean; owner: Person; spouse: Person; otherMembers: string; tenure: string; contractYear: string;
  monthly: string; subscriptionId: string; studies: Study[]; topics: OpportunityTopic[]; incomeYear: string; incomeAmount: string };

const personDraft = (value: Questionnaire["owner"]): Person => ({ birthYear: value.birthYear === null ? "" : String(value.birthYear),
  citizenship: value.citizenship ?? "", residence: value.residence ?? "" });
function draftOf(form: Questionnaire): Draft {
  return { region: form.region ?? "", province: form.province ?? "", municipality: form.municipality ?? "", shareMunicipality: form.shareMunicipality, owner: personDraft(form.owner), spouse: personDraft(form.spouse),
    otherMembers: String(form.otherMembers), tenure: form.housing.tenure ?? "", contractYear: form.housing.contractYear === null ? "" : String(form.housing.contractYear),
    monthly: eurosText(form.housing.monthlyMinor), subscriptionId: form.housing.subscriptionId ?? "",
    studies: form.studies.map(row => ({ who: row.who, child: row.child === null ? "" : String(row.child), institution: row.institution, region: row.region ?? "",
      level: row.level, since: String(row.since), fee: eurosText(row.feeMinor) })), topics: form.topics,
    incomeYear: form.income ? String(form.income.year) : "", incomeAmount: eurosText(form.income?.minor ?? null) };
}
const personOf = (value: Person, label: string): Questionnaire["owner"] => ({ birthYear: yearOf(value.birthYear, `${label}: год рождения`),
  citizenship: (value.citizenship || null) as Questionnaire["owner"]["citizenship"], residence: (value.residence || null) as Questionnaire["owner"]["residence"] });
function formOf(draft: Draft): Questionnaire {
  if (!/^\d{1,2}$/u.test(draft.otherMembers.trim()) || Number(draft.otherMembers) > 20) throw new Error("Другие члены семьи: число от 0 до 20.");
  return {
    region: (draft.region || null) as Questionnaire["region"], province: (draft.province || null) as Questionnaire["province"],
    municipality: municipalityOf(draft.municipality, draft.shareMunicipality), shareMunicipality: draft.shareMunicipality,
    owner: personOf(draft.owner, "Владелец"), spouse: personOf(draft.spouse, "Супруг(а)"), otherMembers: Number(draft.otherMembers),
    housing: { tenure: (draft.tenure || null) as Questionnaire["housing"]["tenure"], contractYear: yearOf(draft.contractYear, "Год договора аренды"),
      monthlyMinor: centsOf(draft.monthly, "Платёж в месяц"), subscriptionId: draft.subscriptionId || null },
    studies: draft.studies.map((row, index) => {
      const since = yearOf(row.since, `Учёба №${index + 1}: с какого года`);
      if (since === null) throw new Error(`Учёба №${index + 1}: укажите, с какого учебного года.`);
      if (row.who === "child" && row.child === "") throw new Error(`Учёба №${index + 1}: выберите ребёнка.`);
      return { who: row.who, child: row.who === "child" ? Number(row.child) : null, institution: row.institution,
        region: (row.region || null) as Questionnaire["region"], level: row.level, since, feeMinor: centsOf(row.fee, `Учёба №${index + 1}: плата в год`) };
    }),
    topics: draft.topics,
    income: incomeOf(draft.incomeYear, draft.incomeAmount),
  };
}

/** The household's income of a year without Ledger's figures: both the year and the sum, or neither. */
function incomeOf(yearText: string, amountText: string): Questionnaire["income"] {
  const year = yearOf(yearText, "Доход семьи: год");
  const minor = centsOf(amountText, "Доход семьи за год");
  if (year === null && minor === null) return null;
  if (year === null || minor === null) throw new Error("Доход семьи: укажите и год, и сумму — или оставьте оба поля пустыми.");
  return { year, minor };
}

function municipalityOf(text: string, share: boolean) {
  const value = text.trim();
  if (!value) return null;
  if (looksLikeAddress(value)) throw new Error("Муниципалитет: это похоже на адрес — укажите только название муниципалитета.");
  if (share && safePlaceName(value) === null) {
    throw new Error("Муниципалитет для агента: до 60 знаков, не больше 6 слов, только буквы, пробел, дефис, апостроф и точка.");
  }
  return value;
}

const citizenshipLabels = { eu: "ЕС", non_eu: "не ЕС" } as const;

/** «Профиль»: the owner's questionnaire beside what the agent will see of it. */
export function ProfileTab({ data, save }: { data: Loaded<QuestionnaireView>; save(form: Questionnaire): Promise<void> }) {
  if (data.status === "loading") return <p role="status">Загрузка анкеты…</p>;
  if (data.status === "error") return <Notice tone="error">{data.message}</Notice>;
  return <div className="ledger-radar-block">
    <QuestionnaireForm view={data.value} save={save} />
    <section className="ledger-radar-block" aria-label="Что увидит агент">
      <h2>Что увидит агент</h2>
      <p className="ledger-radar-muted">Только диапазоны и признаки: без имён, NIF, адреса, номеров счетов, клиентов и точных сумм. По этим же
        диапазонам Ledger сверяет условия возможностей.</p>
      <GapsNotice gaps={profileGaps(data.value.profile)} />
      <dl className="ledger-radar-lines">
        {profileLines(data.value.profile).map(line => <div key={line.label} data-source={line.source === "нет данных" || line.source.startsWith("нет данных:")
          ? "none" : undefined}><dt>{line.label}</dt>
          <dd><span>{line.text}</span><span className="ledger-radar-source">Источник: {line.source}</span></dd></div>)}
      </dl>
      <Disclosure label="Задание агенту целиком">
        <pre className="ledger-radar-json">{data.value.task}</pre>
      </Disclosure>
    </section>
  </div>;
}

/** Key facts the profile lacks: conditions on them read «no data» — said before a search. */
export function GapsNotice({ gaps }: { gaps: readonly string[] }) {
  if (!gaps.length) return null;
  return <Notice tone="warning" label="Не хватает ключевых фактов">Не хватает: {gaps.join(", ")}. Условия по ним будут «нет данных» — заполните
    анкету до поиска.</Notice>;
}

function PersonFields({ label, value, set }: { label: string; value: Person; set(value: Person): void }) {
  return <>
    <Field label={`${label}: год рождения`}>{control => <input {...control} value={value.birthYear} inputMode="numeric"
      onChange={event => set({ ...value, birthYear: event.target.value })} />}</Field>
    <Field label={`${label}: гражданство`}>{control => <select {...control} value={value.citizenship}
      onChange={event => set({ ...value, citizenship: event.target.value })}>
      <option value="">не указано</option>
      {Object.entries(citizenshipLabels).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
    </select>}</Field>
    <Field label={`${label}: резидентство`}>{control => <select {...control} value={value.residence}
      onChange={event => set({ ...value, residence: event.target.value })}>
      <option value="">не указано</option>
      {Object.entries(residenceLabels).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
    </select>}</Field>
  </>;
}

function QuestionnaireForm({ view, save }: { view: QuestionnaireView; save(form: Questionnaire): Promise<void> }) {
  const action = useAction();
  const [draft, setDraft] = useState(() => draftOf(view.questionnaire));
  const set = <K extends keyof Draft>(key: K) => (value: Draft[K]) => setDraft(current => ({ ...current, [key]: value }));
  const family = view.family;
  const married = family?.marriedOn != null;
  const children = family?.children ?? [];
  const study = (index: number, change: Partial<Study>) => set("studies")(draft.studies.map((row, item) => item === index ? { ...row, ...change } : row));
  const payment = view.payments.find(row => row.id === draft.subscriptionId);
  return <form className="ledger-radar-block" aria-label="Анкета владельца" onSubmit={event => {
    event.preventDefault();
    void action.run(async () => {
      await save(formOf(draft));
      return "Анкета сохранена.";
    });
  }}>
    <h2>Анкета</h2>
    <p className="ledger-radar-muted">Хранится только в Ledger. Брак, доход супруга(и) и дети — из анкеты семьи в «IRPF»: {family
      ? `${married ? "в браке" : "брака нет"}, детей: ${children.length}` : "не заполнена"}.</p>
    <FieldGrid>
      <Field label="Автономное сообщество">{control => <select {...control} value={draft.region} onChange={event => set("region")(event.target.value)}>
        <option value="">не указано</option>
        {ccaa.options.map(code => <option key={code} value={code}>{ccaaLabels[code]}</option>)}
      </select>}</Field>
      <Field label="Провинция">{control => <select {...control} value={draft.province} onChange={event => set("province")(event.target.value)}>
        <option value="">не указана</option>
        {province.options.map(code => <option key={code} value={code}>{provinceLabels[code]}</option>)}
      </select>}</Field>
      <Field label="Муниципалитет" hint="Хранится в Ledger для сверки условий; агенту — только признак «задан»">{control => <input {...control}
        value={draft.municipality} maxLength={80} onChange={event => set("municipality")(event.target.value)} />}</Field>
      <PersonFields label="Владелец" value={draft.owner} set={set("owner")} />
      {married && <PersonFields label="Супруг(а)" value={draft.spouse} set={set("spouse")} />}
      <Field label="Другие члены домохозяйства" hint="Кроме вас, супруга(и) и детей из анкеты семьи">{control => <input {...control}
        value={draft.otherMembers} inputMode="numeric" onChange={event => set("otherMembers")(event.target.value)} />}</Field>
      <Field label="Жильё: аренда или собственность">{control => <select {...control} value={draft.tenure} onChange={event => set("tenure")(event.target.value)}>
        <option value="">не указано</option>
        {Object.entries(tenureLabels).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select>}</Field>
      <Field label="Доход семьи: год" hint="Год, которого нет в расчётах Ledger (например, год режима ст. 93)">{control => <input {...control}
        value={draft.incomeYear} inputMode="numeric" onChange={event => set("incomeYear")(event.target.value)} />}</Field>
      <Field label="Доход семьи за год, €" hint="Со слов владельца: агенту — диапазоном по 5 000 €">{control => <input {...control}
        value={draft.incomeAmount} inputMode="decimal" onChange={event => set("incomeAmount")(event.target.value)} />}</Field>
      {draft.tenure === "rent" && <>
        <Field label="Год договора аренды">{control => <input {...control} value={draft.contractYear} inputMode="numeric"
          onChange={event => set("contractYear")(event.target.value)} />}</Field>
        <Field label="Аренда из регулярного платежа" hint={payment ? `${amount(payment.expectedMinor, payment.currency)} в месяц` : "Или введите сумму ниже"}>
          {control => <select {...control} value={draft.subscriptionId} onChange={event => set("subscriptionId")(event.target.value)}>
            <option value="">не выбран</option>
            {view.payments.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
          </select>}</Field>
        {!draft.subscriptionId && <Field label="Платёж за аренду в месяц, €">{control => <input {...control} value={draft.monthly} inputMode="decimal"
          onChange={event => set("monthly")(event.target.value)} />}</Field>}
      </>}
    </FieldGrid>
    <label className="ledger-radar-switch">
      <input type="checkbox" checked={draft.shareMunicipality} onChange={event => set("shareMunicipality")(event.target.checked)} />
      Передавать название муниципалитета агенту (для муниципальных программ)
    </label>
    <fieldset className="ledger-radar-checklist">
      <legend>Приоритетные темы</legend>
      {opportunityTopic.options.map(topic => <label key={topic}>
        <input type="checkbox" checked={draft.topics.includes(topic)}
          onChange={event => set("topics")(event.target.checked ? [...draft.topics, topic] : draft.topics.filter(item => item !== topic))} />
        {opportunityTopicLabels[topic]}
      </label>)}
    </fieldset>
    <section className="ledger-radar-block" aria-label="Учёба членов семьи">
      <h3>Учёба</h3>
      {draft.studies.map((row, index) => <div key={index} className="ledger-radar-block ledger-radar-study" role="group" aria-label={`Учёба №${index + 1}`}>
        <FieldGrid>
          <Field label="Кто учится">{control => <select {...control} value={row.who} onChange={event => study(index, { who: event.target.value as Study["who"] })}>
            <option value="owner">владелец</option>
            {married && <option value="spouse">супруг(а)</option>}
            {children.length > 0 && <option value="child">ребёнок</option>}
          </select>}</Field>
          {row.who === "child" && <Field label="Ребёнок">{control => <select {...control} value={row.child} onChange={event => study(index, { child: event.target.value })}>
            <option value="">выберите</option>
            {children.map((child, item) => <option key={item} value={String(item)}>№{item + 1}, {child.birthYear} г. р.</option>)}
          </select>}</Field>}
          <Field label="Вуз">{control => <select {...control} value={row.institution}
            onChange={event => study(index, { institution: event.target.value as Study["institution"] })}>
            <option value="public">государственный</option><option value="private">частный</option>
          </select>}</Field>
          <Field label="Сообщество вуза">{control => <select {...control} value={row.region} onChange={event => study(index, { region: event.target.value })}>
            <option value="">не указано</option>
            {ccaa.options.map(code => <option key={code} value={code}>{ccaaLabels[code]}</option>)}
          </select>}</Field>
          <Field label="Уровень">{control => <select {...control} value={row.level} onChange={event => study(index, { level: event.target.value as Study["level"] })}>
            {Object.entries(levelLabels).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
          </select>}</Field>
          <Field label="С учебного года (первый год)">{control => <input {...control} value={row.since} inputMode="numeric"
            onChange={event => study(index, { since: event.target.value })} />}</Field>
          <Field label="Плата в год, €">{control => <input {...control} value={row.fee} inputMode="decimal" onChange={event => study(index, { fee: event.target.value })} />}</Field>
        </FieldGrid>
        <div className="ledger-radar-actions"><Button onClick={() => set("studies")(draft.studies.filter((_, item) => item !== index))}>Убрать учёбу</Button></div>
      </div>)}
      <div className="ledger-radar-actions">
        <Button disabled={draft.studies.length >= 10} onClick={() => set("studies")([...draft.studies, { who: "owner", child: "", institution: "public",
          region: draft.region, level: "bachelor", since: "", fee: "" }])}>Добавить учёбу</Button>
      </div>
    </section>
    <div className="ledger-radar-actions"><Button rank="primary" type="submit" disabled={action.busy}>Сохранить анкету</Button></div>
    {action.feedback}
  </form>;
}
