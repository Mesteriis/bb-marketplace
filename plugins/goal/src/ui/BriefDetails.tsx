import React, { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { distinctPins, pinKey, type Brief, type Pin } from "../core/brief";
import { fieldLabels } from "../core/view";
import { PinnedAdr } from "./PinnedAdr";

type Props = {
  brief: Brief;
  revision: number;
  card: (
    revision: number,
    id: string,
  ) => Promise<{ revision: number; content: string }>;
};

export function BriefDetails({ brief, revision, card }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  function renderPin(pin: Pin) {
    return (
      <PinnedAdr
        key={revision + pinKey(pin)}
        pin={pin}
        read={(adrId) => card(revision, adrId)}
      />
    );
  }
  return (
    <div className="min-w-0 border-t border-border pt-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-expanded={open}
        aria-controls={id}
        className="w-full justify-between px-1 text-muted-foreground"
        onClick={() => setOpen(!open)}
      >
        План
        <span
          aria-hidden="true"
          className={`mr-2 size-2 border-b border-r border-current ${open ? "rotate-[225deg]" : "rotate-45"}`}
        />
      </Button>
      <div id={id} hidden={!open}>
        {open && (
          <dl className="space-y-3 px-1 pt-2 text-sm [overflow-wrap:anywhere]">
            {(["scope", "assumptions", "questions"] as const).map(
              (key) =>
                brief[key] && (
                  <div key={key}>
                    <dt className="text-xs font-medium text-muted-foreground">
                      {fieldLabels[key]}
                    </dt>
                    <dd className="whitespace-pre-wrap">{brief[key]}</dd>
                  </div>
                ),
            )}
            <div>
              <dt className="text-xs font-medium text-muted-foreground">
                Проверки
              </dt>
              <dd>
                {brief.checks.length ? (
                  <ul className="list-disc pl-5">
                    {brief.checks.map((check, i) => (
                      <li key={i}>{check}</li>
                    ))}
                  </ul>
                ) : (
                  "Не выбраны"
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-muted-foreground">
                ADR цели
              </dt>
              <dd>
                {brief.adrs.length
                  ? distinctPins(brief.adrs).map(renderPin)
                  : "Не выбраны"}
              </dd>
            </div>
            {brief.team && <div>
              <dt className="text-xs font-medium text-muted-foreground">Команда</dt>
              <dd>Исполнитель · {brief.team.worker.model} ({brief.team.worker.providerId})</dd>
              <dd>Ревьюер этапа · {brief.team.reviewer.model} ({brief.team.reviewer.providerId})</dd>
              <dd>Финальная приёмка · модель главного треда</dd>
            </div>}
            {brief.stages.length > 0 && (
              <div>
                <dt className="text-xs font-medium text-muted-foreground">
                  Этапы
                </dt>
                <dd>
                  <ol className="list-decimal space-y-2 pl-5">
                    {brief.stages.map((stage, i) => (
                      <li key={i}>
                        <div role="group" aria-label={stage.name}>
                          <span className="font-medium">{stage.name}</span>
                          {brief.team && !!stage.dependsOn?.length && <p className="text-xs text-muted-foreground">После этапов {stage.dependsOn.join(", ")}</p>}
                          {distinctPins([...stage.adrs, ...brief.adrs]).map(
                            renderPin,
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                </dd>
              </div>
            )}
          </dl>
        )}
      </div>
    </div>
  );
}
