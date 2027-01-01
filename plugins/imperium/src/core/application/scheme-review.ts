import { schemeFindings, type SchemeFinding } from "../domain/scheme-findings.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import type { SchemeInspect } from "../ports/scheme-inspect.ts";
import { canonicalJson, sha256Hex } from "../storage/hash-chain.ts";
import { readSchemeLinks } from "../storage/project-scheme.ts";
import { knownReviewPrint, linkReviewIdea } from "../storage/review-ideas.ts";
import { pipelineFor, writeBacklog, type BacklogDeps } from "./chat-idea.ts";

const titleOf = {
  cycle: "Цикл зависимостей",
  forbidden: "Запрещённая связь",
  isolated: "Блок без связей",
  hub: "Блок с большинством зависимых блоков",
};

interface Redact {
  readonly text: (text: string) => string;
  readonly path: (path: string) => string;
}

function entry(finding: SchemeFinding, names: ReadonlyMap<string, string>, redact: Redact) {
  const pretty = finding.blocks.map(key => names.get(key) ?? key).join(" → ");
  const title = [...redact.text(`${titleOf[finding.kind]}: ${pretty}`)].slice(0, 200).join("");
  const places = finding.locations.map(({ from, to, line }) =>
    `${JSON.stringify(redact.path(from))}:${line} → ${JSON.stringify(redact.path(to))}`);
  const parts = finding.parts.map(redact.text).join(", ");
  return { title, text: [title, ...places, ...(parts ? [`Части: ${parts}`] : [])].join("\n") };
}

export const inspectProjectScheme = (backlog: BacklogDeps, redact: Redact): SchemeInspect<Tx> => (tx, input) => {
  const { projectId, scheme, now, by, runId, cardId } = input;
  const links = readSchemeLinks(tx, projectId);
  if (links === undefined) return "Схема сохранена. Граф кода недоступен, связи не проверены.";
  const findings = schemeFindings(scheme, links);
  const pipeline = pipelineFor(tx);
  if (pipeline === undefined && findings.length > 0) return "Схема сохранена. Для находок инспектора нет конвейера бэклога.";
  const names = new Map(scheme.blocks.map(({ key, title }) => [key, title]));
  let added = 0;
  for (const finding of findings) {
    const print = sha256Hex(canonicalJson(["architecture-scheme", finding.kind, finding.blocks]));
    if (knownReviewPrint(tx, projectId, print)) continue;
    const idea = entry(finding, names, redact);
    const ideaId = writeBacklog(tx, backlog, { projectId, pipeline: pipeline!, ...idea, now, actor: { kind: "agent", id: "pipeline" } });
    linkReviewIdea(tx, { ideaId, projectId, prints: [print], origin: { runId, cardId }, now, by });
    added++;
  }
  return `Схема сохранена. Находок инспектора: ${findings.length}, новых записей в бэклоге: ${added}.`;
};
