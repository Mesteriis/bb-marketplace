// A bound on what the plugin leaves in localStorage: keys named by thread or
// block (`bb.genui.sheet:<thread>`, `<block>:answers`, the auto-opened mark)
// are otherwise never removed, and a full storage makes every later write fail
// quietly. Each namespace keeps its keys in use order in one index key and
// drops the least recently used past its limit.
const INDEX_PREFIX = "bb.genui.lru:";

const indexes = new Map<string, string[]>();

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The namespace's keys, oldest first: its saved index, else the keys already in storage (their order is unknown). */
function load(store: Storage, namespace: string, owns: (key: string) => boolean): string[] {
  const known = indexes.get(namespace);
  if (known !== undefined) return known;
  let keys: string[] = [];
  try {
    const saved: unknown = JSON.parse(store.getItem(INDEX_PREFIX + namespace) ?? "null");
    if (Array.isArray(saved)) keys = saved.filter((key): key is string => typeof key === "string");
  } catch {
    // Damaged: rebuilt below.
  }
  if (keys.length === 0) {
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key !== null && owns(key)) keys.push(key);
    }
  }
  indexes.set(namespace, keys);
  return keys;
}

/**
 * Notes that `key` was just written or read in `namespace`. Past `limit`
 * keys the least recently used ones are removed from storage. `owns` tells
 * which keys already in storage belong to the namespace, for those written
 * before tracking began.
 */
export function trackKey(namespace: string, key: string, limit: number, owns: (key: string) => boolean = () => false): void {
  const store = storage();
  if (store === null) return;
  const keys = load(store, namespace, owns);
  // The key in use again and again is already last: nothing to change.
  if (keys.at(-1) === key && keys.length <= limit) return;
  const at = keys.indexOf(key);
  if (at !== -1) keys.splice(at, 1);
  keys.push(key);
  while (keys.length > limit) {
    const oldest = keys.shift()!;
    try {
      store.removeItem(oldest);
    } catch {
      // Unavailable: dropped from the index all the same.
    }
  }
  try {
    store.setItem(INDEX_PREFIX + namespace, JSON.stringify(keys));
  } catch {
    // Storage full: the index is kept for this page.
  }
}
