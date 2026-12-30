// T1556 (D1204): подтверждение владельца — «своя фраза» и отпечаток. Режим хранит Империум, по умолчанию не спрашивает;
// спрашивают только приёмку задачи и смену включённой защиты. Системное окно macOS здесь не вызывается: программа подставная.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { OwnerPresence, PresenceAnswer, PresenceAvailability } from "../src/adapters/bb/owner-presence.ts";
import { OWNER_KDF } from "../src/core/application/assurance/crypto-port.ts";
import { derivePhraseKey } from "../src/core/application/assurance/owner-proof.ts";
import { host, meta, sql, start, unloadAll } from "./support/adapter-bb-kit.ts";
import { buildProof, type Env } from "./support/assurance-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { checked, installed, REAL, taskRow, type Installed } from "./support/installed-world.ts";
import { nodeOwnerCrypto } from "./support/node-owner-crypto.ts";

afterEach(unloadAll);
afterAll(disposeStorageHosts);

const KDF = { salt: "00112233445566778899aabbccddeeff", ...OWNER_KDF };
const keyOf = (phrase: string) => {
  const derived = derivePhraseKey(nodeOwnerCrypto, phrase, KDF);
  if (!derived.ok) throw new Error(derived.code);
  return derived.key;
};
const phraseOf = (phrase: string) => ({ public_key: keyOf(phrase).public_key, kdf_params: KDF });

/** Подставная проверка присутствия: ответы по очереди, названные причины — в `asked`. */
function presence() {
  const state = { available: { available: true } as PresenceAvailability, answers: [] as (PresenceAnswer | (() => Promise<PresenceAnswer>))[], asked: [] as string[] };
  const port: OwnerPresence = {
    available: async () => state.available,
    confirm: async (reason) => {
      state.asked.push(reason);
      const next = state.answers.shift() ?? "declined";
      return typeof next === "function" ? next() : next;
    },
  };
  return { state, parts: { presence: port } };
}

let ids = 0;
const nextId = () => `01930000-0000-7000-8000-${String(900_000 + (ids += 1)).padStart(12, "0")}`;

/** Доказательство фразой над командой — так, как его строит окно. */
function proof(world: Installed, phrase: string, envelope: { command_id: string; name: string; scope: object; payload: object; expected_rev?: number }) {
  const env = { clock: { now: Date.now() }, seq: ids } as unknown as Env;
  const credential = sql(world.h).get<{ id: string }>("SELECT id FROM owner_credential WHERE revoked_at IS NULL")!.id;
  return buildProof(env, keyOf(phrase), envelope as never, {
    credentialId: credential, cluster: meta(world.h, "instance_uuid"), node: meta(world.h, "node_id"), nonce: `n-${(ids += 1)}`,
  });
}

/** `owner.confirm.set`; `signedBy` — фраза, которой окно подписывает смену. */
function change(world: Installed, payload: object, signedBy?: string) {
  const command_id = nextId();
  const owner_proof = signedBy === undefined ? undefined : proof(world, signedBy, { command_id, name: "owner.confirm.set", scope: {}, payload });
  return world.h.callRpc("owner.confirm.set", { command_id, correlation_id: "c", payload, ...(owner_proof === undefined ? {} : { owner_proof }) });
}

type Checked = Awaited<ReturnType<typeof checked>>;
/** То, что окно получает вместе с показанным отчётом. */
const markOf = async (world: Installed, work: Checked): Promise<string> =>
  (await world.h.callRpc("view.task", { taskId: work.mine })).value.task.shownMark;
/** Тело приёмки задачи в том виде, в каком его шлёт окно; повтор — тем же телом. */
const sent = async (world: Installed, work: Checked) => ({
  command_id: nextId(), scope: work.scope as object, payload: { shown_mark: await markOf(world, work) } as object, expected_rev: taskRow(world.h, work.mine).rev,
});
const send = (world: Installed, body: Awaited<ReturnType<typeof sent>>) => world.h.callRpc("task.accept", { ...body, correlation_id: "c" });
async function accept(world: Installed, work: Checked, over: { phrase?: string; extra?: object } = {}) {
  const body = await sent(world, work);
  const owner_proof = over.phrase === undefined ? undefined : proof(world, over.phrase, { ...body, name: "task.accept" });
  return world.h.callRpc("task.accept", { ...body, correlation_id: "c", ...(owner_proof === undefined ? {} : { owner_proof }), ...over.extra });
}

const credentials = (world: Installed) => sql(world.h).all<{ public_key: string; revoked: number }>(
  "SELECT public_key, revoked_at IS NOT NULL AS revoked FROM owner_credential ORDER BY created_at, rowid",
);
const denied = (reason: string, params: object = {}) => ({ status: "rejected", error: { code: "permission_denied", params: { reason, ...params } } });
const context = (world: Installed) => world.h.callRpc("owner.session.context", {});
const read = (world: Installed) => world.h.callRpc("owner.confirm.read", {});

async function world(withKey = false) {
  const touch = presence();
  const installedWorld = await installed(withKey, touch.parts);
  return { ...installedWorld, touch: touch.state, parts: touch.parts };
}

const acceptanceEvent = async (world: Installed, work: Checked) => {
  const view = await world.h.callRpc("view.task", { taskId: work.mine });
  return view.value.events.rows.find((row: { action: string }) => row.action === "task.accept");
};

describe("по умолчанию подтверждения нет", () => {
  it("задача принимается без фразы и окна системы", async () => {
    const w = await world();
    const work = await checked(w);
    expect(await accept(w, work)).toMatchObject({ status: "ok" });
    expect([taskRow(w.h, work.mine).phase, w.touch.asked]).toEqual(["accepted", []]);
    expect(await acceptanceEvent(w, work)).toMatchObject({ action: "task.accept" });
    expect(await acceptanceEvent(w, work)).not.toHaveProperty("ownerLevel");
    expect(await context(w)).toMatchObject({ confirm: "none" });
    expect(await read(w)).toEqual({ ok: true, mode: "none", has_phrase: false, system: { available: true } });
  });
});

describe("своя фраза", () => {
  it("задаётся без прежней и заменяет старый ключ; спрашивают только приёмку", async () => {
    const w = await world(true);
    expect(await change(w, { mode: "phrase", phrase: phraseOf("кот7") })).toEqual({ ok: true, mode: "phrase" });
    expect(credentials(w)).toEqual([expect.objectContaining({ revoked: 1 }), { public_key: keyOf("кот7").public_key, revoked: 0 }]);
    expect(await context(w)).toMatchObject({ ok: true, confirm: "phrase", value: { kdf_params: KDF } });
    expect(await read(w)).toMatchObject({ ok: true, mode: "phrase", has_phrase: true });
    // Всё, кроме приёмки, идёт без фразы — вся подготовка задачи тоже.
    const work = await checked(w);
    expect(await accept(w, work)).toMatchObject(denied("confirmation_required", { method: "phrase" }));
    expect(await accept(w, work, { phrase: "пёс7" })).toMatchObject(denied("bad_signature"));
    expect([taskRow(w.h, work.mine).phase, sql(w.h).all("SELECT 1 FROM approval")]).toEqual(["review", []]);
    expect(await accept(w, work, { phrase: "кот7" })).toMatchObject({ status: "ok" });
    expect([taskRow(w.h, work.mine).phase, sql(w.h).all("SELECT outcome, proof_kind FROM approval")]).toEqual(["accepted", [{ outcome: "ok", proof_kind: "primary" }]]);
    expect(await acceptanceEvent(w, work)).toMatchObject({ action: "task.accept", ownerLevel: "advisory" });
    expect(w.touch.asked).toEqual([]);
  });

  it("пять неверных подряд — пауза 30 секунд, без блокировок дольше", async () => {
    const w = await world();
    await change(w, { mode: "phrase", phrase: phraseOf("кот7") });
    const work = await checked(w);
    for (let at = 0; at < 4; at += 1) {
      const wrong = await accept(w, work, { phrase: "пёс7" });
      expect([wrong.error.params.reason, wrong.error.params.locked_until]).toEqual(["bad_signature", undefined]);
    }
    // Пятый ответ сам называет конец паузы: отсчёт начинается сразу.
    const started = Date.now();
    const fifth = await accept(w, work, { phrase: "пёс7" });
    expect(fifth).toMatchObject(denied("bad_signature"));
    const pause = fifth.error.params.locked_until - started;
    expect([pause > 0, pause <= 31_000]).toEqual([true, true]);
    const before = Date.now();
    const answer = await accept(w, work, { phrase: "кот7" });
    expect(answer).toMatchObject(denied("owner_locked"));
    const wait = answer.error.params.locked_until - before;
    expect([wait > 0, wait <= 30_000]).toEqual([true, true]);
  });

  it("включённую защиту без фразы не сменить и не выключить", async () => {
    const w = await world();
    await change(w, { mode: "phrase", phrase: phraseOf("кот7") });
    for (const payload of [{ mode: "none" }, { mode: "touchid" }, { mode: "phrase", phrase: phraseOf("чужая") }]) {
      expect(await change(w, payload)).toEqual({ ok: false, code: "confirmation_required", params: { method: "phrase" } });
      expect(await change(w, payload, "чужая")).toMatchObject({ ok: false, code: "bad_signature" });
    }
    expect(await change(w, { mode: "phrase", phrase: phraseOf("новая фраза") }, "кот7")).toEqual({ ok: true, mode: "phrase" });
    expect(await change(w, { mode: "none" }, "кот7")).toMatchObject({ ok: false, code: "bad_signature" });
    expect(await change(w, { mode: "none" }, "новая фраза")).toEqual({ ok: true, mode: "none" });
    expect(await context(w)).toMatchObject({ confirm: "none" });
  });

  it("забытую фразу сбрасывает окно системы", async () => {
    const w = await world();
    await change(w, { mode: "phrase", phrase: phraseOf("кот7") });
    expect(await change(w, { mode: "none", by: "system" })).toEqual({ ok: false, code: "confirmation_declined" });
    expect(await context(w)).toMatchObject({ confirm: "phrase" });
    w.touch.answers.push("confirmed");
    expect(await change(w, { mode: "phrase", phrase: phraseOf("другая"), by: "system" })).toEqual({ ok: true, mode: "phrase" });
    expect(w.touch.asked).toEqual(["Империум: отключить подтверждение приёмки", "Империум: задать новую фразу"]);
    const work = await checked(w);
    expect(await accept(w, work, { phrase: "другая" })).toMatchObject({ status: "ok" });
  });

  it("режим хранит Империум: после перезагрузки плагина он тот же", async () => {
    const w = await world();
    await change(w, { mode: "phrase", phrase: phraseOf("кот7") });
    await w.h.unload();
    const { h } = await start(host(w.h.storageHost), { ...REAL, ...w.parts });
    expect(await h.callRpc("owner.session.context", {})).toMatchObject({ confirm: "phrase" });
  });

  it("негодное тело отклоняется, режим не меняется", async () => {
    const w = await world();
    for (const payload of [{}, { mode: "phrase" }, { mode: "none", phrase: phraseOf("кот7") }, { mode: "face" }, { mode: "phrase", phrase: { public_key: "x", kdf_params: KDF } }]) {
      expect(await change(w, payload)).toMatchObject({ ok: false, code: "invalid_input" });
    }
    expect(await context(w)).toMatchObject({ confirm: "none" });
  });
});

describe("отпечаток", () => {
  it("включается, только если проверка доступна; иначе названа причина", async () => {
    const w = await world();
    w.touch.available = { available: false, reason: "no_device" };
    expect(await read(w)).toMatchObject({ system: { available: false, reason: "no_device" } });
    expect(await change(w, { mode: "touchid" })).toEqual({ ok: false, code: "presence_unavailable", params: { reason: "no_device" } });
    expect(await context(w)).toMatchObject({ confirm: "none" });
    w.touch.available = { available: true };
    expect(await change(w, { mode: "touchid" })).toEqual({ ok: true, mode: "touchid" });
    expect([await context(w), w.touch.asked]).toEqual([expect.objectContaining({ confirm: "touchid" }), []]);
  });

  it("«да» в окне системы принимает названную задачу; отказ оставляет её на проверке; подделать ответ из окна нечем", async () => {
    const w = await world();
    await change(w, { mode: "touchid" });
    const work = await checked(w);
    expect(await accept(w, work)).toMatchObject(denied("confirmation_declined"));
    const forged = await accept(w, work, { extra: { confirmed: true } });
    expect(forged).toMatchObject({ status: "rejected" });
    expect(taskRow(w.h, work.mine).phase).toBe("review");
    w.touch.answers.push("confirmed");
    expect(await accept(w, work)).toMatchObject({ status: "ok" });
    expect(taskRow(w.h, work.mine).phase).toBe("accepted");
    expect(w.touch.asked.at(-1)).toBe("Империум: принять «Задача»");
    expect(w.touch.asked.every((reason) => reason === "Империум: принять «Задача»")).toBe(true);
  });

  it("проверка стала недоступна — приёмка называет это; сменить защиту может только окно системы", async () => {
    const w = await world();
    await change(w, { mode: "touchid" });
    const work = await checked(w);
    w.touch.answers.push("unavailable");
    expect(await accept(w, work)).toMatchObject(denied("presence_unavailable"));
    w.touch.answers.push("failed");
    expect(await accept(w, work)).toMatchObject(denied("presence_failed"));
    expect(await change(w, { mode: "none" })).toEqual({ ok: false, code: "confirmation_declined" });
    expect(await context(w)).toMatchObject({ confirm: "touchid" });
    w.touch.answers.push("confirmed");
    expect(await change(w, { mode: "none" })).toEqual({ ok: true, mode: "none" });
    expect([taskRow(w.h, work.mine).phase, w.touch.asked.at(-1)]).toEqual(["review", "Империум: отключить подтверждение приёмки"]);
  });
});

/** Окно системы, которое ждёт: отвечает тест. */
function held() {
  let answer!: (value: PresenceAnswer) => void;
  const pending = new Promise<PresenceAnswer>((resolve) => void (answer = resolve));
  return { open: () => pending, answer };
}

async function touched() {
  const w = await world();
  await change(w, { mode: "touchid" });
  return { w, work: await checked(w) };
}

describe("окно системы одно (D1220)", () => {
  const asking = "Империум: принять «Задача»";

  it("пока владелец отвечает, другой запрос отклоняется с названием первого, а тот же id ждёт того же ответа", async () => {
    const { w, work } = await touched();
    const dialog = held();
    w.touch.answers.push(dialog.open);
    const body = await sent(w, work);
    const first = send(w, body);
    const again = send(w, body);
    await vi.waitFor(() => expect(w.touch.asked).toEqual([asking]));
    expect(await accept(w, work)).toMatchObject(denied("confirmation_busy", { asking }));
    expect(await change(w, { mode: "none" })).toEqual({ ok: false, code: "confirmation_busy", params: { asking } });
    dialog.answer("confirmed");
    const [one, two] = await Promise.all([first, again]);
    expect(one).toMatchObject({ status: "ok" });
    expect(two).toEqual(one);
    expect([taskRow(w.h, work.mine).phase, w.touch.asked]).toEqual(["accepted", [asking]]);
  });

  it("отказ окна после уже записанного исхода той же команды отдаёт этот исход", async () => {
    const { w, work } = await touched();
    const body = await sent(w, work);
    // Пока окно открыто, защиту сняли прямо в базе и та же команда исполнилась без него.
    w.touch.answers.push(async () => {
      sql(w.h).run("UPDATE meta SET value = 'none' WHERE key = 'owner.confirm_mode'");
      expect(await send(w, body)).toMatchObject({ status: "ok" });
      return "declined";
    });
    expect(await send(w, body)).toMatchObject({ status: "ok" });
    expect(taskRow(w.h, work.mine).phase).toBe("accepted");
  });

  it("заведомо невозможная приёмка отклоняется своей причиной и без окна", async () => {
    const { w, work } = await touched();
    const stale = { ...(await sent(w, work)), expected_rev: taskRow(w.h, work.mine).rev - 1 };
    expect(await send(w, stale)).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
    const missing = { ...(await sent(w, work)), scope: { ...work.scope, task: "01930000-0000-7000-8000-00000000dead" } };
    const answer = await send(w, missing);
    expect(answer).toMatchObject({ status: "rejected" });
    expect(answer.error.params.reason).not.toBe("confirmation_required");
    expect(w.touch.asked).toEqual([]);
    w.touch.answers.push("confirmed");
    expect(await accept(w, work)).toMatchObject({ status: "ok" });
    expect(await accept(w, work)).toMatchObject({ status: "rejected", error: { code: "transition_denied" } });
    expect(w.touch.asked).toEqual([asking]);
  });

  it("повтор смены защиты ждёт того же ответа и не записывает смену дважды", async () => {
    const w = await world();
    await change(w, { mode: "touchid" });
    const dialog = held();
    w.touch.answers.push(dialog.open);
    const body = { command_id: nextId(), correlation_id: "c", payload: { mode: "phrase", phrase: phraseOf("кот7") } };
    const set = (over: object = {}) => w.h.callRpc("owner.confirm.set", { ...body, ...over });
    const both = Promise.all([set(), set()]);
    await vi.waitFor(() => expect(w.touch.asked).toHaveLength(1));
    dialog.answer("confirmed");
    const changed = { ok: true, mode: "phrase" };
    expect(await both).toEqual([changed, changed]);
    // Потерянный ответ: тот же запрос ещё раз — без фразы и окна; чужое тело под тем же id не проходит.
    expect(await set()).toEqual(changed);
    expect(await set({ payload: { mode: "none" } })).toEqual({ ok: false, code: "command_id_reused" });
    expect([w.touch.asked.length, credentials(w)]).toEqual([1, [{ public_key: keyOf("кот7").public_key, revoked: 0 }]]);
    expect(sql(w.h).all("SELECT 1 FROM event WHERE action = 'owner.confirm_changed'")).toHaveLength(2);
  });
});

describe("приёмка по показанному (T1566)", () => {
  const MOVED = { status: "rejected", error: { code: "acceptance_shown_changed" } };
  const report = async (work: Checked) =>
    expect(await work.tool("imperium_result_report", { scope: { task: work.mine }, payload: { result: "pass", summary: "Другой отчёт" } })).toMatchObject({ status: "ok" });
  const acceptances = (world: Installed) => sql(world.h).all("SELECT 1 FROM acceptance").length;
  async function standing(mode: "none" | "phrase" | "touchid") {
    const w = await world();
    if (mode !== "none") await change(w, mode === "phrase" ? { mode, phrase: phraseOf("кот7") } : { mode });
    return { w, work: await checked(w) };
  }
  const signed = (w: Installed, body: Awaited<ReturnType<typeof sent>>) =>
    w.h.callRpc("task.accept", { ...body, correlation_id: "c", owner_proof: proof(w, "кот7", { ...body, name: "task.accept" }) });

  it("отчёт сменился между согласием и записью: задача остаётся на проверке", async () => {
    const { w, work } = await standing("touchid");
    w.touch.answers.push(async () => {
      await report(work);
      return "confirmed";
    });
    expect(await accept(w, work)).toMatchObject(MOVED);
    expect([taskRow(w.h, work.mine).phase, acceptances(w), w.touch.asked.length]).toEqual(["review", 0, 1]);
    // Новый показ — новый отпечаток.
    w.touch.answers.push("confirmed");
    expect(await accept(w, work)).toMatchObject({ status: "ok" });
  });

  it("отчёт сменился до вопроса: окно Mac не спрашивают", async () => {
    const { w, work } = await standing("touchid");
    const body = await sent(w, work);
    await report(work);
    expect(await send(w, body)).toMatchObject(MOVED);
    expect([w.touch.asked, taskRow(w.h, work.mine).phase]).toEqual([[], "review"]);
  });

  it("фраза: устаревший показ отклоняется и до фразы, и с подписью; отпечаток входит в подписанное", async () => {
    const { w, work } = await standing("phrase");
    const body = await sent(w, work);
    await report(work);
    expect(await send(w, body)).toMatchObject(MOVED);
    expect(await signed(w, body)).toMatchObject(MOVED);
    expect([taskRow(w.h, work.mine).phase, acceptances(w), sql(w.h).all("SELECT 1 FROM approval")]).toEqual(["review", 0, []]);
    const fresh = await sent(w, work);
    const swapped = { ...fresh, owner_proof: proof(w, "кот7", { ...body, command_id: fresh.command_id, name: "task.accept" }) };
    expect(await w.h.callRpc("task.accept", { ...swapped, correlation_id: "c" })).toMatchObject(denied("payload_mismatch"));
    expect(await signed(w, fresh)).toMatchObject({ status: "ok" });
  });

  it("без отпечатка и с чужим отпечатком приёмки нет; новая проверка тоже меняет показанное", async () => {
    const { w, work } = await standing("none");
    for (const payload of [{}, { shown_mark: "0".repeat(64) }]) {
      expect(await send(w, { ...(await sent(w, work)), payload })).toMatchObject(MOVED);
    }
    const body = await sent(w, work);
    await work.send("check.run");
    expect(await send(w, { ...body, expected_rev: taskRow(w.h, work.mine).rev })).toMatchObject(MOVED);
    expect([taskRow(w.h, work.mine).phase, acceptances(w)]).toEqual(["review", 0]);
  });

  it("повтор той же команды после записи отдаёт прежний исход, даже когда показанное уже другое", async () => {
    const { w, work } = await standing("none");
    const body = await sent(w, work);
    const first = await send(w, body);
    expect(first).toMatchObject({ status: "ok" });
    await report(work).catch(() => undefined);
    expect(await send(w, body)).toEqual(first);
    expect(acceptances(w)).toBe(1);
  });

  it("смена защиты: пятая неверная фраза тоже называет конец паузы", async () => {
    const w = await world();
    await change(w, { mode: "phrase", phrase: phraseOf("кот7") });
    for (let at = 0; at < 4; at += 1) expect(await change(w, { mode: "none" }, "чужая")).toEqual({ ok: false, code: "bad_signature" });
    expect(await change(w, { mode: "none" }, "чужая")).toEqual({ ok: false, code: "bad_signature", locked_until: expect.any(Number) });
  });
});
