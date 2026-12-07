// What «Как расторгнуть / Как продлить / Как изменить условия» say, line by line, from the stored section: the cards of
// the tab and the section of the exported protocol read the same lines.
import {
  groundLabels, lifecycleItemId, lifecycleParts, lifecyclePartiesLabels, lifecycleStatusLabels, lifecycleTitles, noticeText,
  type LifecyclePart, type StoredLifecycle,
} from "./lifecycle.ts";

const formatDay = (value: string) => value.split("-").reverse().join(".");

export type LifecycleCard = {
  part: LifecyclePart; title: string; status: string; statusKey: StoredLifecycle[LifecyclePart]["status"]; itemId: string;
  plain: string; lines: [string, string][]; grounds: [string, string][]; clauses: { clause: string; quote: string; clauseUnconfirmed?: true }[];
  gaps: [string, string][];
  /** The part says the contract describes it, but none of its quotes passed the code's check. */
  unquoted: boolean;
};

const orNot = (value: string) => value.trim() || "не сказано";

export function lifecycleCards(section: StoredLifecycle): LifecycleCard[] {
  return lifecycleParts.map(part => {
    const value = section[part];
    const lines: [string, string][] = [["Право", lifecyclePartiesLabels[value.parties]], ["Срок уведомления", noticeText(value.notice)],
      ["Форма", orNot(value.form)], ["Что после", orNot(value.consequences)]];
    if (part === "renewal") {
      const renewal = section.renewal;
      lines.push(["Окончание", renewal.endDate ? formatDay(renewal.endDate) : "не сказано"],
        ["Автопродление", renewal.autoRenewal === null ? "не сказано" : renewal.autoRenewal ? "да" : "нет"], ["Отказ от продления", noticeText(renewal.optOut)]);
    }
    const grounds: [string, string][] = part === "termination" ? section.termination.grounds.map(row => [groundLabels[row.kind],
      `${row.said} (${lifecyclePartiesLabels[row.parties]}${row.cureDays === null ? "" : `; на исправление — ${row.cureDays} дн.`})`]) : [];
    return { part, title: lifecycleTitles[part], status: lifecycleStatusLabels[value.status], statusKey: value.status, itemId: lifecycleItemId(part),
      plain: value.plain, lines, grounds, clauses: value.clauses, gaps: value.gaps.map(row => [row.what, row.ask]), unquoted: value.unquoted === true };
  });
}
