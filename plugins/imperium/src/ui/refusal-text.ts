import {errors} from "./i18n/ru/pipeline.ts";
import { repoRefusalText } from "./i18n/ru/repo-refusal.ts";
// The words of a refusal for the owner (P4-05, P4-14): the catalogue's text of the server's key, never the code itself.
import type { ResultError } from "../core/application/result.ts";

type Lookup = (key: never, params: Record<string, string>) => string;

/** The text goes on after a colon; a word in capitals (a name) stays as it is. */
export const afterColon = (text: string): string => text.replace(/^\p{Lu}(?!\p{Lu})/u, (first) => first.toLowerCase());

/** `key` of the catalogue, or nothing when it has no text for it or a parameter is missing. */
export function catalogueText(t: Lookup, key: string, params: Record<string, string> = {}): string | undefined {
  try {
    const text = t(key as never, params);
    return text === key ? undefined : text;
  } catch {
    // A strict translator throws for an unknown key or a missing parameter.
    return undefined;
  }
}

/** Отказ проверки перед пуском: что делать по каждому названному источнику. Чужое имя слов не имеет и не печатается. */
function missingSources(t: Lookup, { code, params }: ResultError): string[] {
  const { sources } = params;
  if (code !== "preflight_unverified" || typeof sources !== "string") return [];
  return sources.split(",").flatMap((name) => catalogueText(t, `preflight.source.${name}`) ?? []);
}

export function refusalReason(t: Lookup, error: ResultError | undefined, unnamed: string): string {
  if (error === undefined) return unnamed;
  const git = repoRefusalText(error.params["reason"], error.params);
  if (git !== undefined) return afterColon(git);
  if(error.code==="pipeline_managed")return errors.pipeline_managed;
  const params = Object.fromEntries(Object.entries(error.params).map(([name, value]) => [name, String(value)]));
  const text = catalogueText(t, error.i18n_key, params);
  return text === undefined ? unnamed : [afterColon(text), ...missingSources(t, error)].join(". ");
}
