import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { WorkScreens } from "../../../ui/work/index.tsx";
import type { WorkScreensProps } from "../../../ui/work/types.ts";
import { createWorkScreenOperations, loadRegistry, taskChoices } from "./rpc.ts";
import type { WorkScreenRights, WorkScreenRpc, WorkTarget } from "./rpc.ts";

export type { WorkScreenRights, WorkScreenRpc, WorkTarget } from "./rpc.ts";

export type LedgerWorkScreenProps = Pick<WorkScreensProps, "screen" | "showHeading"> & {
  /** Opaque UI identity changed on every login/logout or account switch. Never pass a credential here. */
  sessionId: string;
  rpc: WorkScreenRpc;
  rights: WorkScreenRights;
  /** Catalogs supplied by the shell for this session. Ledger has no listing RPC for these. */
  targets?: readonly WorkTarget[];
  draftTaskIds?: readonly string[];
  resolveTargets?: WorkScreensProps["time"]["resolveTargets"];
  meetings?: WorkScreensProps["time"]["meetings"];
  jiraUnavailable?: boolean;
  jiraNotices?: WorkScreensProps["time"]["jiraNotices"];
  runningTimer?: WorkScreensProps["time"]["runningTimer"];
  /** Told after every registry write, e.g. so the host's context bar reads the registry again. */
  onRegistryChange?: () => void;
};

const denied = { code: "forbidden" };
const closedSession = AbortSignal.abort();
const emptyRecords: WorkScreensProps["registry"]["records"] = [];

type RegistryState = Pick<WorkScreensProps["registry"], "records" | "loading" | "error">;

function WorkSession({ screen, showHeading, rpc, rights, targets, meetings, resolveTargets, draftTaskIds, jiraUnavailable, jiraNotices, runningTimer,
  onRegistryChange }: LedgerWorkScreenProps) {
  const [revision, revise] = useState(0);
  const [data, setData] = useState<RegistryState>({ records: emptyRecords, loading: rights.registry });
  const session = useRef<AbortSignal>(closedSession);
  const transport = useRef(rpc);
  const changed = useRef(onRegistryChange);
  useLayoutEffect(() => { changed.current = onRegistryChange; }, [onRegistryChange]);

  useLayoutEffect(() => {
    const controller = new AbortController();
    session.current = controller.signal;
    return () => controller.abort();
  }, []);
  useLayoutEffect(() => { transport.current = rpc; }, [rpc]);

  // The key changes when any permission changes, so these operations belong to one scope.
  const [operations] = useState(() => createWorkScreenOperations(
    (method, input, signal) => transport.current(method, input, signal),
    { ...rights }, () => session.current, () => {
      revise(previous => previous + 1);
      changed.current?.();
    },
  ));

  useEffect(() => {
    if (!rights.registry) return;
    const controller = new AbortController();
    const { signal } = controller;
    void loadRegistry(operations, rights.signedFiles, signal).then(
      records => { if (!signal.aborted) setData({ records }); },
      error => {
        if (!signal.aborted) {
          const code = error && typeof error.code === "string" ? error.code : undefined;
          setData({ records: emptyRecords, error: { code, message: "Не удалось загрузить реестр Ledger." } });
        }
      },
    );
    return () => controller.abort();
  }, [operations, rights.registry, rights.signedFiles, revision]);

  const tasks = useMemo(() => rights.time && targets ? taskChoices(targets) : [], [rights.time, targets]);
  return <WorkScreens screen={screen} showHeading={showHeading} registry={{
    ...(rights.registry ? data : { records: emptyRecords, error: denied }),
    canEdit: rights.registry && rights.registryEdit,
    canAccessSignedFiles: rights.registry && rights.signedFiles,
    operations: operations.registry,
    jira: rights.registry ? operations.jira : undefined,
  }} time={{
    operations: operations.time, resolveTargets, draftTaskIds,
    meetingQueue: rights.time ? operations.meetingQueue : undefined,
    tasks,
    meetings: rights.time ? meetings ?? [] : [],
    canEdit: rights.time && rights.timeEdit,
    jiraUnavailable: rights.time && jiraUnavailable,
    jiraNotices: rights.time ? jiraNotices : undefined,
    runningTimer: rights.time ? runningTimer : undefined,
  }} />;
}

export function LedgerWorkScreen(props: LedgerWorkScreenProps) {
  const { sessionId, rights } = props;
  const key = JSON.stringify([sessionId, rights.registry, rights.registryEdit, rights.signedFiles, rights.time, rights.timeEdit]);
  return <WorkSession key={key} {...props} />;
}
