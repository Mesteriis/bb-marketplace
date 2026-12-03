import { createElement as h, useState, type ReactNode } from "react";
import { Button } from "../kit/button.tsx";
import { useAction } from "../expense-reconciliation/controls.ts";
import "./screens.css";

/** Хост должен обновить доступ ко всем разделам при отзыве разрешения. */
export type Access = "checking" | "allowed" | "denied";
export type Resource<T> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; value: T };

export function accessStatus(access: Access) {
  return access === "checking"
    ? h("p", { role: "status" }, "Проверка доступа…")
    : h("p", { role: "alert" }, "Доступ к данным Ledger закрыт.");
}

export function resourceStatus(data: Exclude<Resource<unknown>, { status: "ready" }>) {
  return data.status === "loading" ? h("p", { role: "status" }, "Загрузка…")
    : h("p", { role: "alert" }, data.message);
}

export function useScreenAction() {
  const action = useAction();
  const [denied, setDenied] = useState(false);
  return {
    ...action,
    denied,
    run: (work: () => Promise<string | void>) => action.run(async () => {
      try {
        return await work();
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && error.code === "forbidden") {
          setDenied(true);
          return;
        }
        throw error;
      }
    }),
  };
}

export function grid(...children: ReactNode[]) {
  return h("div", { className: "ledger-billing-grid" }, ...children);
}

export function details(items: ReadonlyArray<readonly [string, ReactNode]>) {
  return h("dl", { className: "ledger-billing-details" }, items.map(([name, value]) =>
    h("div", { key: name }, h("dt", null, name), h("dd", null, value))));
}

export function button(label: string, run: () => void, disabled: boolean) {
  return h(Button, { rank: "quiet", disabled, onClick: run }, label);
}

export function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const result = reader.result;
      if (typeof result === "string" && result.includes(",")) resolve(result.slice(result.indexOf(",") + 1));
      else reject(new Error("Не удалось прочитать файл."));
    });
    reader.addEventListener("error", () => reject(new Error("Не удалось прочитать файл.")));
    reader.readAsDataURL(file);
  });
}
