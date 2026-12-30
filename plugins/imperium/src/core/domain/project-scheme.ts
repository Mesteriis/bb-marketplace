import { z } from "zod";
import type { FileEdge, PartLink } from "./code-graph.ts";

export const SCHEME_PIPELINE = "project-scheme";
export const SCHEME_TITLE = "Схема проекта";

export interface SchemeBlock {
  readonly key: string;
  readonly title: string;
  readonly purpose: string;
  readonly parts: readonly string[];
}

export interface SchemeRule {
  readonly from: string;
  readonly to: string;
  readonly why: string;
  readonly state: "allowed" | "forbidden";
}

export interface Scheme {
  readonly blocks: readonly SchemeBlock[];
  readonly rules: readonly SchemeRule[];
}

export interface ResolvedScheme extends Scheme {
  readonly unassigned: readonly string[];
}

export type SchemeChange =
  | { op: "put_block"; block: SchemeBlock; why: string } | { op: "drop_block"; key: string; why: string }
  | { op: "put_rule"; rule: SchemeRule } | { op: "drop_rule"; from: string; to: string; why: string };

export const schemeShape = z.strictObject({
  blocks: z.array(z.strictObject({ key: z.string().min(1), title: z.string(), purpose: z.string(), parts: z.array(z.string()) })),
  rules: z.array(z.strictObject({ from: z.string().min(1), to: z.string().min(1), why: z.string(), state: z.enum(["allowed", "forbidden"]) })),
});

type At<T> = { readonly value: T; readonly path: string };

interface Draft {
  readonly blocks: Map<string, At<SchemeBlock>>;
  readonly rules: Map<string, At<SchemeRule>>;
  readonly deleted: Map<string, string>;
  readonly problems: string[];
}

const pairKey = (from: string, to: string): string => JSON.stringify([from, to]);
const quote = (key: string): string => JSON.stringify(key);

function indexRows<T>(rows: readonly T[], keyOf: (value: T) => string, name: string, problems: string[]): Map<string, At<T>> {
  const indexed = new Map<string, At<T>>();
  rows.forEach((value, i) => {
    const key = keyOf(value);
    const path = `${name}[${i}]`;
    const earlier = indexed.get(key);
    if (earlier !== undefined) problems.push(`${path}: дублирует ${earlier.path}`);
    indexed.set(key, { value, path });
  });
  return indexed;
}

function checkKnownParts(draft: Draft, { value, path }: At<SchemeBlock>, known: ReadonlySet<string>): void {
  value.parts.forEach((key, index) => {
    if (!known.has(key)) draft.problems.push(`${path}.parts[${index}]: неизвестная часть ${quote(key)}`);
  });
}

function stageChange(draft: Draft, change: SchemeChange, at: string, known: ReadonlySet<string>): void {
  if ((change.op === "put_rule" ? change.rule.why : change.why).trim() === "") {
    draft.problems.push(`${at}${change.op === "put_rule" ? ".rule" : ""}.why: требуется обоснование`);
  }
  switch (change.op) {
    case "put_block": {
      const row = { value: change.block, path: `${at}.block` };
      checkKnownParts(draft, row, known);
      draft.blocks.set(change.block.key, row);
      break;
    }
    case "drop_block":
      if (draft.blocks.delete(change.key)) draft.deleted.set(change.key, at + ".key");
      else draft.problems.push(`${at}.key: неизвестный блок ${quote(change.key)}`);
      break;
    case "put_rule":
      draft.rules.set(pairKey(change.rule.from, change.rule.to), { value: change.rule, path: at + ".rule" });
      break;
    case "drop_rule":
      if (!draft.rules.delete(pairKey(change.from, change.to))) {
        draft.problems.push(`${at}: неизвестное правило ${quote(change.from)} → ${quote(change.to)}`);
      }
      break;
  }
}

function checkMembership(draft: Draft, known: ReadonlySet<string>): void {
  const first = new Map<string, string>();
  for (const row of draft.blocks.values()) {
    if (row.path.startsWith("blocks[")) checkKnownParts(draft, row, known);
    row.value.parts.forEach((key, i) => {
      const here = `${row.path}.parts[${i}]`;
      const earlier = first.get(key);
      if (earlier === undefined) first.set(key, here);
      else draft.problems.push(`${here}: часть ${quote(key)} уже входит в ${earlier}`);
    });
  }
}

function checkRuleEnd(draft: Draft, block: string, at: string): void {
  if (draft.blocks.has(block)) return;
  const dropped = draft.deleted.get(block);
  draft.problems.push(dropped === undefined
    ? `${at}: неизвестный блок ${quote(block)}`
    : `${dropped}: блок ${quote(block)} указан в ${at}`);
}

export function applyChanges(base: Scheme, changes: readonly SchemeChange[], partKeys: ReadonlySet<string>):
  { ok: true; scheme: Scheme } | { ok: false; problems: readonly string[] } {
  const problems: string[] = [];
  const draft: Draft = {
    problems, deleted: new Map(),
    blocks: indexRows(base.blocks, block => block.key, "blocks", problems),
    rules: indexRows(base.rules, ({ from, to }) => pairKey(from, to), "rules", problems),
  };
  changes.forEach((change, i) => stageChange(draft, change, `changes[${i}]`, partKeys));
  checkMembership(draft, partKeys);
  for (const { value, path } of draft.rules.values()) {
    checkRuleEnd(draft, value.from, path + ".from");
    checkRuleEnd(draft, value.to, path + ".to");
  }
  if (problems.length !== 0) return { ok: false, problems };
  return { ok: true, scheme: {
    blocks: [...draft.blocks.values()].map(({ value }) => value),
    rules: [...draft.rules.values()].map(({ value }) => value),
  } };
}

export function resolveScheme(scheme: Scheme, partKeys: ReadonlySet<string>): ResolvedScheme {
  const blocks = scheme.blocks.map(block => ({ ...block, parts: block.parts.filter(key => partKeys.has(key)) }));
  const assigned = new Set(blocks.flatMap(block => block.parts));
  return { blocks, rules: scheme.rules, unassigned: [...partKeys].filter(key => !assigned.has(key)) };
}

export interface BlockLink {
  readonly a: string;
  readonly b: string;
  readonly count: number;
  readonly back: number;
  readonly sample: readonly FileEdge[];
}

const testFile = /(?:_test\.go|\.(?:test|spec)\.tsx?)$/;
export const isSchemeTestFile = (path: string): boolean => testFile.test(path);
export const isSchemeTestEdge = ({ from, to }: FileEdge): boolean => isSchemeTestFile(from) || isSchemeTestFile(to);

interface Direction { count: number; readonly sample: FileEdge[] }
interface Pair { readonly a: string; readonly b: string; readonly forward: Direction; readonly reverse: Direction }
const direction = (): Direction => ({ count: 0, sample: [] });

function addPartLink(pairs: Map<string, Pair>, a: string, b: string, link: PartLink, includeTests: boolean): void {
  const sample = includeTests ? link.sample : link.sample.filter(edge => !isSchemeTestEdge(edge));
  const count = link.count - (link.sample.length - sample.length);
  if (count <= 0) return;
  const backwards = a > b;
  const [first, second] = backwards ? [b, a] : [a, b];
  const key = pairKey(first, second);
  const pair = pairs.get(key) ?? { a: first, b: second, forward: direction(), reverse: direction() };
  const entry = backwards ? pair.reverse : pair.forward;
  entry.count += count;
  entry.sample.push(...sample.slice(0, 3 - entry.sample.length));
  pairs.set(key, pair);
}

function blockLink({ a, b, forward, reverse }: Pair): BlockLink {
  if (reverse.count > forward.count) return blockLink({ a: b, b: a, forward: reverse, reverse: forward });
  return { a, b, count: forward.count, back: reverse.count, sample: [...forward.sample, ...reverse.sample] };
}

/** Для точных счётчиков рёбра тестов исключаются до вызова partLinks и ограничения выборки. */
export function schemeLinks(scheme: Scheme, links: readonly PartLink[], includeTests = false): readonly BlockLink[] {
  const blockOf = new Map(scheme.blocks.flatMap(block => block.parts.map(part => [part, block.key] as const)));
  const pairs = new Map<string, Pair>();
  for (const link of links) {
    const a = blockOf.get(link.from);
    const b = blockOf.get(link.to);
    if (a !== undefined && b !== undefined && a !== b) addPartLink(pairs, a, b, link, includeTests);
  }
  return [...pairs.values()].map(blockLink).sort((a, b) => compare(a.a, b.a) || compare(a.b, b.b));
}

const compare = (a: string, b: string): number => Number(a > b) - Number(a < b);

interface ChangesOf<T> {
  readonly added: readonly T[];
  readonly removed: readonly T[];
  readonly changed: readonly { readonly before: T; readonly after: T }[];
}

export interface SchemeDiff {
  readonly blocks: ChangesOf<SchemeBlock>;
  readonly rules: ChangesOf<SchemeRule>;
}

function diffOf<T>(before: readonly T[], after: readonly T[], key: (value: T) => string, equal: (a: T, b: T) => boolean): ChangesOf<T> {
  const old = new Map(before.map(value => [key(value), value]));
  const next = new Map(after.map(value => [key(value), value]));
  const added: T[] = [];
  const changed: { before: T; after: T }[] = [];
  for (const value of after) {
    const previous = old.get(key(value));
    if (previous === undefined) added.push(value);
    else if (!equal(previous, value)) changed.push({ before: previous, after: value });
  }
  return { added, changed, removed: before.filter(value => !next.has(key(value))) };
}

function sameBlock(a: SchemeBlock, b: SchemeBlock): boolean {
  const parts = new Set(b.parts);
  return a.title === b.title && a.purpose === b.purpose && a.parts.length === b.parts.length && a.parts.every(key => parts.has(key));
}

export function schemeDiff(before: Scheme, after: Scheme): SchemeDiff {
  return {
    blocks: diffOf(before.blocks, after.blocks, block => block.key, sameBlock),
    rules: diffOf(before.rules, after.rules, ({ from, to }) => pairKey(from, to), (a, b) => a.why === b.why && a.state === b.state),
  };
}
