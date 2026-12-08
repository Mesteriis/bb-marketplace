import React, { useRef, useState } from "react";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { distinctPins, pinKey, type Brief, type Pin } from "../core/brief";
export function AdrPicker({
  brief,
  change,
  catalog,
  scope,
  label = "Выбрать ADR",
}: {
  brief: Brief;
  change: (b: Brief) => void;
  catalog: () => Promise<Pin[]>;
  scope: number;
  label?: string;
}) {
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(""),
    [options, setOptions] = useState<Pin[] | null>(null),
    [error, setError] = useState("");
  const search = useRef<HTMLInputElement>(null),
    version = useRef(0);
  async function load() {
    const seq = ++version.current;
    setError("");
    try {
      const rows = await catalog();
      if (seq === version.current) setOptions(rows);
    } catch (e) {
      if (seq === version.current) setError(String(e));
    }
  }
  const inherited = scope < 0 ? [] : brief.adrs;
  const local = scope < 0 ? brief.adrs : (brief.stages[scope]?.adrs ?? []);
  const selected = distinctPins([...local, ...inherited]);
  const choices = distinctPins([...selected, ...(options ?? [])]).filter((p) =>
    p.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  function toggle(pin: Pin) {
    if (inherited.some((p) => pinKey(p) === pinKey(pin))) return;
    const adrs = local.some((p) => pinKey(p) === pinKey(pin))
      ? local.filter((p) => pinKey(p) !== pinKey(pin))
      : [...local, pin];
    change(
      scope < 0
        ? { ...brief, adrs }
        : {
            ...brief,
            stages: brief.stages.map((s, i) =>
              i === scope ? { ...s, adrs } : s,
            ),
          },
    );
  }
  return (
    <div>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setQuery("");
            if (!options) void load();
          }
        }}
      >
        <PopoverTrigger asChild>
          <Button variant="outline" type="button">
            {label}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          collisionPadding={6}
          autoFocusRef={search}
          aria-label="Библиотека ADR"
          className="max-w-[calc(100vw-16px)] space-y-2"
        >
          <Input
            ref={search}
            type="search"
            aria-label="Поиск ADR"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {error ? (
            <p role="alert">
              {error}{" "}
              <button type="button" onClick={load}>
                Повторить
              </button>
            </p>
          ) : (
            !options && <p>Загрузка библиотеки…</p>
          )}
          <div className="max-h-56 space-y-1 overflow-y-auto">
            {choices.map((p) => (
              <label key={pinKey(p)} className="flex items-center gap-2">
                <Checkbox
                  aria-label={p.title}
                  checked={selected.some((x) => pinKey(x) === pinKey(p))}
                  disabled={inherited.some((x) => pinKey(x) === pinKey(p))}
                  onCheckedChange={() => toggle(p)}
                />
                {p.title} · v{p.revision}
              </label>
            ))}
            {options && !choices.length && "Совпадений нет"}
          </div>
          <Button size="sm" type="button" onClick={() => setOpen(false)}>
            Готово
          </Button>
        </PopoverContent>
      </Popover>
      <ul>
        {selected.map((p) => (
          <li key={pinKey(p)}>
            {p.title} · v{p.revision}
            {inherited.some((x) => pinKey(x) === pinKey(p)) ? " · из цели" : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}
