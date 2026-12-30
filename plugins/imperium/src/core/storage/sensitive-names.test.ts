// P7-08d (1): единый перечень чувствительных имён; проверка копии читает его и своего списка не держит. То же про
// вымарывание проверяет `context/sensitive/redact.test.ts`: `storage` от `context` зависеть не вправе (ADR-0001).
import { afterEach, describe, expect, it } from "vitest";
import { createTestBackupFiles, createTestBackupSql, makeTempDir, removeTempDirs } from "../../../tests/support/backup-files.ts";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runBackup } from "./backup/run.ts";
// @ts-expect-error — `?raw` отдаёт текст модуля ядра; Node-модули в `src/core` запрещены.
import verifySource from "./backup/verify.ts?raw";
import { isSecretMetaKey, PARTS, WHOLE_WORDS } from "./sensitive-names.ts";

describe("P7-08d (1): перечень", () => {
  it("двадцать шесть частей имени и пять целых слов", () => {
    expect(PARTS).toEqual([
      "token", "passw", "passphrase", "passcode", "pwd", "secret", "private", "apikey", "accesskey", "signingkey", "nodekey",
      "gwkey", "sshkey", "masterkey", "encryptionkey", "clientkey", "authorization", "cookie", "credential", "mnemonic",
      "hmac", "seed", "certpem", "jwt", "connectionstring", "парол",
    ]);
    expect(WHOLE_WORDS).toEqual(["pass", "auth", "otp", "dsn", "bearer"]);
  });

  it("verify.ts читает общий перечень и своего не держит", () => {
    expect(verifySource as string).toMatch(/from "\.\.\/sensitive-names\.ts"/);
    expect(verifySource as string).not.toMatch(/"passphrase"|"certpem"|\|mnemonic\||SECRET_KEY/);
  });

  // Четырнадцать прежних имён verify.ts и окончание `_key` — литералами карточки.
  it.each([
    "secret", "private", "passw", "token", "gw_key", "api_key", "node_key", "signing_key", "credential", "seed", "mnemonic",
    "cert_pem", "hmac", "any_key",
    "x.SECRET.y", "Private-Data", "GW-KEY", "apiKeys", "node_keys",
    "passphrase", "passcode", "pwd", "authorization", "cookie", "jwt", "connection_string", "access_key", "ssh_key",
    "master_key", "encryption_key", "client_key", "пароль",
  ])("%s — ключ meta копию отклоняет", (key) => {
    expect(isSecretMetaKey(key)).toBe(true);
  });

  // Ключи `meta`, которые пишет продукт (поиск записи в `meta` по `src`), и слова, не применяемые к копии.
  it.each([
    "instance_uuid", "node_id", "role", "persist_gen", "key_state", "owner_recovery_hash", "owner_recovery_pending",
    "schema_version", "restored_from", "journal_verified_seq:node-1", "freeze_new:campaign:c1", "revoked:agent-1",
    "task_graph_rev:c1", "probe_failed:3", "attempt:a1", "thread:n1:t1", "send_block:o1", "dispatch_block:a1",
    "dispatch_first_miss:d1", "dispatch_retried:d1", "binding_conflict:d1", "question:q_code:a1",
    "duplicate_thread_needs_owner:d1", "inbox:k1", "backup_last_file", "backup_last_sha256", "backup_last_verified_at",
    "backup_verified_for_version", "pass", "auth_mode", "dsn", "otp", "bearer",
  ])("%s — копию не отклоняет", (key) => {
    expect(isSecretMetaKey(key)).toBe(false);
  });
});

describe("P7-08d (1): проверка копии читает перечень", () => {
  const open: TestStorage[] = [];
  afterEach(() => {
    for (const s of open.splice(0)) s.close();
    removeTempDirs();
  });

  const backup = (key: string) => {
    const storage = createTestStorage();
    open.push(storage);
    const p = storage.port;
    p.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL)");
    for (const [k, v] of [["schema_version", "1"], ["instance_uuid", "11111111-2222-4333-8444-555555555555"], [key, "x"]]) {
      p.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'test')", [k as string, v as string]);
    }
    const root = makeTempDir();
    const files = createTestBackupFiles();
    files.makeDirectory(`${root}/plugin`, 0o700);
    const result = runBackup({ port: p, backup: createTestBackupSql(p), files, now: () => 0, backupPath: `${root}/b`, pluginDirs: [`${root}/plugin`], safeMode: () => null });
    return result.ok ? "ok" : result.error.code;
  };

  // `session_cookie`, `ssh_key_id` прежняя проверка пропускала бы только второе; первое — новое имя из перечня.
  it.each([["session_cookie", "contains_secret"], ["jwt_value", "contains_secret"], ["duplicate_thread_needs_owner:d1", "ok"],
    ["revoked:thr_a1jwtk9q2x", "ok"], ["task_graph_rev:thr_9pwdzz01ab", "ok"], ["inbox:node_qjwt7pwd", "ok"],
    ["any_key:v1", "contains_secret"], ["x_key.backup", "contains_secret"], ["db_pwd:v1", "contains_secret"], ["userPwd", "contains_secret"],
    // Случайный номер карточки с PWD внутри (30.12.2026) остановил все копии; имя ветки — данные, а не имя записи.
    ["pipeline:card-scope:01MB1RZV3PWD0WEQRBRQTNWWYT", "ok"], ["pipeline:stripped:01SEED0000HMAC000000000000", "ok"],
    ["pipeline:tidy-refs:card:01MB1RZV3PWD0WEQRBRQTNWWYT:feature/token-refresh-thr_aaaa1111bb:0c400ec5", "ok"],
    ["ideas-project:11111111-2222-4333-8444-555555555555:proj_xSeedNdg", "ok"],
    ["session_token:01MB1RZV3PWD0WEQRBRQTNWWYT", "contains_secret"], ["node:01MB1RZV3AAA0WEQRBRQTNWWYT:private_key", "contains_secret"],
    ["pipeline:token:01MB1RZV3AAA0WEQRBRQTNWWYT", "contains_secret"], ["01MB1RZV3PWD0WEQRBRQTNWWYTX", "contains_secret"],
    ["jwtKey", "contains_secret"], ["auth.jwt", "contains_secret"], ["pwd2", "contains_secret"], ["JWTValue", "contains_secret"],
  ])("meta.%s → %s", (key, expected) => {
    expect(backup(key)).toBe(expected);
  });
});
