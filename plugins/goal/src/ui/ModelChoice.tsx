import { useEffect, useRef, useState } from "react";
import type { Brief } from "../core/brief";
import { Choice, type Option } from "./Choice";

export type Catalog = (
  providerId?: string,
) => Promise<{ providers: Option[]; models: Option[] }>;
type Model = Pick<Brief, "providerId" | "model">;

export function ModelChoice({
  role,
  selected,
  load,
  change,
}: {
  role: string;
  selected: Model;
  load: Catalog;
  change: (selection: Model) => void;
}) {
  const { providerId, model } = selected;
  const [catalog, setCatalog] = useState<{
    providerId: string;
    providers: Option[];
    models: Option[];
  }>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const loader = useRef(load);
  loader.current = load;

  useEffect(() => {
    let active = true;
    setError("");
    loader.current(providerId || undefined).then(
      (options) => {
        if (active) setCatalog({ ...options, providerId });
      },
      (reason) => {
        if (active) setError(String(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [providerId, attempt]);

  return (
    <div className="space-y-1">
      <Choice
        label={`Провайдер ${role}`}
        value={providerId}
        options={catalog?.providers ?? []}
        change={(id) => change({ providerId: id, model: "" })}
      />
      <Choice
        label={`Модель ${role}`}
        value={model}
        options={
          providerId && catalog?.providerId === providerId ? catalog.models : []
        }
        disabled={!providerId}
        change={(id) => change({ providerId, model: id })}
      />
      {error && (
        <p role="alert">
          {error}{" "}
          <button onClick={() => setAttempt((n) => n + 1)}>
            Повторить загрузку моделей
          </button>
        </p>
      )}
    </div>
  );
}
