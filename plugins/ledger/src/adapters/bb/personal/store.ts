// Persistence of the personal operations: label rows, the owner's category changes, rules and the journal.
import { storedCategory, type StoredCategory } from "../../../core/personal/categories.ts";
import { ownerLabel, type OwnerLabel, type RuleLabel } from "../../../core/personal/label.ts";
import { checkRule, rule, type Rule } from "../../../core/personal/rules.ts";
import type { ImportDatabase } from "../import.ts";
import {
  appliedRule, personalCategoriesTable, personalJournalTable, personalLabelsTable, personalRulesTable, personalTablesDdl, ruleLabel,
} from "./schema.ts";

export type LabelRow = { account: string; id: string; rule: RuleLabel | null; owner: OwnerLabel | null };
export type StoredRule = Rule & { position: number; applied: { token: string; changed: number } | null };

const json = (value: unknown) => value === null ? null : JSON.stringify(value);
const keyOf = (account: string, id: string) => JSON.stringify([account, id]);

export function openPersonalStore(db: ImportDatabase) {
  db.exec(personalTablesDdl);
  const putLabel = db.prepare(`INSERT INTO ${personalLabelsTable} (account, id, rule, owner, at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(account, id) DO UPDATE SET rule=excluded.rule, owner=excluded.owner, at=excluded.at`);

  function labels(): Map<string, LabelRow> {
    return new Map(db.prepare(`SELECT * FROM ${personalLabelsTable}`).all().map(row => {
      const value: LabelRow = {
        account: String(row.account), id: String(row.id),
        rule: row.rule === null ? null : ruleLabel.parse(JSON.parse(String(row.rule))),
        owner: row.owner === null ? null : ownerLabel.parse(JSON.parse(String(row.owner))),
      };
      return [keyOf(value.account, value.id), value];
    }));
  }

  /**
   * Rules in order. A stored rule that does not pass the checks of a new rule (an earlier kind, a pattern that does not
   * build) takes no part in labelling; it is listed apart so the owner can delete it.
   */
  function read() {
    const valid: StoredRule[] = [];
    const broken: { id: string; position: number; text: string }[] = [];
    for (const row of db.prepare(`SELECT * FROM ${personalRulesTable} ORDER BY position, id`).all()) {
      let value: Rule | undefined;
      let text = "";
      try {
        const body = JSON.parse(String(row.body)) as { match?: { text?: unknown } };
        text = typeof body.match?.text === "string" ? body.match.text.slice(0, 200) : "";
        value = checkRule(body);
      } catch {
        value = undefined;
      }
      if (!value || value.id !== row.id) {
        broken.push({ id: String(row.id), position: Number(row.position), text });
        continue;
      }
      let applied: StoredRule["applied"] = null;
      try {
        applied = row.applied === null ? null : appliedRule.safeParse(JSON.parse(String(row.applied))).data ?? null;
      } catch {
        applied = null;
      }
      valid.push({ ...value, position: Number(row.position), applied });
    }
    return { valid, broken };
  }
  const rules = () => read().valid;

  return {
    keyOf,
    labels,
    /** Operations no rule pass has seen yet: new imports, restored or migrated rows. */
    unseen() {
      return db.prepare(`SELECT o.account, o.id, o.minor, o.currency, o.description FROM ledger_bank_operations o
        LEFT JOIN ${personalLabelsTable} l USING (account, id) WHERE l.id IS NULL ORDER BY o.account, o.id`).all()
        .map(row => ({ account: String(row.account), id: String(row.id), minor: String(row.minor),
          currency: String(row.currency), description: String(row.description) }));
    },
    saveLabel(row: LabelRow) {
      putLabel.run(row.account, row.id, json(row.rule), json(row.owner), new Date().toISOString());
    },
    categories(): StoredCategory[] {
      return db.prepare(`SELECT body FROM ${personalCategoriesTable} ORDER BY rowid`).all()
        .map(row => storedCategory.parse(JSON.parse(String(row.body))));
    },
    saveCategory(value: StoredCategory) {
      db.prepare(`INSERT INTO ${personalCategoriesTable} (id, body) VALUES (?, ?)
        ON CONFLICT(id) DO UPDATE SET body=excluded.body`).run(value.id, JSON.stringify(storedCategory.parse(value)));
    },
    rules,
    brokenRules: () => read().broken,
    saveRule(value: Rule, position: number, applied: StoredRule["applied"]) {
      db.prepare(`INSERT INTO ${personalRulesTable} (id, position, body, applied) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET position=excluded.position, body=excluded.body, applied=excluded.applied`)
        .run(value.id, position, JSON.stringify(rule.parse(value)), json(applied));
    },
    deleteRule(id: string) {
      const known = Boolean(db.prepare(`SELECT 1 FROM ${personalRulesTable} WHERE id=?`).get(id));
      db.prepare(`DELETE FROM ${personalRulesTable} WHERE id=?`).run(id);
      return known;
    },
    record(actor: string, action: string, detail: unknown) {
      db.prepare(`INSERT INTO ${personalJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
        .run(actor, new Date().toISOString(), action, JSON.stringify(detail));
    },
  };
}

export type PersonalStore = ReturnType<typeof openPersonalStore>;
