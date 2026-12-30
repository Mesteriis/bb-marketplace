import { Fragment } from "react";

type Block = { kind: "h3" | "ol" | "ul" | "p"; lines: string[] };

function questionBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let list: Block | undefined;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    const heading = /^#{1,6}\s+(.+)$/u.exec(line);
    const ordered = /^\d+[.)]\s+(.+)$/u.exec(line);
    const bullet = /^[-*+]\s+(.+)$/u.exec(line);
    if (ordered || bullet) {
      const kind = ordered ? "ol" : "ul";
      if (list?.kind !== kind) {
        list = { kind, lines: [] };
        blocks.push(list);
      }
      list.lines.push((ordered ?? bullet)![1]!);
    } else {
      list = undefined;
      if (line) blocks.push({ kind: heading ? "h3" : "p", lines: [heading?.[1] ?? line] });
    }
  }
  return blocks;
}

function inline(line: string) {
  return line.split(/(\*\*[^*]+\*\*|`[^`]+`)/u).map((part, i) => {
    if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>;
    if (part.startsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
    return <strong key={i}>{part.slice(2, -2)}</strong>;
  });
}

/** Файл написан агентом. React выводит его как текст и размечает только вопросы. */
export function SurveyQuestions({ text }: { text: string }) {
  return questionBlocks(text).map(({ kind: Tag, lines }, i) => (
    <Tag key={i}>{Tag === "p" || Tag === "h3" ? inline(lines[0]!) : lines.map((line, n) => <li key={n}>{inline(line)}</li>)}</Tag>
  ));
}
