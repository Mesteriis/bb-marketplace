import { Fragment, useEffect, useRef, useState } from "react";
import { BUILTIN_VIEWER, entryName, type ViewKind, type ViewModel, type ViewResult } from "../core/preview.ts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { CommanderErrorShape } from "../core/errors.ts";
import { MAX_WINDOW_BLOCKS, type ViewerBlock } from "../core/extension/viewer-document.ts";
import { VIEWER_CACHE_WINDOWS } from "../core/extension/viewer-session.ts";
import type { ResourceRef } from "../core/model.ts";
import type { ViewerOpened } from "../core/wire/rpc.ts";
import { ExtensionDocument } from "./extension-document.tsx";
import { OpenWith } from "./open-with.tsx";
import { bytes, problemOf } from "./model.ts";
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
  open(ref: ResourceRef, viewerId?: string): Promise<ViewerOpened>;
  window(docId: string, from: number, count: number): Promise<{ from: number; total?: number | undefined; window: ViewerBlock[] }>;
  close(docId: string): Promise<unknown>;
  builtin(ref: ResourceRef, mode: ViewKind | "auto"): Promise<ViewResult>;
  native(ref: ResourceRef): boolean;
};

type ReaderWindow = { from: number; total?: number | undefined; window: ViewerBlock[] };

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

export function FileViewer({ file, api, close }: { file: ResourceRef; api: ViewerApi; close: () => void }) {
  const labels = ru.extensionViewer;
  const name = entryName(file.path);
  const [viewerId, choose] = useState<string>();
  const [attempt, retry] = useState(0);
  const [opened, setOpened] = useState<ViewerOpened>();
  const [pageData, setWindow] = useState<ReaderWindow>();
  const [builtIn, setBuiltin] = useState<ViewResult>();
  const [mode, setMode] = useState<ViewKind | "auto">("auto");
  const [failure, setFailure] = useState<CommanderErrorShape>();
  const [problem, setProblem] = useState<string>();
  const [chooser, showChooser] = useState(false);
  const [paging, setPaging] = useState(false);
  const [builtinRequested, requestBuiltin] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const openWith = useRef<HTMLButtonElement>(null);
  const previous = useRef<number[]>([]);
  const generation = useRef(0);
  const closeRef = useRef(close);
  closeRef.current = close;
  const apiRef = useRef(api);
  apiRef.current = api;

  useEffect(() => {
    const api = apiRef.current;
    let cancelled = false;
    let docId: string | undefined;
    generation.current++;
    previous.current = [];
    setFailure(undefined);
    setProblem(undefined);
    setWindow(undefined);
    setBuiltin(undefined);
    requestBuiltin(viewerId === BUILTIN_VIEWER);
    setPaging(false);
    if (viewerId === BUILTIN_VIEWER) return;
    void api.open(file, viewerId).then((result) => {
      if (result.kind === "extension") docId = result.docId;
      if (cancelled) {
        if (docId) void api.close(docId).catch(() => {});
        return;
      }
      if (result.kind === "builtin" && !viewerId && api.native(file)) {
        closeRef.current();
        return;
      }
      setOpened(result);
      if (result.kind === "extension") setWindow({ from: 0, total: result.total, window: result.window });
      else if (result.kind === "failure") setFailure(result.error);
      else requestBuiltin(true);
    }).catch((error) => {
      if (cancelled) return;
      const extension = extensionProblem(error);
      if (extension) setFailure(extension);
      else setProblem(viewerProblem(error));
    });
    return () => {
      cancelled = true;
      generation.current++;
      if (docId) void api.close(docId).catch(() => {});
    };
  }, [file, viewerId, attempt]);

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
  }, [file, builtinRequested, mode, attempt]);

  async function page(from: number, direction: "next" | "previous", count = MAX_WINDOW_BLOCKS) {
    if (opened?.kind !== "extension" || !pageData || paging) return;
    const current = generation.current;
    const start = pageData.from;
    setPaging(true);
    try {
      const result = await api.window(opened.docId, from, count);
      if (current !== generation.current) return;
      if (direction === "next") {
        previous.current.push(start);
        if (previous.current.length > VIEWER_CACHE_WINDOWS) previous.current.shift();
      } else previous.current.pop();
      setWindow(result);
      if (scroll.current) scroll.current.scrollTop = 0;
    } catch (error) {
      if (current !== generation.current) return;
      const extension = extensionProblem(error);
      if (extension) setFailure(extension);
      else setProblem(viewerProblem(error));
    } finally {
      if (current === generation.current) setPaging(false);
    }
  }

  function dismissChooser() {
    showChooser(false);
    requestAnimationFrame(() => openWith.current?.focus());
  }

  function select(key: string) {
    dismissChooser();
    setMode("auto");
    if (key === viewerId) retry((count) => count + 1);
    else choose(key);
  }

  const selected = opened?.kind === "extension" || opened?.kind === "failure" ? opened.selected : undefined;
  const title = builtinRequested ? labels.builtin : selected ? `${selected.title} · ${selected.version}` : "";
  const reason = failure?.reason;
  const failed = reason && Object.hasOwn(labels.failures, reason) ? reason as keyof typeof labels.failures : undefined;
  const unavailable = failed === "disabled" || failed === "modified" || failed === "crashed" || failed === "incompatible";
  const choices = opened?.choices.filter(({ key }) => !unavailable || key !== (viewerId ?? selected?.key)) ?? [];
  const end = pageData ? pageData.from + pageData.window.length : 0;
  const canNext = !!pageData?.window.length && (pageData.total === undefined || end < pageData.total);
  const lastPage = previous.current.at(-1);
  return <Dialog open onOpenChange={(value) => { if (!value) close(); }}>
    <DialogContent className="cm-ext-shell" compactContentClassName="cm-ext-shell" hideCloseButton>
      <header className="cm-ext-title"><span>Commander / {labels.viewing}</span>
        <Button size="sm" variant="ghost" onClick={close}>{ru.close}</Button></header>
      <section className="cm-ext-frame">
        <div className="cm-ext-bar">
          <div><DialogTitle>{name}</DialogTitle><DialogDescription>{title || labels.viewing}</DialogDescription></div>
          {!!choices.length && <Button ref={openWith} size="sm" variant="outline"
            onClick={() => showChooser(true)}>{labels.openWithButton}</Button>}
        </div>
        <div className="cm-ext-scroll" ref={scroll} tabIndex={0} aria-label={labels.document} aria-busy={paging || undefined}>
          {failure || problem ? <div className="cm-ext-alert" role="alert">
            {failure && <code>extension_failed{failed ? " / " + failed : ""}</code>}
            <strong>{failed ? labels.failures[failed] : problem ?? labels.failed}</strong>
            {failed && <p>{labels.failureDetails[failed]}</p>}
            <div className="cm-actions">
              <Button size="sm" onClick={() => select(BUILTIN_VIEWER)}>{labels.builtin}</Button>
              {(!failure || failed === "timeout" || failed === "store_busy") &&
                <Button size="sm" variant="outline" onClick={() => retry((count) => count + 1)}>{labels.retry}</Button>}
            </div>
          </div> : builtIn ? <Viewer name={name} model={builtIn.model} modes={builtIn.modes} onMode={setMode} />
            : pageData ? pageData.window.length ? <ExtensionDocument key={pageData.from} blocks={pageData.window} />
              : <p className="cm-ext-alert" role="status">{pageData.from === 0 ? labels.emptyDocument : labels.empty}</p>
              : <p className="cm-ext-alert" role="status">{labels.loading}</p>}
        </div>
        <footer className="cm-ext-foot">
          <span>{opened && <>{bytes(opened.size)} · </>}{labels.readOnly}</span>
          {pageData && !failure && !problem && <div className="cm-ext-pages">
            <span aria-live="polite">{paging ? labels.loading : pageData.window.length
              ? `${labels.blocks} ${pageData.from + 1}–${end}${pageData.total === undefined ? "" : " / " + pageData.total}`
              : ""}</span>
            <Button size="sm" variant="outline" disabled={paging || pageData.from === 0}
              onClick={() => {
                // A short window can have any size. Beyond retained page starts, step back one block.
                if (lastPage !== undefined) void page(lastPage, "previous");
                else void page(pageData.from - 1, "previous", 1);
              }}>{labels.previous}</Button>
            <Button size="sm" variant="outline" disabled={paging || !canNext} onClick={() => void page(end, "next")}>{labels.next}</Button>
          </div>}
        </footer>
      </section>
      {chooser && opened && <OpenWith name={name} size={opened.size} choices={choices}
        current={builtinRequested ? BUILTIN_VIEWER : selected?.key ?? BUILTIN_VIEWER} open={select} close={dismissChooser} />}
    </DialogContent>
  </Dialog>;
}
