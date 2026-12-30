import {words} from "../i18n/ru/pipeline.ts";
// The sections of the centre (screens.md): a row of tabs, arrows move between them.
import { boardT } from "../board/card.tsx";
import { useRef, type KeyboardEvent } from "react";
import type { ShellTranslator } from "./i18n.ts";

export const SECTIONS = ["board", "agents", "diagnostics"] as const;
export type Section = (typeof SECTIONS)[number] | "pipelines"|"single";

export const SECTION_TITLE = { board: "shell.section.board", agents: "shell.section.agents", diagnostics: "shell.section.diagnostics" } as const;

export function SectionTabs({ pipelines, t, section, onSection, onPress }: {
  readonly pipelines?: boolean;
  readonly t: ShellTranslator;
  readonly section: Section;
  readonly onSection: (section: Section) => void;
  /** A tab was pressed, the chosen one included; the arrows only choose. */
  readonly onPress: () => void;
}) {
  const sections: readonly Section[] = pipelines ? ["board","pipelines","single","agents","diagnostics"] : SECTIONS;
  const list = useRef<HTMLDivElement>(null);
  const onKey = (event: KeyboardEvent) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = sections[(sections.indexOf(section) + step + sections.length) % sections.length]!;
    onSection(next);
    list.current!.querySelectorAll("button")[sections.indexOf(next)]!.focus();
  };
  return (
    <div data-part="sections" role="tablist" aria-label={t("shell.sections.label")} ref={list} onKeyDown={onKey}>
      {sections.map((one) => (
        <button key={one} type="button" role="tab" aria-selected={one === section} tabIndex={one === section ? 0 : -1} onClick={() => { onSection(one); onPress(); }}>
          {one==="single"?words.single:one === "pipelines" ? words.pipelines : one === "diagnostics" ? boardT("board.settings") : t(SECTION_TITLE[one])}
        </button>
      ))}
    </div>
  );
}
