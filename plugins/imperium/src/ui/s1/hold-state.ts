// The sections `hold`, `node`, `start` and `environment` of the diagnostics as the release needs them (P4-14 (9)). They
// come from outside: a shape that is not known is said to be unknown, never «nothing is held».
export interface HoldState {
  readonly pending: number;
  readonly unknown: number;
  readonly heldIds: readonly string[];
  readonly heldHash: string | null;
  /** What the effects and the mode hold together (D929). */
  readonly heldCount: number;
  /** Corrupt rows (D748): never sent and in neither the list nor the fingerprint; null: the server does not say. */
  readonly unreadable: number | null;
  /** Obligations to stop (D810): they wait in the queue and are not effects; null: the server does not say. */
  readonly stopRequests: number | null;
  /** The tasks of the held launches, as far as the server names them (D1186). */
  readonly tasks: readonly { readonly taskId: string; readonly title: string }[];
}

/** The hold is on; "unread": what waits is not known. */
export type Hold = HoldState | "unread";

export interface HostRecord {
  readonly hostId: string;
  readonly envMode: string;
  readonly isolation: string;
  readonly topologyChecked: boolean;
}

/** What the owner signs and what the start of this run looks like. */
export interface ReleaseState {
  readonly hold: HoldState & { readonly heldHash: string };
  readonly bootId: string;
  /** Records of this start only. */
  readonly hosts: readonly HostRecord[];
}

type Fields = Readonly<Record<string, unknown>>;

const fields = (value: unknown): Fields => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : {});
const count = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const texts = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((one) => typeof one === "string");

const tasksOf = (value: unknown): HoldState["tasks"] => (Array.isArray(value) ? value : []).flatMap((one) => {
  const { taskId, title } = fields(one);
  return typeof taskId === "string" && typeof title === "string" ? [{ taskId, title }] : [];
});

/** The hold as the server says it, when it is on; null: it is off or the section does not say. */
export function holdOf(diagnostics: unknown): Hold | null {
  const { held, pending, unknown, heldIds, heldHash, heldCount, unreadable, stopRequests, tasks } = fields(fields(diagnostics)["hold"]);
  if (held !== true) return null;
  if (!count(pending) || !count(unknown) || !count(heldCount) || !texts(heldIds)) return "unread";
  return {
    pending, unknown, heldIds, heldCount,
    heldHash: typeof heldHash === "string" && heldHash !== "" ? heldHash : null,
    unreadable: texts(unreadable) ? unreadable.length : null,
    stopRequests: count(stopRequests) ? stopRequests : null,
    tasks: tasksOf(tasks),
  };
}

/** Why the release is not offered; null: it is. */
export function releaseBarrier(diagnostics: unknown): "notAdmitted" | "ownerClosed" | null {
  const { node, ownerProofEnabled } = fields(diagnostics);
  if (fields(node)["admitted"] !== true) return "notAdmitted";
  return ownerProofEnabled === true ? null : "ownerClosed";
}

/** The words of a barrier; without rituals nobody is told to admit a node: it admits itself (D1193). */
export const barrierKey = (barrier: "notAdmitted" | "ownerClosed", unasked: boolean) =>
  barrier === "notAdmitted" && unasked ? "s1.hold.notReady" as const : `s1.hold.${barrier}` as const;

export type ReleaseBlock = "held" | "corrupt" | "unexplained";

/**
 * Why the shown list may not be signed. The slice releases only an empty list, with no corrupt row and with every
 * waiting row accounted for by what is shown.
 */
export function releaseBlocks({ pending, heldIds, heldCount, unreadable, stopRequests }: HoldState): readonly ReleaseBlock[] {
  const unexplained = unreadable !== null && pending !== heldIds.length + unreadable + (stopRequests ?? 0);
  return [
    ...(heldIds.length > 0 || heldCount > 0 ? ["held" as const] : []),
    ...(unreadable === 0 ? [] : ["corrupt" as const]),
    ...(unexplained ? ["unexplained" as const] : []),
  ];
}

/** A record that does not name whether it is of this start says nothing about this start. */
const isRecord = (row: unknown): row is HostRecord & { readonly current: boolean } => {
  const { hostId, envMode, isolation, topologyChecked, current } = fields(row);
  return typeof current === "boolean" && typeof hostId === "string" && typeof envMode === "string" && typeof isolation === "string"
    && typeof topologyChecked === "boolean";
};

export function releaseStateOf(diagnostics: unknown): ReleaseState | null {
  const hold = holdOf(diagnostics);
  const bootId = fields(fields(diagnostics)["start"])["bootId"];
  const environment = fields(diagnostics)["environment"];
  if (hold === null || hold === "unread" || hold.heldHash === null || typeof bootId !== "string" || bootId === "") return null;
  if (!Array.isArray(environment) || !environment.every(isRecord)) return null;
  return { hold: { ...hold, heldHash: hold.heldHash }, bootId, hosts: environment.filter((row) => row.current) };
}
