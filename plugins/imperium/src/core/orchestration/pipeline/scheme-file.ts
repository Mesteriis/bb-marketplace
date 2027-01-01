import { maskSecrets } from "../../context/sensitive/mask.ts";
import { applyChanges, resolveScheme, schemeShape, type Scheme, type SchemeChange } from "../../domain/project-scheme.ts";

type SchemeRead = { readonly ok: true; readonly scheme: Scheme } | { readonly ok: false; readonly problems: readonly string[] };
const fields = (path: readonly PropertyKey[]): string => path.reduce<string>((name, key) =>
  typeof key === "number" ? `${name}[${key}]` : [name, String(key)].filter(Boolean).join("."), "");

function readJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

function secretKeys(scheme: Scheme): string[] {
  return [
    ...scheme.blocks.flatMap(({ key }, i) => maskSecrets(key).masked ? [`blocks[${i}].key: значение похоже на секрет`] : []),
    ...scheme.rules.flatMap(({ from, to }, i) => [
      ...(maskSecrets(from).masked ? [`rules[${i}].from: значение похоже на секрет`] : []),
      ...(maskSecrets(to).masked ? [`rules[${i}].to: значение похоже на секрет`] : []),
    ]),
  ];
}

function blockCount(scheme: Scheme, parts: number): string[] {
  const minimum = Math.min(4, parts);
  return scheme.blocks.length < minimum || scheme.blocks.length > 9 ? [`blocks: требуется от ${minimum} до 9 блоков`] : [];
}

function schemeProblems(scheme: Scheme, partKeys: ReadonlySet<string>): string[] {
  const shape = applyChanges(scheme, [], partKeys);
  const assigned = new Set(scheme.blocks.flatMap(block => block.parts));
  return [
    ...(shape.ok ? [] : shape.problems.map(note => maskSecrets(note).text)),
    ...[...partKeys].filter(key => !assigned.has(key)).map(key => `blocks: часть ${JSON.stringify(key)} не распределена`),
    ...scheme.blocks.flatMap(({ title, purpose, parts }, index) => [
      ...(title.trim() ? [] : [`blocks[${index}].title: требуется название`]),
      ...(purpose.trim() ? [] : [`blocks[${index}].purpose: требуется назначение`]),
      ...(parts.length > 0 ? [] : [`blocks[${index}].parts: блок без частей`]),
    ]),
    ...scheme.rules.flatMap(({ why }, index) => why.trim() ? [] : [`rules[${index}].why: требуется обоснование`]),
    ...blockCount(scheme, partKeys.size),
    ...secretKeys(scheme),
  ];
}

function replacement(base: Scheme, scheme: Scheme): SchemeChange[] {
  const why = "Новая схема";
  return [
    ...base.rules.map(({ from, to }) => ({ op: "drop_rule", from, to, why } as const)),
    ...base.blocks.map(({ key }) => ({ op: "drop_block", key, why } as const)),
    ...scheme.blocks.map(block => ({ op: "put_block", block, why } as const)),
    ...scheme.rules.map(rule => ({ op: "put_rule", rule } as const)),
  ];
}

function cleanScheme(scheme: Scheme): Scheme {
  const clean = (text: string) => maskSecrets(text).text;
  return {
    blocks: scheme.blocks.map(block => ({ ...block, title: clean(block.title), purpose: clean(block.purpose) })),
    rules: scheme.rules.map(rule => ({ ...rule, why: clean(rule.why) })),
  };
}

export function readSchemeFile(text: string, partKeys: ReadonlySet<string>, base?: Scheme): SchemeRead {
  const value = readJson(text);
  if (value === undefined) return { ok: false, problems: ["$: файл не разбирается как JSON"] };
  const parsed = schemeShape.safeParse(value);
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.flatMap(issue => issue.code === "unrecognized_keys"
    ? issue.keys.map(key => `${fields([...issue.path, key])}: неизвестное поле`)
    : [`${fields(issue.path) || "$"}: неверное значение`]) };
  const scheme = cleanScheme(parsed.data);
  const problems = schemeProblems(scheme, partKeys);
  if (problems.length !== 0) return { ok: false, problems };
  if (base === undefined) return { ok: true, scheme };
  const current = resolveScheme(base, partKeys);
  return applyChanges(current, replacement(current, scheme), partKeys);
}
