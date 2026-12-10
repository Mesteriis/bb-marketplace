import type { AgendaCard } from "./agenda.ts";

const titleKey = (title: string) => title.trim().replace(/\s+/gu, " ").toLowerCase();

export function groupAgendaRecordings(cards: AgendaCard[]): AgendaCard[] {
  const planned = new Map<string, AgendaCard[]>();
  const recorded = cards.filter(card => card.events.some(event => event.meetingId));
  if (!recorded.length) return cards;
  const recordings = new Set(recorded);
  for (const card of cards) {
    const event = card.displayEvent;
    const title = titleKey(event.title);
    if (!title || event.allDay || recordings.has(card)) continue;
    const bucket = planned.get(title) ?? [];
    bucket.push(card);
    planned.set(title, bucket);
  }
  const combined = new Map<AgendaCard, AgendaCard>();
  const folded = new Set<AgendaCard>();
  for (const card of recorded) {
    const call = card.displayEvent;
    if (call.allDay) continue;
    const start = Date.parse(call.start);
    const end = Date.parse(call.end);
    const matches = (planned.get(titleKey(call.title)) ?? []).filter(({ displayEvent: event }) => {
      const begins = Date.parse(event.start);
      return Math.abs(begins - start) <= 15 * 60_000 && begins < end && start < Date.parse(event.end);
    });
    if (matches.length !== 1) continue;
    const target = matches[0];
    const previous = combined.get(target)?.recordings ?? [];
    combined.set(target, { ...target, recordings: [...previous, ...card.events] });
    folded.add(card);
  }
  return cards.filter(card => !folded.has(card)).map(card => combined.get(card) ?? card);
}
