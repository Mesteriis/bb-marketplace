import { describe, expect, it } from "vitest";
import { createTestSigner, testVerifier } from "../../../../tests/support/federation-ed25519-test-crypto.ts";
import { utf8Decode } from "./canonical-json.ts";
import { signEnvelope, type Envelope } from "./envelope.ts";
import { verifyEnvelope, type InboxView, type VerifyContext } from "./verify.ts";

const SEED = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
const PEER_KEY = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const CONTROLLER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SELF = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FP = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Wire { readonly body: Uint8Array; readonly signature: string }

/** Приёмник: проверка → применение один раз; результат хранится в inbox. Всё состояние — три поля. */
function makeReceiver() {
  const state = { applied: [] as string[], last: 0, results: new Map<string, string>() };
  const inbox: InboxView = {
    lastChanSeq: () => state.last,
    seen: (_f, id) => (state.results.has(id) ? { result: state.results.get(id) } : undefined),
  };
  const ctx: VerifyContext = {
    selfClusterId: "c", selfNodeId: SELF, selfKeyFingerprint: FP, maxBytes: 1_048_576, knownEpoch: () => 1,
    peer: () => ({ nodeId: CONTROLLER, status: "admitted", publicKeyHex: PEER_KEY, scopes: new Set(["assignment"]) }),
    inbox, verifier: testVerifier,
  };
  return {
    state,
    receive(w: Wire): string {
      const r = verifyEnvelope(w.body, w.signature, ctx);
      if (!r.ok) return r.error.code === "Replay" ? `replay:${String(r.previous)}` : r.error.code;
      state.applied.push(r.envelope.msg_id);
      state.last = r.envelope.chan_seq;
      state.results.set(r.envelope.msg_id, `ack:${r.envelope.chan_seq}`);
      return "applied";
    },
  };
}

const signer = createTestSigner(SEED);
const message = (n: number): Wire => {
  const e = {
    proto: "imperium-fed/1", cluster_id: "c", from_node: CONTROLLER, to_node: SELF, to_key_fp: FP, epoch: 1, chan_seq: n,
    msg_id: `0194f0a0-7b1e-7c3d-8e2f-${String(n).padStart(12, "0")}`, kind: "assignment.offer", correlation_id: "x", payload: { n }, sent_source_ts: n,
  } as unknown as Envelope;
  const s = signEnvelope(e, signer);
  return { body: enc(s.body), signature: s.signature };
};

describe("fuzz: повторы и обрывы не меняют итог", () => {
  it("1000 случайных последовательностей с дублями и обрезками дают то же состояние, что чистая доставка", () => {
    const N = 6;
    const msgs = Array.from({ length: N }, (_, i) => message(i + 1));
    const clean = makeReceiver();
    msgs.forEach((m) => clean.receive(m));
    const cleanState = { applied: [...clean.state.applied], last: clean.state.last, results: [...clean.state.results] };
    expect(cleanState.applied).toHaveLength(N);

    for (let seed = 1; seed <= 1000; seed += 1) {
      const rand = rng(seed);
      const r = makeReceiver();
      const outcomes: string[] = [];
      for (let i = 0; i < N; i += 1) {
        const m = msgs[i] as Wire;
        // До первой доставки: мусор — обрывы тела, подпись обрезана или испорчена.
        for (let k = Math.floor(rand() * 3); k > 0; k -= 1) {
          const cut = Math.floor(rand() * m.body.length);
          const kind = Math.floor(rand() * 6);
          const text = utf8Decode(m.body) as string;
          const variant = (t: string): Wire => ({ body: enc(t), signature: m.signature });
          const junk: Wire =
            kind === 0 ? { body: m.body.slice(0, cut), signature: m.signature }
            : kind === 1 ? { body: m.body, signature: m.signature.slice(0, Math.floor(rand() * 127)) }
            : kind === 2 ? { body: m.body.slice(0, cut), signature: "" }
            // Неканонические тела с той же подписью: пробелы, дубль ключа, глубокая вложенность.
            : kind === 3 ? variant(text.replace(",", `,${" ".repeat(1 + Math.floor(rand() * 3))}`))
            : kind === 4 ? variant(text.replace('"epoch":1', '"epoch":1,"epoch":1'))
            : variant(text.replace(/"payload":\{"n":(\d+)\}/, (_x, n) => `"payload":{"d":${"[".repeat(seed % 100 === 0 ? 100000 : 1 + Math.floor(rand() * 3000))},"n":${n}}`));
          expect(r.receive(junk)).not.toBe("applied");
        }
        outcomes.push(r.receive(m));
        // После: повторы любого из уже доставленных (в том числе старых).
        for (let k = Math.floor(rand() * 4); k > 0; k -= 1) {
          const j = Math.floor(rand() * (i + 1));
          expect(r.receive(msgs[j] as Wire)).toMatch(/^replay:ack:\d+$/);
        }
      }
      expect(outcomes.every((o) => o === "applied"), `seed ${seed}`).toBe(true);
      expect({ applied: r.state.applied, last: r.state.last, results: [...r.state.results] }, `seed ${seed}`).toEqual(cleanState);
    }
  }, 60_000);
});
