// Small slice 9, item 3: the organisation card names a linked account that stopped fitting (closed while the card is open)
// by its bank and masked number — the server gives the linked accounts' labels beside the choices, and the screen's line
// says «Счёт 1 карточки (BBVA · EUR · •• 6789) больше не подходит…». Synthetic values only.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { unfitLink } from "../../src/ui/registry-card/links.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("счёт карточки закрыт: cardAccounts называет его банком и маской; строка экрана — с ними", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const account = String(db.prepare("SELECT id FROM ledger_owner_accounts").get()!.id);
  const business = (await stand.call("registry.list", { kind: "business" })).items[0];
  await stand.call("registry.update", { record: { ...business, card: { legalStatus: "Autónomo", accounts: [{ id: account, primary: true }] } }, expected: business });
  await stand.call("accounts.close", { id: account, closedOn: "2026-12-20" });
  const answer = await stand.call("registry.cardAccounts", { businessId: "biz" });
  // Was: { items: [] } — nothing to name the closed account by.
  assert.deepEqual(answer, { items: [], linked: [{ id: account, label: "BBVA · EUR · •• 6789" }] });
  assert.equal(unfitLink(0, answer.linked[0].label),
    "Счёт 1 карточки (BBVA · EUR · •• 6789) больше не подходит (закрыт, удалён или не этого предпринимателя): снимите отметку.");
  assert.equal(unfitLink(1), "Счёт 2 карточки больше не подходит (закрыт, удалён или не этого предпринимателя): снимите отметку.");
});
