// Ported from A2UI Live Cards (MIT, abenjamin765): ask-card.ts (the quote of the agent's question) and file-preview.ts (the 40-line text preview)
// What the Review card shows and sends, as pure rules: the part of the agent's
// reply that is the question, the first lines of a text file, and the words
// each button puts into the thread.

/** The longest quote of the agent's reply. */
export const ASK_LIMIT = 600;
/** Lines of a text file the card shows. */
export const PREVIEW_LINES = 40;
/** Characters of a text file the card shows, whatever its lines. */
export const PREVIEW_CHARS = 2500;

export const APPROVE_TEXT = "Одобряю.";

const cap = (text: string): string => (text.length > ASK_LIMIT ? `${text.slice(0, ASK_LIMIT).trimEnd()}…` : text);

/**
 * The agent's last question or summary from a reply: the last paragraph that
 * holds a question mark (a fenced code block does not count), else the reply
 * itself, either way cut to 600 characters.
 */
export function askText(reply: string): string {
  const paragraphs = reply.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter((paragraph) => paragraph !== "");
  const question = [...paragraphs].reverse().find((paragraph) => paragraph.includes("?") && !paragraph.startsWith("```"));
  return cap(question ?? paragraphs.join("\n\n"));
}

/** The first 40 lines of a text file (and at most 2500 characters), and whether the rest was left out. */
export function firstLines(text: string): { text: string; truncated: boolean } {
  const lines = text.replace(/\s+$/, "").split("\n");
  const head = lines.slice(0, PREVIEW_LINES).join("\n");
  const cut = head.length > PREVIEW_CHARS;
  return { text: cut ? head.slice(0, PREVIEW_CHARS) : head, truncated: cut || lines.length > PREVIEW_LINES };
}

/** What Request changes sends; null while there is nothing to ask for. */
export function changesText(changes: string): string | null {
  const text = changes.trim();
  return text === "" ? null : `Нужны правки: ${text}`;
}

/** The owner's own answer as written; null while empty. */
export function ownAnswerText(answer: string): string | null {
  const text = answer.trim();
  return text === "" ? null : text;
}
