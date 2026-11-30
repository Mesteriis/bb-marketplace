import { Fragment, useEffect, useRef, useState } from "react";
import { BUILTIN_VIEWER, entryName, type ViewKind, type ViewModel, type ViewResult } from "../core/preview.ts";
import { Button } from "@/components/ui/button";
import { CommanderErrorShape } from "../core/errors.ts";
import { MAX_WINDOW_BLOCKS, type ViewerBlock } from "../core/extension/viewer-document.ts";
import type { ResourceRef } from "../core/model.ts";
import { ViewerConsent, type ViewerOpened, type ViewerReadEstimate } from "../core/wire/rpc.ts";
import { ExtensionDocument } from "./extension-document.tsx";
import { OpenWith } from "./open-with.tsx";
import { problemOf } from "./model.ts";
import { ru } from "./strings.ts";

const modeLabel: Record<ViewKind, string> = { text: ru.view.text, binary: ru.view.hex, image: ru.view.image };
/** Tab order of the artboard: Текст, Hex, Изображение. */
const tabOrder: ViewKind[] = ["text", "binary", "image"];

/**
 * Renders a file window. Text and hex are plain text inside <pre>, so markup in a
 * file is never parsed. Images, including SVG, go through <img> with a blob URL,
 * which keeps scripts and external references inside the image and out of BB's origin.
 * With `onMode`, one button per offered representation switches the window.
 */
export function Viewer({ name, model, modes, onMode }: {
  name: string; model: ViewModel; modes?: ViewKind[]; onMode?: (mode: ViewKind) => void;
}) {
  return (
    <section aria-label={name} className="commander-viewer">
      {onMode && modes && modes.length > 1 ? (
        <div role="group" aria-label={ru.view.group} className="commander-viewer-modes">
          {tabOrder.filter((mode) => modes.includes(mode)).map((mode) => (
            <button key={mode} type="button" aria-pressed={mode === model.kind} onClick={() => onMode(mode)}>
              {modeLabel[mode]}
            </button>
          ))}
        </div>
      ) : null}
      {model.kind === "image" ? <ImageView name={name} mime={model.mime} bytes={model.bytes} /> : null}
      {model.kind === "text" ? <pre className="commander-viewer-text">{model.text}</pre> : null}
      {model.kind === "binary" ? <pre className="commander-viewer-hex">{model.lines.map((line, index) => (
        <Fragment key={index}>{index > 0 ? "\n" : null}<HexLine line={line} /></Fragment>
      ))}</pre> : null}
      {model.kind === "binary" ? <p className="commander-viewer-count">{ru.view.shown(model.shown, model.total)}</p> : null}
      {model.truncated ? <p role="status">{ru.view.truncated}</p> : null}
    </section>
  );
}

/** One hex row: the offset and the ASCII column are muted, as on the artboard. Text content is the row itself. */
function HexLine({ line }: { line: string }) {
  const match = /^([0-9A-F]{8}  )(.*?)(  \|.*\|)$/.exec(line);
  if (!match) return <>{line}</>;
  return <>
    <span className="commander-hex-off">{match[1]}</span>{match[2]}<span className="commander-hex-asc">{match[3]}</span>
  </>;
}

function ImageView({ name, mime, bytes }: { name: string; mime: string; bytes: Uint8Array }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const next = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [bytes, mime]);

  return url ? <img src={url} alt={name} /> : null;
}

type ViewerApi = {
  open(ref: ResourceRef, viewerId?: string, estimateId?: string, resumeDocId?: string): Promise<ViewerOpened>;
  window(docId: string, from: number, count: number): Promise<{ from: number; total?: number | undefined; totalLines?: number | undefined; window: ViewerBlock[] }>;
  close(docId: string): Promise<unknown>;
  builtin(ref: ResourceRef, mode: ViewKind | "auto"): Promise<ViewResult>;
  native(ref: ResourceRef): boolean;
};

type ReaderWindow = { from: number; total?: number | undefined; totalLines?: number | undefined; window: ViewerBlock[] };

function viewerProblem(error: unknown) {
  const issue = problemOf(error);
  return issue.code === "changed_since_plan" ? ru.view.changed : issue.message;
}

function extensionProblem(error: unknown): CommanderErrorShape | undefined {
  if (!(error instanceof Error)) return;
  try {
    const parsed = CommanderErrorShape.safeParse(JSON.parse(error.message));
    if (parsed.success && parsed.data.code === "extension_failed") return parsed.data;
  } catch { /* All other errors go through the shared presentation. */ }
}

type ActiveDocument = {
  docId?: string | undefined;
  canResume?: boolean | undefined;
  cancelled: boolean;
};

function consentOf(error: unknown): ViewerReadEstimate | undefined {
  if (!(error instanceof Error)) return;
  try {
    const parsed = ViewerConsent.safeParse(JSON.parse(error.message));
    if (parsed.success) return parsed.data;
  } catch { /* Other RPC refusals have their own rendering. */ }
}

const byteUnits = ["байт", "КиБ", "МиБ", "ГиБ", "ТиБ"] as const;
function viewerBytes(size: string): string {
  let amount = Number(size);
  let unit = 0;
  while (amount >= 1024 && unit < byteUnits.length - 1) { amount /= 1024; unit++; }
  return new Intl.NumberFormat("ru", { maximumFractionDigits: 1 }).format(amount) + " " + byteUnits[unit];
}

function windowCaption(page: ReaderWindow) {
  if (!page.window.length) return "";
  const text = page.window.filter((block): block is Extract<ViewerBlock, { kind: "text" }> => block.kind === "text" && block.lines.length > 0);
  const first = text[0];
  const last = text.at(-1);
  const allText = first && last && page.window.every(({ kind }) => kind === "text");
  const start = allText ? first.firstLine : page.from + 1;
  const end = allText ? last.firstLine + last.lines.length - 1 : page.from + page.window.length;
  const total = allText ? page.totalLines ?? (page.from + page.window.length === page.total ? end : undefined) : page.total;
  const label = allText ? ru.extensionViewer.lines : ru.extensionViewer.blocks;
  return `${label} ${start}–${end}${total === undefined ? "" : " из " + total}`;
}

export function FileViewer({ file, api, close }: { file: ResourceRef; api: ViewerApi; close: () => void }) {
  const labels = ru.extensionViewer;
  const name = entryName(file.path);
  const [request, setRequest] = useState<{ viewerId?: string; from: number; estimateId?: string; history?: number[] }>({ from: 0 });
  const [opened, setOpened] = useState<ViewerOpened>();
  const [pageData, setWindow] = useState<ReaderWindow>();
  const [builtIn, setBuiltin] = useState<ViewResult>();
  const [mode, setMode] = useState<ViewKind | "auto">("auto");
  const [failure, setFailure] = useState<CommanderErrorShape>();
  const [problem, setProblem] = useState<string>();
  const [consent, setConsent] = useState<ViewerReadEstimate>();
  const [chooser, showChooser] = useState(false);
  const [paging, setPaging] = useState(false);
  const [builtinRequested, requestBuiltin] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const openWith = useRef<HTMLButtonElement>(null);
  const active = useRef<ActiveDocument>(null);
  const history = useRef<number[]>([]);
  const retryPage = useRef<{ from: number; history: number[] }>({ from: 0, history: [] });
  const closeRef = useRef(close);
  closeRef.current = close;
  const apiRef = useRef(api);
  apiRef.current = api;
  const openedChoice = opened && opened.kind !== "builtin" ? opened.selected : undefined;
  const selected = request.viewerId && request.viewerId !== openedChoice?.key
    ? opened?.choices.find(({ key }) => key === request.viewerId) : openedChoice;

  function acceptError(error: unknown) {
    const quote = consentOf(error);
    if (quote) setConsent(quote);
    else {
      const extension = extensionProblem(error);
      if (extension) setFailure(extension);
      else setProblem(viewerProblem(error));
    }
  }

  async function release(cycle: ActiveDocument, transport: ViewerApi) {
    const id = cycle.docId;
    cycle.docId = undefined;
    cycle.canResume = undefined;
    if (id) await transport.close(id).catch(() => {});
  }

  async function acceptOpen(result: ViewerOpened, cycle: ActiveDocument, transport: ViewerApi) {
    if (result.kind === "extension") {
      cycle.docId = result.docId;
      cycle.canResume = result.canResume;
    } else {
      await release(cycle, transport);
    }
    if (cycle.cancelled) { await release(cycle, transport); return false; }
    setOpened(result);
    if (result.kind === "consent") setConsent(result);
    if (result.kind === "failure") setFailure(result.error);
    return result.kind === "extension";
  }

  async function fetchPage(cycle: ActiveDocument, key: string, from: number, transport: ViewerApi) {
    if (!cycle.docId) return;
    try {
      return await transport.window(cycle.docId, from, MAX_WINDOW_BLOCKS);
    } catch (error) {
      if (cycle.cancelled || problemOf(error).code !== "not_found") throw error;
      const resumeDocId = cycle.canResume ? cycle.docId : undefined;
      if (!resumeDocId) await release(cycle, transport);
      if (cycle.cancelled) return;
      const replacement = resumeDocId
        ? await transport.open(file, key, undefined, resumeDocId)
        : await transport.open(file, key);
      if (!await acceptOpen(replacement, cycle, transport) || cycle.cancelled || !cycle.docId) return;
      return transport.window(cycle.docId, from, MAX_WINDOW_BLOCKS);
    }
  }

  useEffect(() => {
    const transport = apiRef.current;
    const cycle = { cancelled: false } as ActiveDocument;
    active.current = cycle;
    history.current = request.history ?? [];
    retryPage.current = { from: request.from, history: history.current };
    setFailure(undefined);
    setProblem(undefined);
    setConsent(undefined);
    setWindow(undefined);
    setBuiltin(undefined);
    setPaging(false);
    requestBuiltin(request.viewerId === BUILTIN_VIEWER);
    if (request.viewerId !== BUILTIN_VIEWER) {
      void (async () => {
        const result = await transport.open(file, request.viewerId, request.estimateId);
        if (!await acceptOpen(result, cycle, transport) || result.kind !== "extension") {
          if (result.kind === "builtin" && !cycle.cancelled) {
            if (!request.viewerId && transport.native(file)) closeRef.current();
            else requestBuiltin(true);
          }
          return;
        }
        const initial = request.from > 0 || (result.window.length === 0 && (result.total ?? 0) > 0)
          ? await fetchPage(cycle, result.selected.key, request.from, transport)
          : { from: 0, total: result.total, totalLines: result.totalLines, window: result.window };
        if (!cycle.cancelled && initial) setWindow(initial);
      })().catch((error: unknown) => { if (!cycle.cancelled) acceptError(error); });
    }
    return () => {
      cycle.cancelled = true;
      void release(cycle, transport);
    };
  }, [file, request]);

  useEffect(() => {
    if (!builtinRequested) return;
    let cancelled = false;
    setBuiltin(undefined);
    setProblem(undefined);
    void apiRef.current.builtin(file, mode).then((result) => {
      if (!cancelled) setBuiltin(result);
    }).catch((error) => {
      if (!cancelled) setProblem(viewerProblem(error));
    });
    return () => { cancelled = true; };
  }, [file, builtinRequested, mode, request]);

  useEffect(() => { scroll.current?.focus(); }, []);

  async function page(from: number, previous: number[]) {
    const cycle = active.current;
    if (!cycle?.docId || !selected || paging) return;
    retryPage.current = { from, history: previous };
    setPaging(true);
    try {
      const result = await fetchPage(cycle, selected.key, from, apiRef.current);
      if (cycle.cancelled || !result) return;
      history.current = previous;
      setWindow(result);
      if (scroll.current) scroll.current.scrollTop = 0;
    } catch (error) {
      if (!cycle.cancelled) acceptError(error);
    } finally {
      if (!cycle.cancelled) setPaging(false);
    }
  }

  function dismissChooser() {
    showChooser(false);
    requestAnimationFrame(() => openWith.current?.focus());
  }

  function select(key: string) {
    dismissChooser();
    setMode("auto");
    setRequest({ viewerId: key, from: 0 });
  }

  function retry(estimateId?: string) {
    const viewerId = builtinRequested ? BUILTIN_VIEWER : request.viewerId ?? selected?.key;
    setRequest({ ...(viewerId ? { viewerId } : {}), ...retryPage.current, ...(estimateId ? { estimateId } : {}) });
  }

  const title = builtinRequested ? labels.builtin : selected ? `${selected.title} · ${selected.version}` : "";
  const reason = failure?.reason;
  const failed = reason && Object.hasOwn(labels.failures, reason) ? reason as keyof typeof labels.failures : undefined;
  const unavailable = failed === "disabled" || failed === "modified" || failed === "crashed" || failed === "incompatible";
  const choices = opened?.choices.filter(({ key }) => !unavailable || key !== (request.viewerId ?? selected?.key)) ?? [];
  const end = pageData ? pageData.from + pageData.window.length : 0;
  const canNext = !!pageData?.window.length && (pageData.total === undefined || end < pageData.total);
  return <main className="cm-ext-shell" aria-label={labels.viewing} onKeyDown={(event) => {
    if (!chooser && event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); close(); }
  }}>
    <header className="cm-ext-title"><span>Commander <span aria-hidden="true">/</span> {labels.viewing}</span>
      <Button size="sm" variant="ghost" onClick={close}>{ru.close}</Button></header>
    <section className="cm-ext-frame" aria-label={name}>
      <div className="cm-ext-bar">
        <div><h2>{name}</h2><p>{title || labels.viewing}</p></div>
        {!!choices.length && <Button ref={openWith} size="sm" variant="outline"
          onClick={() => showChooser(true)}>{labels.openWithButton}</Button>}
      </div>
      <div className="cm-ext-scroll" ref={scroll} tabIndex={0} aria-label={labels.document} aria-busy={paging || undefined}>
        {consent ? <div className="cm-ext-alert" role="alert">
          <strong>{labels.readConsent}</strong>
          <p>{labels.readQuote(viewerBytes(consent.bytesPlanned))}</p>
          <div className="cm-actions">
            <Button size="sm" onClick={() => retry(consent.estimateId)}>{labels.confirmRead}</Button>
            <Button size="sm" variant="outline" onClick={() => select(BUILTIN_VIEWER)}>{labels.builtin}</Button>
          </div>
        </div> : failure || problem ? <div className="cm-ext-alert" role="alert">
          {failure && <code>extension_failed{failed ? " / " + failed : ""}</code>}
          <strong>{failed ? labels.failures[failed] : problem ?? labels.failed}</strong>
          {failed && <p>{labels.failureDetails[failed]}</p>}
          <div className="cm-actions">
            <Button size="sm" onClick={() => select(BUILTIN_VIEWER)}>{labels.builtin}</Button>
            {(!failure || failed === "timeout" || failed === "store_busy") &&
              <Button size="sm" variant="outline" onClick={() => retry()}>{labels.retry}</Button>}
          </div>
        </div> : builtIn ? <Viewer name={name} model={builtIn.model} modes={builtIn.modes} onMode={setMode} />
          : pageData ? pageData.window.length ? <ExtensionDocument key={pageData.from} blocks={pageData.window} />
            : <p className="cm-ext-alert" role="status">{pageData.from === 0 && !pageData.total ? labels.emptyDocument : labels.empty}</p>
            : <p className="cm-ext-alert" role="status">{labels.loading}</p>}
      </div>
      <footer className="cm-ext-foot">
        <span>{opened && <>{viewerBytes(opened.size)} · </>}{labels.readOnly}</span>
        {pageData && !failure && !problem && !consent && <div className="cm-ext-pages">
          <span aria-live="polite">{paging ? labels.loading : windowCaption(pageData)}</span>
          <Button size="sm" variant="outline" disabled={paging || history.current.length === 0}
            onClick={() => void page(history.current.at(-1)!, history.current.slice(0, -1))}>{labels.previous}</Button>
          <Button size="sm" variant="outline" disabled={paging || !canNext} onClick={() => void page(end, [...history.current, pageData.from])}>{labels.next}</Button>
        </div>}
      </footer>
    </section>
    {chooser && opened && <OpenWith name={name} size={opened.size} choices={choices}
      current={builtinRequested ? BUILTIN_VIEWER : selected?.key ?? BUILTIN_VIEWER} open={select} close={dismissChooser} />}
  </main>;
}
