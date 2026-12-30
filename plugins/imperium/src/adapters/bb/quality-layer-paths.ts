import { posix } from "node:path";

const extensions = [".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"];
const substitutions = new Map([
  [".mjs", [".mts", ".d.mts"]], [".cjs", [".cts", ".d.cts"]],
  [".js", [".ts", ".tsx", ".d.ts"]], [".jsx", [".tsx", ".d.ts"]],
]);
export const MAX_LAYER_QUERIES = 16_384;

export const relative = (path: string): boolean => /^(?:\.{1,2})(?:\/|$)/u.test(path);
export const within = (path: string, root: string): boolean => path === root || path.startsWith(root + "/");
export const folded = (path: string): string => path.normalize("NFC").toLowerCase().normalize("NFC");
export const withinDirectory = (path: string, root: string): boolean => within(folded(path), folded(root));

function treePath(source: string, specifier: string): string | undefined {
  if (specifier.length > 512 || /[\0\\]/u.test(specifier)) return undefined;
  const path = posix.normalize(posix.join(posix.dirname(source), specifier)).replace(/\/$/u, "");
  if (path === "." || path === ".." || path.startsWith("../")) return undefined;
  return path;
}

function candidates(path: string, ext: string): string[] {
  const substitute = substitutions.get(ext.toLowerCase());
  if (substitute) return [...substitute.map((ending) => path.slice(0, -ext.length) + ending), path];
  if (extensions.includes(ext.toLowerCase())) return [path];
  return [path, ...extensions.map((ending) => path + ending), ...extensions.map((ending) => path + "/index" + ending)];
}

function lookup(paths: readonly string[]) {
  const exact = new Set(paths);
  const variants = new Map<string, string | null>();
  for (const path of exact) {
    const key = folded(path);
    variants.set(key, variants.has(key) ? null : path);
  }
  return (names: readonly string[]): string | null | undefined => {
    const direct = names.find((name) => exact.has(name));
    if (direct !== undefined) return direct;
    const matches = new Set(names.map((name) => variants.get(folded(name))).filter((match) => match !== undefined));
    if (matches.size > 1 || matches.has(null)) return null;
    return matches.values().next().value;
  };
}

export function targetQuery(source: string, specifier: string) {
  if (!relative(specifier)) return undefined;
  const path = treePath(source, specifier);
  if (path === undefined) return undefined;
  const ext = posix.extname(path);
  return { candidates: candidates(path, ext), directory: ext ? null : path };
}

export function layerTree({ paths, directories }: { paths: readonly string[]; directories: readonly string[] }) {
  const file = lookup(paths);
  const directory = lookup(directories);
  return (source: string, specifier: string): string | undefined => {
    const query = targetQuery(source, specifier);
    if (query === undefined) return undefined;
    const target = file(query.candidates);
    if (target === undefined && query.directory !== null) return directory([query.directory]) ?? undefined;
    return target ?? undefined;
  };
}
