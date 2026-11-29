import { describe, expect, test } from "vitest";
import type { ProfileView } from "../core/connection-profile.ts";
import {
  attentionCount, blankForm, defaultPort, draftOf, formFromProfile, pageTitle, protectionOf, targetRows, type FormState,
} from "./profile-model.ts";

const base = {
  id: "5b568675-f842-4a96-83e0-78ae53d96024", createdAt: "2026-11-28T10:00:00.000Z", hasSecret: true, probe: null, probeStale: false,
  probePath: null, probeMarks: [] as string[], targetGeneration: 0, revision: 0, secretAt: "2026-11-27T18:05:00.000Z", warnings: [] as ProfileView["warnings"], write: { state: "unverified", write: false, window: false, atomicReplace: false } as ProfileView["write"],
  name: "assets-prod", host: "s3.example.test", port: 443, username: "AKIDEXAMPLE",
};
const s3: ProfileView = { ...base, protocol: "s3", bucket: "site-assets", region: "eu-central-1", tls: "required", tlsPin: null, checkWindowConsent: false };
const ftp: ProfileView = { ...base, protocol: "ftp", name: "old-ftp", host: "ftp.example.test", port: 21, root: "/", tls: "none", tlsPin: null, plaintextConsent: true, checkWindowConsent: false, warnings: ["ftp_plaintext"] };
const smb: ProfileView = { ...base, protocol: "smb", name: "nas", host: "nas.example.test", port: 445, domain: "WORKGROUP", share: "backup", signing: "required", encryption: "preferred", encryptionConsent: true, checkWindowConsent: false, warnings: ["smb_encryption_preferred", "smb_ntlm_unauthenticated"] };

describe("form and draft", () => {
  test("a blank form has the protocol's default port, root and region", () => {
    expect(defaultPort("s3")).toBe(443);
    expect(defaultPort("webdav")).toBe(443);
    expect(defaultPort("smb")).toBe(445);
    expect(defaultPort("ftp", "explicit")).toBe(21);
    expect(defaultPort("ftp", "implicit")).toBe(990);
    expect(blankForm("ftp")).toMatchObject({ protocol: "ftp", port: "21", root: "/", ftpTls: "explicit", secret: "", plaintextConsent: false });
    expect(blankForm("s3")).toMatchObject({ protocol: "s3", port: "443", region: "us-east-1" });
  });

  test("a view becomes a form with an empty secret and back into the same draft", () => {
    const form = formFromProfile(s3);
    expect(form).toMatchObject({ protocol: "s3", name: "assets-prod", host: "s3.example.test", port: "443", bucket: "site-assets", region: "eu-central-1", username: "AKIDEXAMPLE", secret: "" });
    expect(draftOf(form)).toEqual({ ok: true, draft: {
      protocol: "s3", name: "assets-prod", host: "s3.example.test", port: 443, username: "AKIDEXAMPLE", bucket: "site-assets",
      region: "eu-central-1", tls: "required", tlsPin: null, checkWindowConsent: false,
    } });
  });

  test("the secret is never part of a draft", () => {
    const result = draftOf({ ...formFromProfile(s3), secret: "s3cr3t-fixture" });
    expect(JSON.stringify(result)).not.toContain("s3cr3t-fixture");
  });

  test("ftp without encryption and without consent is not a draft; the problem is on the consent", () => {
    const form: FormState = { ...formFromProfile(ftp), plaintextConsent: false };
    expect(draftOf(form)).toEqual({ ok: false, problems: { plaintextConsent: "Отметьте согласие, чтобы сохранить" } });
    expect(draftOf({ ...form, plaintextConsent: true }).ok).toBe(true);
  });

  test("smb preferred encryption without consent is not a draft", () => {
    const form: FormState = { ...formFromProfile(smb), encryptionConsent: false };
    expect(draftOf(form)).toEqual({ ok: false, problems: { encryptionConsent: "Отметьте согласие, чтобы сохранить" } });
  });

  test("bad fields are reported by field name", () => {
    const result = draftOf({ ...formFromProfile(s3), host: "https://x", port: "0", bucket: "A" });
    expect(result.ok).toBe(false);
    expect(Object.keys((result as { problems: object }).problems).sort()).toEqual(["bucket", "host", "port"]);
  });

  test("a form with an empty domain makes a null domain", () => {
    const result = draftOf({ ...formFromProfile(smb), domain: "  ", encryption: "required", encryptionConsent: false });
    expect(result).toMatchObject({ ok: true, draft: { protocol: "smb", domain: null, encryption: "required" } });
  });
});

describe("target rows", () => {
  test("only the changed rows are marked; host case alone is not a change", () => {
    const form = { ...formFromProfile(s3), host: "S3.EXAMPLE.TEST", bucket: "site-assets-staging" };
    expect(targetRows(s3, form)).toEqual([
      { field: "host", label: "Сервер", was: "s3.example.test:443", now: "S3.EXAMPLE.TEST:443", changed: false },
      { field: "bucket", label: "Бакет", was: "site-assets", now: "site-assets-staging", changed: true },
    ]);
  });

  test("the resource row is share for smb and root for ftp", () => {
    expect(targetRows(smb, { ...formFromProfile(smb), share: "other" }).at(-1)).toEqual({ field: "share", label: "Share", was: "backup", now: "other", changed: true });
    expect(targetRows(ftp, formFromProfile(ftp)).at(-1)).toEqual({ field: "root", label: "Корень", was: "/", now: "/", changed: false });
  });

  test("a changed port is a change of the server row", () => {
    expect(targetRows(s3, { ...formFromProfile(s3), port: "9000" })[0]).toMatchObject({ changed: true, now: "s3.example.test:9000" });
  });
});

describe("protection, attention and title", () => {
  test("protection badge per profile", () => {
    expect(protectionOf(s3)).toEqual({ tone: "ok", text: "TLS · системный сертификат" });
    expect(protectionOf({ ...s3, tlsPin: { sha256: "a".repeat(64), certPem: "x" } })).toEqual({ tone: "info", text: "TLS · отпечаток закреплён" });
    expect(protectionOf(ftp)).toEqual({ tone: "bad", text: "Без шифрования" });
    expect(protectionOf(smb)).toEqual({ tone: "warn", text: "Шифрование желательное" });
    expect(protectionOf({ ...smb, encryption: "required", encryptionConsent: false, warnings: ["smb_ntlm_unauthenticated"] })).toEqual({ tone: "ok", text: "Подпись и шифрование SMB3" });
    expect(protectionOf({ ...ftp, tls: "implicit", plaintextConsent: false, warnings: [], tlsPin: { sha256: "a".repeat(64), certPem: "x" } })).toEqual({ tone: "info", text: "Неявный TLS · отпечаток" });
    expect(protectionOf({ ...ftp, tls: "explicit", plaintextConsent: false, warnings: [] })).toEqual({ tone: "ok", text: "FTPS (STARTTLS) · системный сертификат" });
  });

  test("attention counts profiles without a secret and profiles with a risk warning", () => {
    expect(attentionCount([s3, ftp, smb, { ...s3, hasSecret: false }])).toBe(3);
    expect(attentionCount([s3])).toBe(0);
  });

  test("the window title follows the list", () => {
    expect(pageTitle([s3])).toBe("Подключения — Commander");
    expect(pageTitle([s3, { ...s3, hasSecret: false }])).toBe("(1) Подключения: нужен секрет — Commander");
    expect(pageTitle([])).toBe("Подключения — Commander");
  });
});
