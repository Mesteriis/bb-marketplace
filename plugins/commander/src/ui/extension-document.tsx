import { Fragment, useState } from "react";
import type { ViewerBlock } from "../core/extension/viewer-document.ts";
import { bytesOf } from "../core/preview.ts";
import { ru } from "./strings.ts";

const offsetColumn = /(?:смещение|offset)/iu;
const hexOffset = /^0x[0-9a-f]+$/i;
const labelOffset = (offset: number) => "0x" + offset.toString(16).padStart(4, "0");
type Range = NonNullable<ViewerBlock["range"]>;
type Selection = Range & { label?: string };

function TextBlock({ block }: { block: Extract<ViewerBlock, { kind: "text" }> }) {
  const tokens = new Map<number, NonNullable<typeof block.tokens>>();
  for (const token of block.tokens ?? []) {
    const row = tokens.get(token.line) ?? [];
    row.push(token);
    tokens.set(token.line, row);
  }
  return <div className="cm-ext-lines" aria-label={block.lang || ru.extensionViewer.source}>
    {block.lines.map((line, index) => {
      const positioned = tokens.get(index)?.sort((a, b) => a.from - b.from) ?? [];
      let offset = 0;
      return <div key={index}><span>{block.firstLine + index}</span><code>{positioned.map((token) => {
        const plain = line.slice(offset, token.from);
        offset = token.to;
        return <Fragment key={token.from}>{plain}<span data-token={token.class}>{line.slice(token.from, token.to)}</span></Fragment>;
      })}{line.slice(offset)}</code></div>;
    })}
  </div>;
}

function HexBlock({ block, active, select }: {
  block: Extract<ViewerBlock, { kind: "hex" }>; active: Selection | null; select: (range: Selection) => void;
}) {
  const bytes = bytesOf(block.bytes);
  return <>
    <pre className="commander-viewer-hex" aria-label={ru.extensionViewer.hex}>
      {Array.from({ length: Math.ceil(bytes.length / 8) }, (_, index) => {
        const offset = index * 8;
        const start = block.offset + offset;
        const row = Array.from(bytes.subarray(offset, offset + 8), (byte) => byte.toString(16).padStart(2, "0").toUpperCase());
        const highlightFrom = active ? Math.max(0, active.offset - start) : 0;
        const highlightTo = active ? Math.min(row.length, active.offset + active.length - start) : 0;
        return <Fragment key={index}>{index > 0 ? "\n" : null}<span className="commander-hex-off">{labelOffset(start)}  </span>
          {highlightFrom < highlightTo ? <>
            {highlightFrom ? row.slice(0, highlightFrom).join(" ") + " " : ""}
            <mark>{row.slice(highlightFrom, highlightTo).join(" ")}</mark>
            {highlightTo < row.length ? " " + row.slice(highlightTo).join(" ") : ""}
          </> : row.join(" ")}
        </Fragment>;
      })}
    </pre>
    <div className="cm-ext-captions">
      {block.labels.map(({ offset, length, text }, index) => {
        const start = block.offset + offset;
        return <button key={index} type="button" aria-pressed={active?.offset === start && active.length === length}
          onClick={() => select({ offset: start, length, label: text })}>
          <span>{text}</span> · {labelOffset(start)}–{labelOffset(start + length - 1)} · {ru.extensionViewer.byteCount.format(length)}
        </button>;
      })}
      {active?.label && active.offset < block.offset + bytes.length && active.offset + active.length > block.offset
        && !block.labels.some((label) => block.offset + label.offset === active.offset && label.length === active.length)
        && <span className="cm-ext-range-caption" aria-live="polite">
          {active.label} · {labelOffset(active.offset)}–{labelOffset(active.offset + active.length - 1)} · {ru.extensionViewer.byteCount.format(active.length)}
        </span>}
    </div>
  </>;
}

export function ExtensionDocument({ blocks }: { blocks: readonly ViewerBlock[] }) {
  const [range, select] = useState<Selection | null>(null);
  return <div className="cm-ext-document">{blocks.map((block, index) => {
    let contents;
    switch (block.kind) {
      case "text":
        contents = <TextBlock block={block} />;
        break;
      case "hex":
        contents = <HexBlock block={block} active={range} select={select} />;
        break;
      case "table":
        contents = <table><thead><tr>{block.columns.map((column, position) => <th scope="col" key={position}>{column}</th>)}</tr></thead>
          <tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, column) =>
            <td key={column}>{offsetColumn.test(block.columns[column] ?? "") || hexOffset.test(cell) ? <code>{cell}</code> : cell}</td>)}</tr>)}</tbody></table>;
        break;
      case "tree":
        contents = <ul className="cm-ext-tree" onKeyDown={(event) => {
          const offset = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (!offset) return;
          const controls = Array.from(event.currentTarget.querySelectorAll("button"));
          const current = controls.indexOf(event.target as HTMLButtonElement);
          if (current === -1) return;
          event.preventDefault();
          controls[(current + offset + controls.length) % controls.length]?.focus();
        }}>{block.nodes.map(({ depth, label, range: nodeRange }, position) =>
          <li key={position} style={{ paddingInlineStart: Math.min(depth, 24) * 14 }}>
            {nodeRange ? <button type="button" aria-pressed={range?.offset === nodeRange.offset && range.length === nodeRange.length}
              onClick={() => select({ ...nodeRange, label })}>{label}</button> : label}
          </li>)}</ul>;
        break;
      case "fields":
        contents = <dl className="cm-ext-fields">{block.pairs.map(({ name, value }, position) =>
          <Fragment key={position}><dt>{name}</dt><dd>{value}</dd></Fragment>)}</dl>;
        break;
      case "message":
        contents = <p className="cm-ext-message" data-tone={block.tone}>{block.text}</p>;
        break;
    }
    return <section className="cm-ext-block" data-kind={block.kind} key={index}>
      <h3>{block.title ?? ru.extensionViewer.blockTitle[block.kind]}</h3>
      {block.range && <button type="button" className="cm-ext-range"
        aria-pressed={range?.offset === block.range.offset && range.length === block.range.length}
        onClick={() => block.range && select(block.range)}>
        {labelOffset(block.range.offset)}–{labelOffset(block.range.offset + block.range.length - 1)}
      </button>}
      {contents}
    </section>;
  })}</div>;
}
