import { focusWords as t, words as w } from "../i18n/ru/pipeline.ts";

export function ProviderLimit({provider}:{provider:string}) {
  const full=w.heldBy(provider);
  const name=/^claude[- ]code$/i.test(provider) ? "Claude" : provider;
  return <small data-slot className="if-limit" title={full} aria-label={full}>{t.limit(name)}</small>;
}
