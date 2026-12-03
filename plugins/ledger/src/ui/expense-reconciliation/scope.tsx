import type { ReactNode } from "react";
import { Tabs } from "../kit/tabs.tsx";

/** «Расходы проекта» / «Общие расходы» as kit tabs above the incoming documents. */
export function ExpenseScope({ visible, general, onChange, children }: {
  visible: boolean; general: boolean; onChange: (general: boolean) => void; children: ReactNode;
}) {
  if (!visible) return <>{children}</>;
  return <Tabs label="Виды расходов" active={general ? "general" : "project"} onChange={id => onChange(id === "general")}
    tabs={[{ id: "project", label: "Расходы проекта" }, { id: "general", label: "Общие расходы" }]}>{children}</Tabs>;
}
