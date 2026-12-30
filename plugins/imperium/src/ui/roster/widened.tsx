// The list the owner signs (P4-15, D1004): every entry of the server's list in words, what matters to the owner first.
// Only the words and their order on screen are made here; what is signed is the server's list as it came.
import { lineOf, type Names } from "./widened-words.ts";
import type { RosterTranslator } from "./text.ts";

export type { Names } from "./widened-words.ts";

export function Widened({ t, names, entries }: { readonly t: RosterTranslator; readonly names: Names; readonly entries: readonly string[] }) {
  const lines = entries.map((entry) => ({ entry, line: lineOf(t, entry, names) })).sort((a, b) => a.line.group - b.line.group);
  return (
    <ul data-part="widened">
      {lines.map(({ entry, line: { text, code, note } }) => (
        <li key={entry}>
          <span title={code}>{text}</span>
          {code === undefined || entry.startsWith("permission:") ? null : <>{" "}<code>{code}</code></>}
          {note === undefined ? null : <span data-part="muted">{` · ${note}`}</span>}
        </li>
      ))}
    </ul>
  );
}
