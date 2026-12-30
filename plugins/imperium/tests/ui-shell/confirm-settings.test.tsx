// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ConfirmSettings } from "../../src/ui/owner/confirm-settings.tsx";
import type { OwnerConfirmState, OwnerConfirmPort } from "../../src/ui/ports.ts";
import { buttonNamed, click, mount, unmountAll, until } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(unmountAll);
const state = (mode: OwnerConfirmState["mode"]): OwnerConfirmState => ({ ok: true, mode, has_phrase: mode === "phrase", system: { available: true } });
const open = async (mode: OwnerConfirmState["mode"]) => {
  const read = vi.fn<OwnerConfirmPort["read"]>().mockResolvedValue(state(mode));
  const set = vi.fn<OwnerConfirmPort["set"]>().mockResolvedValue({ ok: true, mode: "phrase" });
  mount(<ConfirmSettings port={{ read, set }} />);
  await until(() => expect(document.querySelector("input:checked")).not.toBeNull());
  return { read, set };
};
const pick = (mode: string) => click(document.querySelector<HTMLInputElement>(`input[value="${mode}"]`));
const field = () => document.querySelector<HTMLInputElement>('input[name="phrase"]')!;

it("показывает фразу по кнопке, после ответа перечитывает режим, в том числе при расхождении", async () => {
  const { read, set } = await open("none");
  await pick("phrase");
  const input = field();
  input.value = "пример";
  await click(document.querySelector<HTMLButtonElement>('[aria-label="Показать фразу"]'));
  expect(input.type).toBe("text");
  read.mockResolvedValue(state("touchid"));
  await click(buttonNamed("Сохранить фразу"));
  expect(set).toHaveBeenCalledWith({ mode: "phrase", phrase: "пример" });
  expect(input.value).toBe("");
  expect(read).toHaveBeenCalledTimes(2);
  expect(document.querySelector("input:checked")?.getAttribute("value")).toBe("touchid");
});

it("забытую фразу заменяет одной операцией и ждёт ответ Mac без повтора", async () => {
  const { set } = await open("phrase");
  await click(buttonNamed("Изменить фразу"));
  await click(buttonNamed("Забыл фразу"));
  expect(document.querySelector('input[name="current"]')).toBeNull();
  expect(document.body.textContent).toContain("где работает сервер BB");
  let done!: () => void;
  set.mockImplementation(() => new Promise(resolve => { done = () => resolve({ ok: false, code: "confirmation_declined" }); }));
  field().value = "пример";
  await click(buttonNamed("Сохранить фразу"));
  expect(set).toHaveBeenCalledWith({ mode: "phrase", phrase: "пример", forgot: true });
  expect(document.querySelector("fieldset")!.disabled).toBe(true);
  await act(async () => done());
  expect(document.body.textContent).toContain("Подтверждение отменено");
  expect(field().value).toBe("");
});

it("показывает причину недоступности и сохраняет действующий режим при отказе", async () => {
  const read = async (): Promise<OwnerConfirmState> => ({ ...state("phrase"), system: { available: false, reason: "not_mac" } });
  const set = vi.fn<OwnerConfirmPort["set"]>().mockResolvedValue({ ok: false, code: "bad_signature" });
  mount(<ConfirmSettings port={{ read, set }} />);
  await until(() => expect(document.body.textContent).toContain("Сервер BB работает не на Mac"));
  expect(document.querySelector<HTMLInputElement>('input[value="touchid"]')!.disabled).toBe(true);
  await pick("none");
  const old = document.querySelector<HTMLInputElement>('input[name="current"]')!;
  old.value = "пример";
  await click(buttonNamed("Отключить подтверждение"));
  expect(old.value).toBe("");
  expect(document.body.textContent).toContain("Фраза неверна");
  expect(document.body.textContent).toContain("Сейчас · Контрольная фраза");
});
