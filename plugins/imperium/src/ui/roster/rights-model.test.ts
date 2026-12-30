// P4-15, выход (4): какие права предлагает форма роли. Литералы — из карточки (`mechanicus` после P3B-12, D975).
import { describe, expect, it } from "vitest";
import { readRosterOptions, type RosterOptions } from "../../core/application/view/roster-read.ts";
import { chosenRights, rightsFor } from "./rights-model.ts";

const MECHANICUS = ["task.view", "workspace.write", "command.run", "thread.send", "task.estimate.set", "result.report", "task.update", "review.request"];
const on = (action: string) => ({ action, state: "on" });
const off = (action: string) => ({ action, state: "off" });
const denied = (action: string) => ({ action, state: "denied" });

describe("выбор прав", () => {
  it("mechanicus без снятых: восемь доступных отмеченных в порядке base, два запрещённых, остальное не показано", () => {
    expect(rightsFor("mechanicus", [])).toEqual([...MECHANICUS.map(on), denied("acceptance.record"), denied("criteria.modify")]);
    const shown = rightsFor("mechanicus", []).map((row) => row.action);
    expect(shown).not.toContain("budget.raise");
    expect(shown).not.toContain("history.view");
  });
  it("снят command.run — семь прав; сняты все — пусто", () => {
    expect(chosenRights(rightsFor("mechanicus", ["command.run"]))).toEqual(MECHANICUS.filter((one) => one !== "command.run"));
    expect(rightsFor("mechanicus", ["command.run"])).toContainEqual(off("command.run"));
    expect(chosenRights(rightsFor("mechanicus", MECHANICUS))).toEqual([]);
  });
  it("запрещённое в выбранные не попадает, даже если его «не снимали»", () => {
    expect(chosenRights(rightsFor("mechanicus", []))).toEqual(MECHANICUS);
  });
  it("право «только перечнем прав роли» окно mechanicus не предлагает (К5, T1575)", () => {
    expect(rightsFor("mechanicus", []).map((row) => row.action)).not.toContain("review.verify");
  });
  it("inquisition: acceptance.record в base — доступно и отмечено", () => {
    expect(rightsFor("inquisition", [])).toContainEqual(on("acceptance.record"));
  });
  describe("по случаю на строку правила", () => {
    const options: RosterOptions = {
      ...readRosterOptions(),
      departments: [{ department: "mechanicus", base: ["task.view", "secret.read", "budget.raise", "comment.add", "task.assign"], denied: ["budget.raise", "grant.expand", "task.assign"], invariantClass: "ordinary" }],
    };
    it("запрет шаблона — раньше всего; не выдаваемое агенту не показано; base — отмечено; вне base — не показано", () => {
      expect(rightsFor("mechanicus", [], options)).toEqual([on("task.view"), on("comment.add"), denied("budget.raise"), denied("grant.expand"), denied("task.assign")]);
    });
    it("ведомства нет в перечне сервера — прав не предлагается", () => {
      expect(rightsFor("hq", [], options)).toEqual([]);
    });
  });
});
