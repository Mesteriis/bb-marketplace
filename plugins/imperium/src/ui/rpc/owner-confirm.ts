// T1556, T1558: порт режима подтверждения для настроек окна. Фраза дальше этого файла не уходит: сюда приходит строка, на
// сервер — открытый ключ и подпись.
import { newCommandId } from "../command-id.ts";
import { hearConfirm } from "../owner/confirm-mode.ts";
import { proveByPhrase } from "../owner/confirm-proof.ts";
import { publicKey } from "../owner/crypto.ts";
import { newKdf, phraseSeed, tooShort } from "../owner/phrase.ts";
import type { ConfirmChange, ConfirmChanged, OwnerConfirmPort, OwnerConfirmState } from "../ports.ts";
import { sessionContext } from "./owner-session.ts";
import { answered, ask, PRESENCE_TIMEOUT_MS, type PanelRpc } from "./panel-rpc.ts";

const CHANGE = "owner.confirm.set";
type Failed = Extract<ConfirmChanged, { ok: false }>;
const failed = (code: Failed["code"]): Failed => ({ ok: false, code });

async function keyOf(phrase: string, kdf_params: ReturnType<typeof newKdf>) {
  const seed = await phraseSeed(phrase, kdf_params);
  try {
    return publicKey(seed);
  } finally {
    seed.fill(0);
  }
}

async function newPhrase(phrase: string) {
  const kdf_params = newKdf();
  return { public_key: await keyOf(phrase, kdf_params), kdf_params };
}

type Answer = { readonly ok?: unknown; readonly code?: unknown; readonly params?: { readonly method?: unknown; readonly reason?: unknown; readonly asking?: unknown }; readonly locked_until?: unknown };

/** Отказ сервера словами порта: лишнее из ответа не выносится. */
function refusalOf(answer: Answer): Failed {
  const { method, reason, asking } = answer.params ?? {};
  return {
    ok: false, code: String(answer.code) as Failed["code"],
    ...(method === "phrase" || method === "touchid" ? { method } : {}),
    ...(typeof reason === "string" ? { reason: reason as NonNullable<Failed["reason"]> } : {}),
    ...(typeof asking === "string" ? { asking } : {}),
    ...(typeof answer.locked_until === "number" ? { lockedUntil: answer.locked_until } : {}),
  };
}

type Body = Readonly<Record<string, unknown>>;
interface Payload {
  readonly mode: ConfirmChange["mode"];
  readonly phrase?: Awaited<ReturnType<typeof newPhrase>>;
  readonly by?: "system";
}
/** Смена, какой она уходит на сервер, без доказательства. */
interface Command {
  readonly command_id: string;
  readonly payload: Payload;
}

/** Тело смены: новый ключ выводится только для фразы, забытая фраза доказывается окном Mac. */
const payloadOf = async ({ mode, phrase, forgot }: ConfirmChange): Promise<Payload> => ({
  mode, ...(mode === "phrase" ? { phrase: await newPhrase(phrase!) } : {}), ...(forgot === true ? { by: "system" as const } : {}),
});

/** Та же ли это просьба; фраза не хранится — сверяется выведенный из неё ключ. */
async function repeats({ mode, phrase: key, by }: Payload, change: ConfirmChange): Promise<boolean> {
  if (mode !== change.mode || (by === "system") !== (change.forgot === true)) return false;
  return key === undefined || (await keyOf(change.phrase!, key.kdf_params)) === key.public_key;
}

/** Подпись прежней фразой, когда владелец её назвал; без неё поля в команде нет. */
async function proofOf(rpc: PanelRpc, { current, forgot }: ConfirmChange, { command_id, payload }: Command): Promise<Body | Failed> {
  if (current === undefined || forgot === true) return {};
  const proved = await proveByPhrase(await sessionContext(rpc), current, { command_id, name: CHANGE, scope: {}, payload });
  return proved.ok ? { owner_proof: proved.proof } : failed(proved.code === "changed" ? "unreachable" : proved.code);
}

async function send(rpc: PanelRpc, mode: ConfirmChange["mode"], body: Body): Promise<ConfirmChanged> {
  const reply = await ask(rpc, CHANGE, body, PRESENCE_TIMEOUT_MS);
  const answer = reply.replied ? (reply.value as Answer | null | undefined) : undefined;
  if (typeof answer?.ok !== "boolean") return failed("unreachable");
  if (!answer.ok) return refusalOf(answer);
  hearConfirm({ confirm: mode });
  return { ok: true, mode };
}

export function ownerConfirmPort(rpc: PanelRpc): OwnerConfirmPort {
  /** Смена без ответа: та же просьба уходит тем же телом и id, и сервер отдаёт записанный исход (D1228). */
  let unanswered: Command | undefined;

  async function set(change: ConfirmChange): Promise<ConfirmChanged> {
    if (change.mode === "phrase" && (change.phrase === undefined || tooShort(change.phrase))) return failed("phrase_too_short");
    const command = unanswered !== undefined && (await repeats(unanswered.payload, change))
      ? unanswered : { command_id: newCommandId(), payload: await payloadOf(change) };
    // Подпись всегда свежая: записанную смену сервер узнаёт до неё, незаписанную проверяет по ней.
    const proof = await proofOf(rpc, change, command);
    if ("ok" in proof) return proof as Failed;
    unanswered = command;
    const done = await send(rpc, change.mode, { ...command, ...proof });
    if (done.ok || done.code !== "unreachable") unanswered = undefined;
    return done;
  }

  return {
    async read() {
      const state = await answered<OwnerConfirmState>(rpc, "owner.confirm.read", {});
      hearConfirm({ confirm: state.mode });
      return state;
    },
    // Обрыв при выводе ключа или чтении контекста — тот же «нет ответа»; причина не выносится.
    set: (change) => set(change).catch(() => failed("unreachable")),
  };
}

