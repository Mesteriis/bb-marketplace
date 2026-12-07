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

const paragraphsOf = (reply: string): string[] => reply.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter((paragraph) => paragraph !== "");
const lastQuestion = (paragraphs: string[]): string | undefined =>
  [...paragraphs].reverse().find((paragraph) => paragraph.includes("?") && !paragraph.startsWith("```"));

/** Whether the reply has a paragraph that asks something (a fenced code block does not count). */
export function asksQuestion(reply: string): boolean {
  return lastQuestion(paragraphsOf(reply)) !== undefined;
}

/**
 * What the card quotes of a reply: the last paragraph that holds a question
 * mark, else the reply's last paragraph (a summary sits at the end), either
 * way cut to its first 600 characters.
 */
export function askText(reply: string): string {
  const paragraphs = paragraphsOf(reply);
  return cap(lastQuestion(paragraphs) ?? paragraphs.at(-1) ?? "");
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
