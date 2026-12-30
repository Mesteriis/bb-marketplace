// Действующий ключ владельца в базе проверки: строка `owner-1`, как её оставила первичная настройка прежних версий.
import type { KdfParams } from "../../src/core/application/assurance/crypto-port.ts";
import type { UnitOfWork } from "../../src/core/storage/unit-of-work.ts";

export function giveOwnerKey(uow: UnitOfWork, publicKey: string, kdf: KdfParams, now: number): void {
  const done = uow.run((tx) => void tx.run(
    "INSERT INTO owner_credential (id, kind, public_key, kdf_params, revoked_at, created_at, updated_at, created_by) VALUES ('owner-1', 'passphrase_scrypt', ?, ?, NULL, ?, ?, 'owner')",
    [publicKey, JSON.stringify(kdf), now, now],
  ));
  if (!done.ok) throw new Error(done.error.code);
}
