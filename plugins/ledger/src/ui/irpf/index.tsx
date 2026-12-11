import { useState } from "react";
import type { AnnualView, AssetInput, AssetPreview, DeductionsView, RulePreview, RulesView } from "../../core/irpf/contract.ts";
import type { LowValueRuleInput } from "../../core/irpf/low-value.ts";
import type { IrpfYearDecisions } from "../../core/irpf/settings.ts";
import type { CbrRatesView, RussiaYearView } from "../../core/russia-tax/contract.ts";
import type { TaxResidence } from "../../core/spain-tax/residence.ts";
import { Notice } from "../kit/notice.tsx";
import { Tabs } from "../kit/tabs.tsx";
import { YearSwitcher } from "../kit/year-switcher.tsx";
import { AnnualBlock } from "./annual.tsx";
import type { RadarDeductionLine } from "./model.ts";
import type { FilingActions } from "./filing.tsx";
import { AssetsBlock } from "./assets.tsx";
import { DeductionsBlock } from "./deductions.tsx";
import { RussiaBlock } from "./russia.tsx";
import { SettingsBlock } from "./settings.tsx";
import "./irpf.css";

export type Data<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export type ResidenceRow = TaxResidence & { stored: boolean };

export interface IrpfScreenProps extends FilingActions {
  year: number;
  setYear(year: number): void;
  deductions: Data<DeductionsView>;
  annual: Data<AnnualView>;
  settings: Data<IrpfYearDecisions & { stored: boolean }>;
  residence: Data<readonly ResidenceRow[]>;
  previewAsset(input: AssetInput): Promise<AssetPreview>;
  saveAsset(input: AssetInput): Promise<void>;
  removeAsset(id: string): Promise<void>;
  /** Resolves to the warnings of closing the year (assets frozen in a conflict of versions). */
  saveSettings(settings: IrpfYearDecisions): Promise<readonly string[]>;
  saveResidence(residence: TaxResidence): Promise<void>;
  /** «Открыть год заново»: the preview of what changes, then the owner's confirmation with its token. */
  previewReopen?(year: number): Promise<{ text: string; token: string }>;
  reopenYear?(year: number, token: string): Promise<void>;
  /** «Россия и резидентство» of the year: НДФЛ by the payslips and ЭКОС for model 100. */
  russia: Data<RussiaYearView>;
  /** The stored Bank of Russia rates and the owner's «Обновить курсы ЦБ» (small slice 10). */
  cbrRates?: Data<CbrRatesView>;
  refreshCbrRates?(): Promise<void>;
  rules: Data<RulesView>;
  previewRule(rule: LowValueRuleInput): Promise<RulePreview>;
  saveRule(rule: LowValueRuleInput): Promise<void>;
  removeRule(id: string): Promise<void>;
  /** The radar's deductions in work and waiting that the estimate does not count; shown only, never applied. */
  radarDeductions?: Data<readonly RadarDeductionLine[]>;
}

const tabs = [
  { id: "deductions", label: "Вычеты" }, { id: "assets", label: "Основные средства" },
  { id: "annual", label: "Модель 100" }, { id: "russia", label: "Россия и резидентство" }, { id: "settings", label: "Решения года" },
] as const;
type Tab = (typeof tabs)[number]["id"];

/** «IRPF»: the year's deductions, fixed assets, the annual estimate of model 100 and the owner's word on the year. */
export function IrpfScreen(props: IrpfScreenProps) {
  const [tab, setTab] = useState<Tab>("deductions");
  const candidates = props.deductions.status === "ready" ? props.deductions.value.rows.filter(row => row.candidate).length : 0;
  return <section className="ledger-irpf" aria-label="IRPF">
    <div className="ledger-irpf-toolbar"><YearSwitcher year={props.year} onChange={props.setYear} /></div>
    <Notice tone="warning" label="Оценка, ждёт бухгалтера">
      <strong>Оценка, ждёт бухгалтера.</strong> Вычеты, амортизация и годовая модель 100 посчитаны по данным Ledger; подаёт декларации
      gestoría.
    </Notice>
    <Tabs label="IRPF" tabs={tabs.map(item => item.id === "assets" ? { ...item, count: candidates } : item)} active={tab}
      onChange={id => setTab(id as Tab)}>
      {tab === "deductions" && <DeductionsBlock {...props} />}
      {tab === "assets" && <AssetsBlock {...props} />}
      {tab === "annual" && <AnnualBlock {...props} />}
      {tab === "russia" && <RussiaBlock {...props} />}
      {tab === "settings" && <SettingsBlock {...props} />}
    </Tabs>
  </section>;
}
