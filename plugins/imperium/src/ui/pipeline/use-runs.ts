import { locationFor } from "./place.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PipelinePort, ProjectView, PipelineCatalog, RunRow, Snapshot, Draft, Answer, ProjectGroup } from "./port.ts";
import { readWithin, watchChanges } from "./live.ts";

const groupRuns = (port: PipelinePort, project: string | null, ids?: readonly string[]) =>
  ids === undefined ? port.runs(project ?? undefined) : port.runs(undefined, ids);

type Scoped<T> = { projectIds: ProjectGroup["projectIds"] | undefined; value: T };

export function useRuns(port: PipelinePort, project: string | null, list = false, group?: ProjectGroup, blocked = false) {
  const projectIds = group?.projectIds;
  const anchor = useRef<HTMLDivElement>(null);
  const [tick, advance] = useState(0);
  const queue = useRef(Promise.resolve());
  const location = locationFor(port, project, group?.id);
  const [id, select] = useState(location.id);
  const globalRun = id !== undefined && id === location.globalRunId;
  const canReadWork = !blocked || globalRun;
  const [revision, retry] = useState(0);
  const [runs, setRuns] = useState<Scoped<RunRow[]>>();
  const [catalog, setPipes] = useState<PipelineCatalog>({ pipelines: [], builtin: null });
  const [board, setBoard] = useState<Scoped<ProjectView>>();
  const [boardFailed, failBoard] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [catalogLoading, loading] = useState(true);
  const [catalogFailed, failCatalog] = useState(false);
  const [failed, fail] = useState(false);
  const [busy, lock] = useState(false);
  const [error, setError] = useState<Extract<Answer, { ok: false }>>();
  const [author, merged] = useState<string>();
  const sending = useRef(false);
  const unlock = useRef(false);
  const choiceOpen = useRef(false);
  const choiceRefresh = useRef<() => void>(undefined);
  const runRead = useRef<{ port: PipelinePort; id: string; reply: Promise<Snapshot>; choice: boolean }>(undefined);
  const retryChoiceRead = useCallback((open: boolean) => {
    choiceOpen.current = open;
    if (open && runRead.current) runRead.current.choice = true;
    choiceRefresh.current?.();
  }, []);
  const release = () => {
    sending.current = false;
    unlock.current = false;
    lock(false);
  };
  useEffect(() => {
    let live = true,
      first = true;
    const visible = () => !anchor.current?.closest('[hidden],[inert],[aria-hidden="true"]');
    let shown = visible();
    const observer = new MutationObserver(() => {
      const now = visible();
      if (now && !shown) retry((n) => n + 1);
      shown = now;
    });
    for (let node: HTMLElement | null = anchor.current; node; node = node.parentElement)
      observer.observe(node, { attributeFilter: ["hidden", "inert", "aria-hidden"] });
    const controller = new AbortController();
    const { signal } = controller;
    let catalogRetry: ReturnType<typeof setTimeout> | undefined;
    let reading = false, queued = false;
    async function catalogRead() {
      if (reading) {
        queued = true;
        return;
      }
      clearTimeout(catalogRetry);
      reading = true;
      try {
        const value = await readWithin(port.pipelines(), signal);
        if (!live) return;
        setPipes(value);
        failCatalog(false);
      } catch {
        if (!live) return;
        failCatalog(true);
        catalogRetry = setTimeout(catalogRead, 5000);
      } finally {
        reading = false;
        if (live) {
          loading(false);
          if (queued) {
            queued = false;
            void catalogRead();
          }
        }
      }
    }
    const getRuns = () => groupRuns(port, project, projectIds);
    const getCards = () => projectIds === undefined ? port.cards!(project ?? undefined) : port.cards!(undefined, projectIds);
    let retryBoard = false;
    let retryChoice = false;
    let choiceMissing = false;
    let readingRun = false;
    let choiceTimer: ReturnType<typeof setTimeout> | undefined;
    function scheduleChoiceRead() {
      clearTimeout(choiceTimer);
      if (!live || !choiceOpen.current || !choiceMissing || readingRun) return;
      choiceTimer = setTimeout(() => {
        retryChoice = true;
        void stop.refresh();
      }, 2500);
    }
    function readDetail(runId: string): Promise<Snapshot> {
      const current = runRead.current;
      if (current?.port === port && current.id === runId && current.choice) return current.reply;
      const reply = port.run(runId);
      const pending = { port, id: runId, reply, choice: choiceOpen.current };
      runRead.current = pending;
      const clear = () => {
        if (runRead.current === pending) runRead.current = undefined;
      };
      void reply.then(clear, clear);
      if (pending.choice) return reply;
      return readWithin(reply, signal).catch((error) => {
        // Если выбор открыли во время чтения, теперь действует срок самого RPC.
        if (pending.choice && !signal.aborted) return reply;
        throw error;
      });
    }
    const stop = watchChanges(
      port,
      async (delta, resync) => {
        if (first || resync || delta.pipelines) void catalogRead();
        if (id && canReadWork) {
          if (first || resync || retryChoice || delta.pipelines || delta.runs.includes(id)) {
            retryChoice = false;
            readingRun = true;
            clearTimeout(choiceTimer);
            const detail = await readDetail(id).then((value) => {
              choiceMissing = value.run.waiting?.actions.includes("choose") === true && value.run.projectChoice === null;
              return value;
            }).finally(() => {
              readingRun = false;
              scheduleChoiceRead();
            });
            if (!live) return;
            // При возврате доска видна ещё до ответа view.cards. Не откатываем уже показанные карточки.
            setBoard(previous => {
              if (!previous?.value) return previous;
              const latest = new Map(detail.cards.map(card => [card.cardId, card]));
              const stale = previous.value.cards.some(card => {
                const shown = card.runId === id && latest.get(card.cardId);
                return shown && (shown.rev > card.rev || (shown.rev === card.rev && shown.state !== card.state));
              });
              return stale ? undefined : previous;
            });
            setSnapshot(detail);
          }
        } else if (canReadWork && !list && port.cards && (first || delta.list || resync || delta.runs?.length || retryBoard)) {
          try {
            const view = await readWithin(getCards(), signal);
            if (!live) return;
            setBoard({ projectIds, value: view });
            retryBoard = false;
            failBoard(false);
          } catch {
            if (!live) return;
            retryBoard = true;
            failBoard(true);
            const rows = await readWithin(getRuns(), signal);
            if (live) setRuns({ projectIds, value: rows });
            if (!live) return;
          }
        } else if (canReadWork && (first || resync || delta.list)) {
          const rows = await readWithin(getRuns(), signal);
          if (!live) return;
          setRuns({ projectIds, value: rows });
        }
        if (first && unlock.current) {
          release();
          setError((old) => (old?.code === "no_reply" ? { ok: false as const, code: "checked" } : old));
        }
        if (port.forecasts && live) advance(n => n + 1);
        first = false;
        fail(false);
      },
      () => {
        if (unlock.current) release();
        fail(true);
      },
      visible,
    );
    choiceRefresh.current = () => {
      if (!choiceOpen.current) retryChoice = false;
      scheduleChoiceRead();
    };
    return () => {
      choiceRefresh.current = undefined;
      live = false;
      controller.abort();
      clearTimeout(catalogRetry);
      clearTimeout(choiceTimer);
      observer.disconnect();
      stop();
    };
  }, [port, project, id, revision, list, projectIds, canReadWork]);
  function open(next?: string, chosen?: string, question = false, global = false, requirement?:string) {
    setError(undefined);
    setSnapshot(undefined);
    if (next !== location.id) {
      if (!location.id) location.projectPlace = location.place;
      location.id = next;
      location.place = next ? { chosen, requirement, answer: question ? chosen : undefined, lane: question ? 8 : undefined } : location.projectPlace ?? {};
    }
    location.globalRunId = global ? next : undefined;
    select(next);
    merged(undefined);
  }
  async function send(command: Draft) {
    if (sending.current) return;
    sending.current = true;
    lock(true);
    setError(undefined);
    try {
      const answer = await port.send(command);
      if (answer.ok || ((command.name==="pipeline.run.accept" || command.name==="pipeline.run.update" || command.name==="pipeline.run.start") && answer.code==="rev_conflict") || answer.code === "review_selection_changed" || answer.code === "result_shown_changed" || answer.code === "outcome_unknown" || answer.code === "unknown" || answer.code === "no_reply") {
        unlock.current = true;
        retry((n) => n + 1);
      }
      if (!answer.ok) {
        setError(answer);
        return;
      }
      if (answer.mergeAuthor) merged(answer.mergeAuthor);
      return answer;
    } catch {
      setError({ ok: false, code: "no_reply" });
      unlock.current = true;
      retry((n) => n + 1);
    } finally {
      if (!unlock.current) release();
    }
  }
  return {
    board: board?.projectIds === projectIds ? board?.value : undefined, boardFailed, prompts: location.prompts,
    place: location.place,
    author,
    forecastClock: { anchor, read: port.forecasts, queue, tick: failed || !canReadWork ? 0 : tick },
    anchor,
    open,
    send,
    busy,
    error,
    clear: () => setError(undefined),
    failed,
    reload: () => retry((n) => n + 1),
    retryChoiceRead,
    runs: runs?.projectIds === projectIds ? runs?.value : undefined,
    catalogLoading,
    catalogFailed,
    pipes: catalog.pipelines,
    builtin: catalog.builtin,
    builtinGaps: catalog.builtinGaps,
    snapshot,
    excluded: snapshot !== undefined && projectIds !== undefined && !globalRun && !projectIds.includes(snapshot.run.projectId),
    globalRun,
    id,
  };
}
