import { createContext, useContext, useState, useSyncExternalStore } from "react";
import type { InteractionResponse } from "../../core/application/transports/card-interactions.ts";
import type { PipelinePort, Draft } from "./port.ts";

type Send = (command: Draft) => Promise<unknown>;
export const AnswerScope = createContext<{ port: PipelinePort; busy: boolean; send: Send } | undefined>(undefined);

export type Answers = Extract<InteractionResponse, { kind: "user_answer" }>["answers"];
type Phase = "editing" | "sending" | "unsent" | "unknown" | "verified";
export const emptyAnswers = (): Answers => Object.create(null) as Answers;
export const threadDraftKey = (threadId: string | undefined, id: string) => JSON.stringify(["thread", threadId, id]);
export type SavedAnswer = { text: string; phase: Phase } & (
  { kind: "ordinary"; revision: number } | { kind: "thread"; answers: Answers; threadId?: string | undefined; requestId: string }
);

function answerStore() {
  let snapshot = new Map<string, SavedAnswer>();
  const listeners = new Set<() => void>();
  return {
    read: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    save(key: string, value: SavedAnswer | undefined) {
      snapshot = new Map(snapshot);
      if (value) snapshot.set(key, value);
      else snapshot.delete(key);
      listeners.forEach(listener => listener());
    },
  };
}

type Store = ReturnType<typeof answerStore>;
const byPort = new WeakMap<PipelinePort, Map<string, Store>>();

function storeIn(cards: Map<string, Store>, key: string) {
  const saved = cards.get(key) ?? answerStore();
  cards.set(key, saved);
  return saved;
}

/** Порт переживает перенос панели. Данные разделены по заявке, карточке и ключу вопроса. */
export function useCardDrafts(runId: string, cardId: string) {
  const port = useContext(AnswerScope)?.port;
  const [local] = useState(() => new Map<string, Store>());
  const cards = port ? byPort.get(port) ?? new Map<string, Store>() : local;
  if (port) byPort.set(port, cards);
  const store = storeIn(cards, JSON.stringify([runId, cardId]));
  const drafts = useSyncExternalStore(store.subscribe, store.read);
  return { drafts, save: store.save };
}

export type CardDrafts = ReturnType<typeof useCardDrafts>;
