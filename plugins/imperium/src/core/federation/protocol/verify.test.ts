import { describe, expect, it } from "vitest";
import { loadProtocolFixture } from "../../../../tests/support/federation-protocol-fixtures.ts";
import { createTestSigner, testVerifier } from "../../../../tests/support/federation-ed25519-test-crypto.ts";
import { canonicalize } from "./canonical-json.ts";
import { signEnvelope, type Envelope } from "./envelope.ts";
import { FED_ERROR_CODES, FED_ERRORS } from "./errors.ts";
import { verifyEnvelope, type InboxView, type PeerRecord, type SignatureVerifierPort, type VerifyContext } from "./verify.ts";

// Всё, что не вычисляется кодом, перенесено из tests/fixtures/protocol/assignment-offer.json вручную.
const SEED = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
const PEER_KEY = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const CONTROLLER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SELF = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SELF_FP = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const signer = createTestSigner(SEED);

const baseEnvelope = (over: Record<string, unknown> = {}): Envelope =>
  ({
    proto: "imperium-fed/1", cluster_id: "cluster-0001", from_node: CONTROLLER, to_node: SELF, to_key_fp: SELF_FP,
    epoch: 3, chan_seq: 7, msg_id: "0194f0a0-7b1e-7c3d-8e2f-123456789abc", kind: "assignment.offer",
    correlation_id: "0194f0a0-7b1e-7c3d-8e2f-123456789abd", payload: { dispatch_id: "dsp-1" }, sent_source_ts: 1766102400000, ...over,
  }) as unknown as Envelope;

interface Setup {
  peer?: Partial<PeerRecord> | null;
  epoch?: number;
  last?: number;
  seen?: Record<string, unknown>;
  maxBytes?: number;
  selfClusterId?: string | undefined;
}
function makeCtx(s: Setup = {}): { ctx: VerifyContext; verifyCalls: () => number } {
  let calls = 0;
  const verifier: SignatureVerifierPort = { verify: (...a) => { calls += 1; return testVerifier.verify(...a); } };
  const peer: PeerRecord | null =
    s.peer === null ? null : { nodeId: CONTROLLER, status: "admitted", publicKeyHex: PEER_KEY, scopes: new Set(["assignment"]), ...s.peer };
  const inbox: InboxView = {
    lastChanSeq: () => s.last ?? 6,
    seen: (_from, msgId) => (s.seen && msgId in s.seen ? { result: s.seen[msgId] } : undefined),
  };
  return {
    verifyCalls: () => calls,
    ctx: { selfClusterId: "selfClusterId" in s ? (s.selfClusterId as string) : "cluster-0001", selfNodeId: SELF, selfKeyFingerprint: SELF_FP, maxBytes: s.maxBytes ?? 1_048_576, knownEpoch: () => s.epoch ?? 3, peer: () => peer, inbox, verifier },
  };
}
const run = (e: Envelope, s: Setup = {}) => {
  const { body, signature } = signEnvelope(e, signer);
  const m = makeCtx(s);
  return { out: verifyEnvelope(enc(body), signature, m.ctx), calls: m.verifyCalls };
};
const code = (r: ReturnType<typeof verifyEnvelope>): string => (r.ok ? "ok" : r.error.code);

describe("подпись над каноническим JSON", () => {
  it("два порядка ключей дают одну подпись; литеральный вектор", () => {
    const a = baseEnvelope();
    const reordered = Object.fromEntries(Object.entries(a).reverse()) as unknown as Envelope;
    const s1 = signEnvelope(a, signer);
    const s2 = signEnvelope(reordered, signer);
    expect(s2).toEqual(s1);
    const fx = loadProtocolFixture("assignment-offer");
    const withExtra = signEnvelope({ ...baseEnvelope({ payload: fx.envelope.payload, x_trace: "t-1" }) }, signer);
    expect(withExtra.body).toBe(fx.canonical_body);
    expect(withExtra.signature).toBe(fx.signature);
  });

  it("подпись — 128 знаков hex, тело — каноническая строка", () => {
    const { body, signature } = signEnvelope(baseEnvelope(), signer);
    expect(signature).toMatch(/^[0-9a-f]{128}$/);
    expect(body).toBe(canonicalize(JSON.parse(body)));
  });
});

describe("порядок проверок ADR-0008 §3", () => {
  it("корректный конверт принимается", () => {
    const { out } = run(baseEnvelope());
    expect(out.ok).toBe(true);
  });

  it("больше лимита размера → отказ до проверки подписи", () => {
    const { out, calls } = run(baseEnvelope(), { maxBytes: 10 });
    expect(code(out)).toBe("CapacityExceeded");
    expect(calls()).toBe(0);
  });

  it("ровно лимит — проходит дальше; лимит+1 — отказ", () => {
    const { body, signature } = signEnvelope(baseEnvelope(), signer);
    const n = enc(body).length;
    expect(verifyEnvelope(enc(body), signature, makeCtx({ maxBytes: n }).ctx).ok).toBe(true);
    expect(code(verifyEnvelope(enc(body), signature, makeCtx({ maxBytes: n - 1 }).ctx))).toBe("CapacityExceeded");
  });

  it("не JSON, обрыв и не объект → BadSignature без вызова проверки подписи", () => {
    const { body, signature } = signEnvelope(baseEnvelope(), signer);
    for (const bytes of [enc(body.slice(0, 40)), enc("[]"), enc("null"), enc(""), new Uint8Array([0xff, 0xfe])]) {
      const m = makeCtx();
      expect(code(verifyEnvelope(bytes, signature, m.ctx))).toBe("BadSignature");
      expect(m.verifyCalls()).toBe(0);
    }
  });

  it("proto ≠ imperium-fed/1 → UnsupportedProtocol (и когда proto нет)", () => {
    for (const proto of ["imperium-fed/2", "imperium-fed/1.0", "IMPERIUM-FED/1", 1]) {
      const { out, calls } = run(baseEnvelope({ proto }));
      expect(code(out)).toBe("UnsupportedProtocol");
      expect(calls()).toBe(0);
    }
    const noProto = baseEnvelope() as unknown as Record<string, unknown>;
    delete noProto.proto;
    expect(code(run(noProto as unknown as Envelope).out)).toBe("UnsupportedProtocol");
  });

  it("чужой to_node или to_key_fp → WrongRecipient раньше проверки допуска и подписи", () => {
    for (const over of [{ to_node: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }, { to_key_fp: "f".repeat(64) }]) {
      const { out, calls } = run(baseEnvelope(over), { peer: { status: "revoked" } });
      expect(code(out)).toBe("WrongRecipient");
      expect(calls()).toBe(0);
    }
  });

  it("F-07: чужой cluster_id при верной подписи допущенного узла → WrongRecipient; до допуска и подписи", () => {
    for (const foreign of ["cluster-0002", "CLUSTER-0001", "cluster-0001 ", ""]) {
      const ok = run(baseEnvelope({ cluster_id: foreign }));
      // пустой cluster_id не проходит разбор формы (BadSignature) — это прежнее поведение; остальные доходят до шага адресата
      expect(code(ok.out)).toBe(foreign === "" ? "BadSignature" : "WrongRecipient");
      expect(ok.calls()).toBe(0);
      if (foreign === "") continue;
      for (const status of ["pending", "revoked", "quarantined"] as const) {
        const r = run(baseEnvelope({ cluster_id: foreign }), { peer: { status } });
        expect(code(r.out)).toBe("WrongRecipient");
        expect(r.calls()).toBe(0);
      }
      expect(code(run(baseEnvelope({ cluster_id: foreign }), { peer: null }).out)).toBe("WrongRecipient");
    }
  });

  it("F-07: отказ по cluster_id несёт только код и ключ, без деталей", () => {
    const { out } = run(baseEnvelope({ cluster_id: "cluster-0002" }));
    if (out.ok) throw new Error("ожидался отказ");
    expect(Object.keys(out.error).sort()).toEqual(["code", "i18nKey", "retryable"]);
    expect(out.error.code).toBe("WrongRecipient");
    expect(JSON.stringify(out.error)).not.toContain("cluster-0001");
    expect(JSON.stringify(out.error)).not.toContain("cluster-0002");
    expect("previous" in out).toBe(false);
  });

  it("R-01/M6/M7: пустой или отсутствующий selfClusterId — отказ, а не «подходит любой кластер»", () => {
    for (const selfClusterId of ["", undefined]) {
      for (const cluster of ["cluster-0001", "cluster-0002", "c"]) {
        const r = run(baseEnvelope({ cluster_id: cluster }), { selfClusterId });
        expect(code(r.out)).toBe("WrongRecipient");
        expect(r.calls()).toBe(0);
      }
    }
  });

  it("M9: NFC и NFD формы cluster_id различны (нормализации нет)", () => {
    const nfc = "caf\u00e9-1";
    const nfd = "cafe\u0301-1";
    expect(nfc).not.toBe(nfd);
    expect(code(run(baseEnvelope({ cluster_id: nfd }), { selfClusterId: nfc }).out)).toBe("WrongRecipient");
    expect(code(run(baseEnvelope({ cluster_id: nfc }), { selfClusterId: nfd }).out)).toBe("WrongRecipient");
    expect(code(run(baseEnvelope({ cluster_id: nfc }), { selfClusterId: nfc }).out)).toBe("ok");
  });

  it("R-04: граничные значения cluster_id → WrongRecipient; нет поля или не строка → BadSignature", () => {
    for (const foreign of [" cluster-0001", "cluster-0001 ", "cluster-0001\n", "Cluster-0001", "cluster-0001".repeat(10_000)]) {
      const r = run(baseEnvelope({ cluster_id: foreign }));
      expect(code(r.out)).toBe("WrongRecipient");
      expect(r.calls()).toBe(0);
    }
    const missing = baseEnvelope() as unknown as Record<string, unknown>;
    delete missing.cluster_id;
    expect(code(run(missing as unknown as Envelope).out)).toBe("BadSignature");
    for (const bad of [1, null, true, ["cluster-0001"], { id: "cluster-0001" }]) {
      expect(code(run(baseEnvelope({ cluster_id: bad })).out)).toBe("BadSignature");
    }
  });

  it("F-07: свой cluster_id — прежнее поведение (принят, подпись проверена один раз)", () => {
    const { out, calls } = run(baseEnvelope({ cluster_id: "cluster-0001" }));
    expect(code(out)).toBe("ok");
    expect(calls()).toBe(1);
  });

  it("отправитель: неизвестен/ожидает → NotAdmitted, revoked → Revoked, quarantined → Quarantined; подпись не проверяется", () => {
    const cases: [Setup, string][] = [
      [{ peer: null }, "NotAdmitted"],
      [{ peer: { status: "pending" } }, "NotAdmitted"],
      [{ peer: { status: "revoked" } }, "Revoked"],
      [{ peer: { status: "quarantined" } }, "Quarantined"],
    ];
    for (const [setup, expected] of cases) {
      const { out, calls } = run(baseEnvelope(), setup);
      expect(code(out)).toBe(expected);
      expect(calls()).toBe(0);
    }
  });

  it("неверная подпись → BadSignature раньше epoch и replay", () => {
    const { body, signature } = signEnvelope(baseEnvelope({ epoch: 1 }), signer);
    const wrong = (signature[0] === "0" ? "1" : "0") + signature.slice(1);
    const m = makeCtx({ epoch: 3, seen: { "0194f0a0-7b1e-7c3d-8e2f-123456789abc": "x" } });
    expect(code(verifyEnvelope(enc(body), wrong, m.ctx))).toBe("BadSignature");
    for (const bad of ["", "zz", signature.slice(0, 126), signature.toUpperCase(), signature + "00"]) {
      expect(code(verifyEnvelope(enc(body), bad, makeCtx().ctx))).toBe("BadSignature");
    }
  });

  it("подпись чужого ключа и изменённое после подписи тело → BadSignature", () => {
    const other = createTestSigner("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb");
    const foreign = signEnvelope(baseEnvelope(), other);
    expect(code(verifyEnvelope(enc(foreign.body), foreign.signature, makeCtx().ctx))).toBe("BadSignature");
    const { body, signature } = signEnvelope(baseEnvelope(), signer);
    expect(code(verifyEnvelope(enc(body.replace("dsp-1", "dsp-2")), signature, makeCtx().ctx))).toBe("BadSignature");
  });

  it("epoch меньше известной → StaleEpoch (раньше replay); равная и большая проходят", () => {
    expect(code(run(baseEnvelope({ epoch: 2 }), { seen: { "0194f0a0-7b1e-7c3d-8e2f-123456789abc": "r" } }).out)).toBe("StaleEpoch");
    expect(run(baseEnvelope({ epoch: 3 })).out.ok).toBe(true);
    expect(run(baseEnvelope({ epoch: 4 })).out.ok).toBe(true);
  });

  it("повторный msg_id → Replay и прежний результат из inbox", () => {
    const { out } = run(baseEnvelope(), { seen: { "0194f0a0-7b1e-7c3d-8e2f-123456789abc": { answer: "прежний" } } });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.error.code).toBe("Replay");
    expect(out.previous).toEqual({ answer: "прежний" });
  });

  it("chan_seq не больше последнего принятого → Replay; пропуск вперёд допустим", () => {
    expect(code(run(baseEnvelope({ chan_seq: 6 })).out)).toBe("Replay");
    expect(code(run(baseEnvelope({ chan_seq: 1 })).out)).toBe("Replay");
    expect(code(run(baseEnvelope({ chan_seq: 7 })).out)).toBe("ok");
    expect(code(run(baseEnvelope({ chan_seq: 9 })).out)).toBe("ok");
  });

  it("узел без нужного scope → OutOfScope", () => {
    expect(code(run(baseEnvelope(), { peer: { scopes: new Set(["attempt"]) } }).out)).toBe("OutOfScope");
    expect(code(run(baseEnvelope({ kind: "hello" }), { peer: { scopes: new Set() } }).out)).toBe("ok");
  });
});

describe("kind и неизвестные поля", () => {
  it("неизвестный kind с required:true → UnsupportedKind", () => {
    expect(code(run(baseEnvelope({ kind: "future.thing", required: true })).out)).toBe("UnsupportedKind");
  });

  it("неизвестный kind без required принимается и помечается; поля сохраняются как есть", () => {
    const { out } = run(baseEnvelope({ kind: "future.thing", x_future: { b: [1, 2], a: null } }));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.unknownKind).toBe(true);
    expect(out.raw.x_future).toEqual({ b: [1, 2], a: null });
  });

  it("известный kind с required:true принимается; семейства artifact.* и git.* известны", () => {
    expect(code(run(baseEnvelope({ required: true })).out)).toBe("ok");
    expect(code(run(baseEnvelope({ kind: "artifact.chunk" }), { peer: { scopes: new Set(["artifact"]) } }).out)).toBe("ok");
    expect(run(baseEnvelope({ kind: "artifact.chunk" }), { peer: { scopes: new Set(["artifact"]) } }).out).toMatchObject({ unknownKind: false });
  });
});

describe("форма конверта", () => {
  it("поле неверного типа или формата → BadSignature (конверт не опознан)", () => {
    const bad: Record<string, unknown>[] = [
      { epoch: -1 }, { epoch: 1.5 }, { epoch: "3" }, { chan_seq: 0 }, { msg_id: "not-a-uuid" },
      { msg_id: "0194f0a0-7b1e-4c3d-8e2f-123456789abc" }, { to_key_fp: "ABC" }, { kind: "" }, { from_node: 5 }, { payload: [] }, { required: "yes" },
    ];
    for (const over of bad) expect(code(run(baseEnvelope(over)).out), JSON.stringify(over)).toBe("BadSignature");
  });
});

describe("фикстура assignment.offer", () => {
  const fx = loadProtocolFixture("assignment-offer");

  it("сообщение фикстуры → состояние участника, записанное в фикстуре", () => {
    const m = makeCtx({ epoch: fx.receiver.known_epoch, last: fx.receiver.last_chan_seq_from_peer, peer: { scopes: new Set(fx.peer.scopes) } });
    const out = verifyEnvelope(enc(fx.canonical_body), fx.signature, m.ctx);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.unknownKind).toBe(fx.expected.verify.unknown_kind);
    for (const f of fx.expected.verify.preserved_unknown_fields) expect(out.raw[f]).toBe(fx.envelope[f]);
    // Мини-редьюсер только для этого теста: настоящий участник — P31-06.
    const state = {
      last_chan_seq_from_peer: out.envelope.chan_seq,
      seen_msg_ids: [out.envelope.msg_id],
      assignments: { [(out.envelope.payload as { assignment_id: string }).assignment_id]: {
        dispatch_id: (out.envelope.payload as { dispatch_id: string }).dispatch_id, state: "offered",
        epoch: (out.envelope.payload as { epoch: number }).epoch, fence: (out.envelope.payload as { fence: number }).fence } },
    };
    expect(state).toEqual(fx.expected.participant_state);
  });

  it("то же сообщение со вторым приёмом и после chan_seq=7 → Replay", () => {
    const m = makeCtx({ epoch: 3, last: 7, peer: { scopes: new Set(["assignment"]) } });
    expect(code(verifyEnvelope(enc(fx.canonical_body), fx.signature, m.ctx))).toBe("Replay");
  });
});

// Подпись покрывает полученные байты: тело обязано быть каноническим (RFC 8785) и без дублей ключей.
describe("каноничность тела (F-01)", () => {
  const withPayload = (payload: Record<string, unknown>) => signEnvelope(baseEnvelope({ payload }), signer);
  const probe = (body: string, signature: string, setup: Setup = {}) => {
    const m = makeCtx(setup);
    return { out: verifyEnvelope(enc(body), signature, m.ctx), calls: m.verifyCalls };
  };

  it("каноническое тело с той же подписью принимается (контроль)", () => {
    const { body, signature } = withPayload({ n: 0 });
    expect(probe(body, signature).out.ok).toBe(true);
  });

  it("пробелы и переводы строки → BadSignature", () => {
    const { body, signature } = signEnvelope(baseEnvelope(), signer);
    for (const text of [JSON.stringify(JSON.parse(body), null, 1), body.replace(",", ", "), `${body}\n`, ` ${body}`]) {
      const { out, calls } = probe(text, signature);
      expect(code(out)).toBe("BadSignature");
      expect(calls()).toBe(0);
    }
  });

  it("дубль ключа (последний побеждает в JSON.parse) → BadSignature", () => {
    const { body, signature } = signEnvelope(baseEnvelope(), signer);
    expect(body).toContain('"epoch":3');
    expect(code(probe(body.replace('"epoch":3', '"epoch":1,"epoch":3'), signature).out)).toBe("BadSignature");
    expect(code(probe(body.replace('"epoch":3', '"epoch":3,"epoch":1'), signature).out)).toBe("BadSignature");
    const inner = withPayload({ dispatch_id: "d1" });
    expect(code(probe(inner.body.replace('"dispatch_id":"d1"', '"dispatch_id":"EVIL","dispatch_id":"d1"'), inner.signature).out)).toBe("BadSignature");
  });

  it("-0, лишняя точность, экспонента, ведущие нули/плюс → BadSignature", () => {
    const zero = withPayload({ n: 0 });
    expect(code(probe(zero.body.replace('"n":0', '"n":-0'), zero.signature).out)).toBe("BadSignature");
    const big = withPayload({ n: 9007199254740991 });
    expect(big.body).toContain('"n":9007199254740991');
    expect(probe(big.body, big.signature).out.ok).toBe(true);
    for (const alt of ["9007199254740992", "9007199254740993", "9.007199254740991e15", "9007199254740991.0", "9007199254740991e0"]) {
      expect(code(probe(big.body.replace("9007199254740991", alt), big.signature).out), alt).toBe("BadSignature");
    }
  });

  it("целое вне ±(2^53−1) в каноническом и подписанном теле → BadSignature до проверки подписи (ADR-0008 §3: большие целые — строками)", () => {
    for (const n of ["9007199254740992", "-9007199254740992", "1e+21", "12345678901234567890"]) {
      const text = signEnvelope(baseEnvelope({ payload: { n: 1 } }), signer).body.replace('"n":1', `"n":${n}`);
      const m = makeCtx();
      expect(code(verifyEnvelope(enc(text), signer.sign(enc(text)), m.ctx)), n).toBe("BadSignature");
      expect(m.verifyCalls(), n).toBe(0);
    }
    const ok = signEnvelope(baseEnvelope({ payload: { a: -9007199254740991, b: 0.5, c: "9007199254740993" } }), signer);
    expect(verifyEnvelope(enc(ok.body), ok.signature, makeCtx().ctx).ok).toBe(true);
    expect(() => signEnvelope(baseEnvelope({ payload: { n: 9007199254740992 } }), signer)).toThrow();
  });

  it("экранированный ключ или значение там, где канон пишет символ → BadSignature", () => {
    const { body, signature } = signEnvelope(baseEnvelope(), signer);
    expect(code(probe(body.replace('"kind"', '"\\u006bind"'), signature).out)).toBe("BadSignature");
    expect(code(probe(body.replace("assignment.offer", "assignment\\u002eoffer"), signature).out)).toBe("BadSignature");
  });

  it("порядок ключей в теле не канонический → BadSignature", () => {
    const { body, signature } = signEnvelope(baseEnvelope(), signer);
    const swapped = JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(body)).reverse()));
    expect(swapped).not.toBe(body);
    expect(code(probe(swapped, signature).out)).toBe("BadSignature");
  });
});

describe("верификатор не бросает (F-02)", () => {
  const signedBody = () => signEnvelope(baseEnvelope(), signer);
  const deep = (n: number) => {
    const { body, signature } = signedBody();
    return { body: body.replace('{"dispatch_id":"dsp-1"}', `{"a":${"[".repeat(n)}${"]".repeat(n)}}`), signature };
  };

  it("вложенность 100000 → BadSignature без исключения и без вызова проверки подписи", () => {
    const { body, signature } = deep(100000);
    expect(body.length).toBeLessThan(1_048_576);
    const m = makeCtx();
    expect(code(verifyEnvelope(enc(body), signature, m.ctx))).toBe("BadSignature");
    expect(m.verifyCalls()).toBe(0);
  });

  it("глубина: общая 64 принимается, 65 → BadSignature", () => {
    const nested = (n: number): unknown => { let v: unknown = 1; for (let i = 0; i < n; i += 1) v = [v]; return v; };
    // конверт — уровень 1, payload — 2, остальное — массивы
    const ok = signEnvelope(baseEnvelope({ payload: { a: nested(62) } }), signer);
    expect(verifyEnvelope(enc(ok.body), ok.signature, makeCtx().ctx).ok).toBe(true);
    const { body, signature } = deep(63);
    expect(code(verifyEnvelope(enc(body), signature, makeCtx().ctx))).toBe("BadSignature");
  });

  it("1e999 в теле → BadSignature, а не CanonicalJsonError", () => {
    const { body, signature } = signedBody();
    const m = makeCtx();
    expect(code(verifyEnvelope(enc(body.replace('"dsp-1"', "1e999")), signature, m.ctx))).toBe("BadSignature");
    expect(m.verifyCalls()).toBe(0);
  });

  it("одиночный суррогат в строке → BadSignature", () => {
    const { body, signature } = signedBody();
    expect(code(verifyEnvelope(enc(body.replace("dsp-1", "\\ud800")), signature, makeCtx().ctx))).toBe("BadSignature");
  });

  it("порт подписи бросает → BadSignature", () => {
    const { body, signature } = signedBody();
    const m = makeCtx();
    const ctx: VerifyContext = { ...m.ctx, verifier: { verify: () => { throw new Error("boom"); } } };
    expect(code(verifyEnvelope(enc(body), signature, ctx))).toBe("BadSignature");
  });

  it("сбой источников состояния (peer, inbox, knownEpoch) → PeerInternal, а не исключение", () => {
    const { body, signature } = signedBody();
    const m = makeCtx();
    const boom = () => { throw new Error("boom"); };
    for (const ctx of [
      { ...m.ctx, peer: boom }, { ...m.ctx, knownEpoch: boom },
      { ...m.ctx, inbox: { lastChanSeq: boom, seen: () => undefined } }, { ...m.ctx, inbox: { lastChanSeq: () => 0, seen: boom } },
    ] as VerifyContext[]) {
      expect(code(verifyEnvelope(enc(body), signature, ctx))).toBe("PeerInternal");
    }
  });

  it("любой вход → результат: 3000 случайных тел и подписей, зерно фиксировано", () => {
    let a = 20260101;
    const rand = (): number => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
    const { body, signature } = signedBody();
    const bytes = enc(body);
    const pieces = ['{"a":', "1e999", "-0", "[", "]", "{", "}", '"\\ud800"', '"\\u0000"', "9007199254740993", ",", ":", "null", '"payload"', '"epoch"'];
    let rejected = 0;
    for (let i = 0; i < 3000; i += 1) {
      let input: Uint8Array;
      const mode = Math.floor(rand() * 5);
      if (mode === 0) input = Uint8Array.from({ length: Math.floor(rand() * 64) }, () => Math.floor(rand() * 256));
      else if (mode === 1) { input = bytes.slice(); input[Math.floor(rand() * input.length)] = Math.floor(rand() * 256); }
      else if (mode === 2) input = bytes.slice(0, Math.floor(rand() * bytes.length));
      else if (mode === 3) input = enc(Array.from({ length: Math.floor(rand() * 12) }, () => pick(pieces)).join(""));
      else input = enc(body.replace('{"dispatch_id":"dsp-1"}', `{"a":${pick(pieces)}${"[".repeat(Math.floor(rand() * 200))}${"]".repeat(Math.floor(rand() * 200))}}`));
      const sig = rand() < 0.5 ? signature : pick(["", "zz", signature.slice(1), signature.toUpperCase()]);
      let r: ReturnType<typeof verifyEnvelope> | undefined;
      expect(() => { r = verifyEnvelope(input, sig, makeCtx().ctx); }, `iteration ${i}`).not.toThrow();
      if (r !== undefined && !r.ok) { rejected += 1; expect(FED_ERROR_CODES).toContain(r.error.code); }
    }
    expect(rejected).toBeGreaterThan(2900);
  });
});

describe("размер и подпись на уровне формы", () => {
  it("слишком большой конверт не retryable; ёмкость узла остаётся retryable (F-04)", () => {
    const { out } = run(baseEnvelope(), { maxBytes: 10 });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.error.code).toBe("CapacityExceeded");
    expect(out.error.retryable).toBe(false);
    expect(FED_ERRORS.CapacityExceeded.retryable).toBe(true);
  });

  it("подпись неверной длины или регистра не доходит до порта проверки (Q-03)", () => {
    const { body, signature } = signEnvelope(baseEnvelope(), signer);
    for (const bad of [signature.slice(0, 127), signature + "0", signature.toUpperCase(), `${signature.slice(0, 127)}g`, ` ${signature.slice(1)}`, ""]) {
      const m = makeCtx();
      expect(code(verifyEnvelope(enc(body), bad, m.ctx))).toBe("BadSignature");
      expect(m.verifyCalls(), JSON.stringify(bad)).toBe(0);
    }
  });

  it("тело с короткой формой UTF-8 → BadSignature без вызова проверки подписи (Q-03)", () => {
    const { body, signature } = signEnvelope(baseEnvelope(), signer);
    const raw = enc(body);
    const i = raw.indexOf("a".charCodeAt(0));
    const bad = Uint8Array.from([...raw.slice(0, 0), 0xc1, 0xa1, ...raw.slice(i + 1)]);
    const m = makeCtx();
    expect(code(verifyEnvelope(bad, signature, m.ctx))).toBe("BadSignature");
    expect(m.verifyCalls()).toBe(0);
  });
});
