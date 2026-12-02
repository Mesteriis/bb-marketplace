import type { z } from "zod";
import { type Actor } from "../../../core/registry/model.ts";
import { planForecast, type TaxFinancials } from "../../../core/tax-planning/calculation.ts";
import { calendarFor, noticesFor } from "../../../core/tax-planning/calendar.ts";
import {
  profile, scenario, savedForecast, saveForecast, selection, closeProfile, forecastPage, regimeFamily,
  requirePlanningOwner, TaxPlanningError,
} from "../../../core/tax-planning/model.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";

function decode<T>(schema: z.ZodType<T>, body: unknown): T {
  return schema.parse(JSON.parse(String(body)));
}

function notFound(message: string): never {
  throw new TaxPlanningError("not_found", message);
}

export function createTaxPlanningStore(db: ImportDatabase, financials: TaxFinancials, today: () => string) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ledger_tax_planning_profiles (
      id TEXT PRIMARY KEY NOT NULL, taxpayer_id TEXT NOT NULL, family TEXT NOT NULL, body TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ledger_tax_planning_profile_taxpayer ON ledger_tax_planning_profiles(taxpayer_id, family);
    CREATE TABLE IF NOT EXISTS ledger_tax_planning_profile_closures (
      id TEXT PRIMARY KEY NOT NULL, reason TEXT NOT NULL, closed_at TEXT NOT NULL, actor_id TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ledger_tax_planning_scenarios (
      id TEXT PRIMARY KEY NOT NULL, taxpayer_id TEXT NOT NULL, body TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ledger_tax_planning_scenario_taxpayer ON ledger_tax_planning_scenarios(taxpayer_id, id);
    CREATE TABLE IF NOT EXISTS ledger_tax_planning_forecasts (
      sequence INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, taxpayer_id TEXT NOT NULL, body TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ledger_tax_planning_forecast_taxpayer ON ledger_tax_planning_forecasts(taxpayer_id, sequence);
    CREATE TABLE IF NOT EXISTS ledger_tax_planning_ack (
      taxpayer_id TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (taxpayer_id, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ledger_tax_planning_annual_payments (
      payment_id TEXT PRIMARY KEY NOT NULL, obligation TEXT NOT NULL, reason TEXT NOT NULL,
      linked_at TEXT NOT NULL, actor_id TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ledger_tax_planning_annual_obligation ON ledger_tax_planning_annual_payments(obligation);
    CREATE TABLE IF NOT EXISTS ledger_tax_planning_bank_matches (
      payment_id TEXT PRIMARY KEY NOT NULL, account TEXT NOT NULL, operation_id TEXT NOT NULL, body TEXT NOT NULL,
      UNIQUE (account, operation_id)
    ) STRICT;
  `);

  function getProfile(taxpayerId: string, id: string) {
    const row = db.prepare("SELECT body FROM ledger_tax_planning_profiles WHERE taxpayer_id=? AND id=?").get(taxpayerId, id);
    return row ? decode(profile, row.body) : notFound("Налоговый профиль не найден.");
  }

  function getScenario(taxpayerId: string, id: string) {
    const row = db.prepare("SELECT body FROM ledger_tax_planning_scenarios WHERE id=?").get(id);
    const record = row && decode(scenario, row.body);
    if (!record || record.taxpayerId !== taxpayerId) return notFound("Налоговый сценарий не найден.");
    return record;
  }

  function findForecast(id: string) {
    const row = db.prepare("SELECT body FROM ledger_tax_planning_forecasts WHERE id=?").get(id);
    return row ? decode(savedForecast, row.body) : null;
  }

  function seed(input: z.infer<typeof selection>) {
    return {
      profile: getProfile(input.taxpayerId, input.profileId),
      scenario: input.scenarioId ? getScenario(input.taxpayerId, input.scenarioId) : null,
    };
  }

  function calendar(taxpayerId: string) {
    const rows = db.prepare("SELECT body FROM ledger_tax_planning_forecasts WHERE taxpayer_id=? ORDER BY sequence").all(taxpayerId);
    const profiles = new Map(db.prepare("SELECT id, body FROM ledger_tax_planning_profiles WHERE taxpayer_id=?").all(taxpayerId)
      .map(row => [String(row.id), decode(profile, row.body)]));
    return calendarFor(rows.map(row => decode(savedForecast, row.body)).filter(record => {
      const current = profiles.get(record.profile.id);
      if (!current) throw new Error("Профиль сохранённого прогноза отсутствует.");
      return !current.endsBefore || (record.result.period?.through ?? record.selection.on) < current.endsBefore;
    }));
  }

  function notices(taxpayerId: string) {
    const seen = new Set(db.prepare("SELECT id FROM ledger_tax_planning_ack WHERE taxpayer_id=?")
      .all(taxpayerId).map(row => row.id));
    return noticesFor(calendar(taxpayerId), today()).filter(item => !seen.has(item.id));
  }

  function existingForecast(id: string, input: z.infer<typeof selection>) {
    const existing = findForecast(id);
    if (existing && JSON.stringify(existing.selection) !== JSON.stringify(input)) {
      throw new TaxPlanningError("conflict", "Идентификатор уже занят другой версией прогноза.");
    }
    return existing;
  }

  return {
    saveProfile(actor: Actor | null, data: z.infer<typeof profile>) {
      requirePlanningOwner(actor);
      const input = profile.parse(data);
      return registryTransaction(db, () => {
        const family = regimeFamily(input.regime.rule);
        const row = db.prepare("SELECT body FROM ledger_tax_planning_profiles WHERE id=?").get(input.id);
        const previous = row && decode(profile, row.body);
        const body = JSON.stringify(input);
        if (previous) {
          if (JSON.stringify(previous) === body) return previous;
          if (!input.verification || previous.verification || JSON.stringify({ ...previous, verification: input.verification }) !== body) {
            throw new TaxPlanningError("conflict", "Сохранённый профиль можно только подтвердить или закрыть.");
          }
          db.prepare("UPDATE ledger_tax_planning_profiles SET body=? WHERE id=?").run(body, input.id);
        } else {
          const overlap = db.prepare(`SELECT 1 FROM ledger_tax_planning_profiles
            WHERE taxpayer_id=? AND family=?
              AND (? IS NULL OR json_extract(body, '$.startsOn') < ?)
              AND (json_extract(body, '$.endsBefore') IS NULL OR json_extract(body, '$.endsBefore') > ?)`)
            .get(input.taxpayerId, family, input.endsBefore, input.endsBefore, input.startsOn);
          if (overlap) throw new TaxPlanningError("conflict", "Периоды действия режимов пересекаются.");
          db.prepare("INSERT INTO ledger_tax_planning_profiles VALUES (?, ?, ?, ?)").run(input.id, input.taxpayerId, family, body);
        }
        return input;
      });
    },
    closeProfile(actor: Actor | null, data: z.infer<typeof closeProfile>) {
      const owner = requirePlanningOwner(actor);
      const { taxpayerId, id, endsBefore, reason } = closeProfile.parse(data);
      return registryTransaction(db, () => {
        const existing = getProfile(taxpayerId, id);
        if (existing.endsBefore) {
          const closure = db.prepare("SELECT reason FROM ledger_tax_planning_profile_closures WHERE id=?").get(id);
          if (existing.endsBefore === endsBefore && closure?.reason === reason) return existing;
          throw new TaxPlanningError("conflict", "Период действия профиля уже ограничен.");
        }
        const updated = profile.parse({ ...existing, endsBefore });
        db.prepare("INSERT INTO ledger_tax_planning_profile_closures VALUES (?, ?, ?, ?)")
          .run(id, reason, new Date().toISOString(), owner.id);
        db.prepare("UPDATE ledger_tax_planning_profiles SET body=? WHERE id=?").run(JSON.stringify(updated), id);
        return updated;
      });
    },
    profiles(actor: Actor | null, taxpayerId: string) {
      requirePlanningOwner(actor);
      return db.prepare("SELECT body FROM ledger_tax_planning_profiles WHERE taxpayer_id=? ORDER BY id")
        .all(taxpayerId).map(row => decode(profile, row.body));
    },
    saveScenario(actor: Actor | null, data: z.infer<typeof scenario>) {
      requirePlanningOwner(actor);
      const input = scenario.parse(data);
      return registryTransaction(db, () => {
        const previous = db.prepare("SELECT body FROM ledger_tax_planning_scenarios WHERE id=?").get(input.id);
        const body = JSON.stringify(input);
        if (previous && previous.body !== body) throw new TaxPlanningError("conflict", "Идентификатор сценария уже занят.");
        if (!previous) db.prepare("INSERT INTO ledger_tax_planning_scenarios VALUES (?, ?, ?)").run(input.id, input.taxpayerId, body);
        return input;
      });
    },
    scenarios(actor: Actor | null, taxpayerId: string) {
      requirePlanningOwner(actor);
      return db.prepare("SELECT body FROM ledger_tax_planning_scenarios WHERE taxpayer_id=? ORDER BY id")
        .all(taxpayerId).map(row => decode(scenario, row.body));
    },
    forecasts(actor: Actor | null, { taxpayerId, after = 0, limit = 50 }: z.infer<typeof forecastPage>) {
      requirePlanningOwner(actor);
      const rows = db.prepare(`SELECT sequence, body FROM ledger_tax_planning_forecasts
        WHERE taxpayer_id=? AND sequence>? ORDER BY sequence LIMIT ?`).all(taxpayerId, after, limit + 1);
      const items = rows.slice(0, limit);
      return {
        items: items.map(row => decode(savedForecast, row.body)),
        next: rows.length > limit ? Number(items.at(-1)?.sequence) : null,
      };
    },
    preview(actor: Actor | null, data: z.infer<typeof selection>) {
      requirePlanningOwner(actor);
      const input = selection.parse(data);
      const current = seed(input);
      return planForecast(input, current.profile, current.scenario, financials);
    },
    async saveForecast(actor: Actor | null, data: z.infer<typeof saveForecast>) {
      const owner = requirePlanningOwner(actor);
      const { id, ...input } = saveForecast.parse(data);
      const existing = existingForecast(id, input);
      if (existing) return existing;
      const current = seed(input);
      const calculated = await planForecast(input, current.profile, current.scenario, financials);
      return registryTransaction(db, () => {
        const concurrent = existingForecast(id, input);
        if (concurrent) return concurrent;
        if (JSON.stringify(seed(input)) !== JSON.stringify(current)) {
          throw new TaxPlanningError("conflict", "Профиль изменился во время расчёта. Повторите операцию.");
        }
        const record = savedForecast.parse({ ...calculated, id, recordedAt: new Date().toISOString(), recordedBy: owner.id });
        db.prepare("INSERT INTO ledger_tax_planning_forecasts (id, taxpayer_id, body) VALUES (?, ?, ?)")
          .run(id, input.taxpayerId, JSON.stringify(record));
        return record;
      });
    },
    getForecast(actor: Actor | null, id: string) {
      requirePlanningOwner(actor);
      return findForecast(id);
    },
    calendar(actor: Actor | null, taxpayerId: string, from?: string, through?: string) {
      requirePlanningOwner(actor);
      return calendar(taxpayerId).filter(({ deadline }) => (!from || deadline.dueOn >= from) && (!through || deadline.dueOn <= through));
    },
    notifications(actor: Actor | null, taxpayerId: string) {
      requirePlanningOwner(actor);
      return notices(taxpayerId);
    },
    acknowledge(actor: Actor | null, taxpayerId: string, id: string) {
      requirePlanningOwner(actor);
      return registryTransaction(db, () => {
        const existing = db.prepare("SELECT 1 FROM ledger_tax_planning_ack WHERE taxpayer_id=? AND id=?").get(taxpayerId, id);
        if (existing) return true;
        if (!notices(taxpayerId).some(item => item.id === id)) return notFound("Напоминание не найдено.");
        db.prepare("INSERT INTO ledger_tax_planning_ack VALUES (?, ?)").run(taxpayerId, id);
        return true;
      });
    },
  };
}

export type TaxPlanningStore = ReturnType<typeof createTaxPlanningStore>;
