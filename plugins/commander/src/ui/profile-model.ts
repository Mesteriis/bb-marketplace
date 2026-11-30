import { ProfileDraft, profileAddress, type NetworkProtocol, type ProfileView, type TlsPin } from "../core/connection-profile.ts";

import { ExtensionProtocol } from "../core/protocol-kind.ts";

export const PROTOCOLS: readonly NetworkProtocol[] = ["s3", "webdav", "smb", "ftp"];
export const protocolName: Record<NetworkProtocol, string> = { s3: "S3", webdav: "WebDAV", smb: "SMB", ftp: "FTP" };
export const protocolBadge: Record<NetworkProtocol, string> = { s3: "S3", webdav: "DAV", smb: "SMB", ftp: "FTP" };

export type FtpTls = "explicit" | "implicit" | "none";
/** Every field of every protocol's form as the owner types it. `secret` lives only in the field and is never part of a draft. */
export interface FormState {
  protocol: NetworkProtocol;
  name: string; host: string; port: string; username: string;
  bucket: string; region: string; root: string; share: string; domain: string;
  encryption: "required" | "preferred"; encryptionConsent: boolean;
  ftpTls: FtpTls; plaintextConsent: boolean; checkWindowConsent: boolean;
  pin: TlsPin | null;
  secret: string;
  extensionTls: "required" | "none";
  extensionConfig: Record<string, string | number | boolean>;
  extensionSecrets: Record<string, string>;
}

export function defaultPort(protocol: NetworkProtocol, ftpTls: FtpTls = "explicit"): number {
  return protocol === "smb" ? 445 : protocol === "ftp" ? (ftpTls === "implicit" ? 990 : 21) : 443;
}

export function blankForm(protocol: NetworkProtocol): FormState {
  return {
    protocol, name: "", host: "", port: String(defaultPort(protocol)), username: "", bucket: "", region: protocol === "s3" ? "us-east-1" : "",
    root: "/", share: "", domain: "", encryption: "required", encryptionConsent: false, ftpTls: "explicit", plaintextConsent: false,
    checkWindowConsent: false, pin: null, secret: "", extensionTls: "required", extensionConfig: {}, extensionSecrets: {},
  };
}

export function formFromProfile(profile: ProfileView): FormState {
  const base = { ...blankForm(profile.protocol), name: profile.name };
  const form = "host" in profile ? { ...base, host: profile.host, port: String(profile.port), username: profile.username } : base;
  if ("config" in profile) return profile.address === "none" ? { ...form, extensionConfig: profile.config }
    : { ...form, extensionTls: profile.tls, extensionConfig: profile.config, plaintextConsent: profile.plaintextConsent, pin: profile.tlsPin };
  switch (profile.protocol) {
    case "s3": return { ...form, bucket: profile.bucket, region: profile.region, pin: profile.tlsPin, checkWindowConsent: profile.checkWindowConsent };
    case "webdav": return { ...form, root: profile.root, pin: profile.tlsPin, checkWindowConsent: profile.checkWindowConsent };
    case "smb": return { ...form, share: profile.share, domain: profile.domain ?? "", encryption: profile.encryption, encryptionConsent: profile.encryptionConsent, checkWindowConsent: profile.checkWindowConsent };
    case "ftp": return { ...form, root: profile.root, ftpTls: profile.tls, pin: profile.tlsPin, plaintextConsent: profile.plaintextConsent, checkWindowConsent: profile.checkWindowConsent };
  }
}

type Field = keyof FormState;
export type FormProblems = Partial<Record<Field, string>>;
const consentText = "Отметьте согласие, чтобы сохранить";
const invalidText = "Проверьте значение";

/** The draft the server takes, or the problems by field. The secret is not read here. */
export function draftOf(form: FormState, address: "network" | "none" = "network"): { ok: true; draft: ProfileDraft } | { ok: false; problems: FormProblems } {
  const common = { name: form.name.trim(), host: form.host.trim(), port: /^\d{1,5}$/.test(form.port.trim()) ? Number(form.port) : 0, username: form.username.trim() };
  const candidate = ExtensionProtocol.safeParse(form.protocol).success
    ? address === "none"
      ? { protocol: form.protocol, address: "none", name: common.name, config: form.extensionConfig }
      : { protocol: form.protocol, ...common, config: form.extensionConfig, tls: form.extensionTls, plaintextConsent: form.plaintextConsent, tlsPin: form.pin }
    : form.protocol === "s3"
    ? { protocol: "s3", ...common, bucket: form.bucket.trim(), region: form.region.trim(), tls: "required", tlsPin: form.pin, checkWindowConsent: form.checkWindowConsent }
    : form.protocol === "webdav"
      ? { protocol: "webdav", ...common, root: form.root.trim(), tls: "required", tlsPin: form.pin, checkWindowConsent: form.checkWindowConsent }
      : form.protocol === "smb"
        ? { protocol: "smb", ...common, domain: form.domain.trim() || null, share: form.share.trim(), signing: "required", encryption: form.encryption, encryptionConsent: form.encryptionConsent, checkWindowConsent: form.checkWindowConsent }
        : { protocol: "ftp", ...common, root: form.root.trim(), tls: form.ftpTls, tlsPin: form.ftpTls === "none" ? null : form.pin, plaintextConsent: form.plaintextConsent, checkWindowConsent: form.checkWindowConsent };
  const parsed = ProfileDraft.safeParse(candidate);
  if (parsed.success) return { ok: true, draft: parsed.data };
  const problems: FormProblems = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path[0];
    if (typeof key !== "string" || key in problems) continue;
    problems[key === "tlsPin" ? "pin" : key === "tls" ? "ftpTls" : key as Field] = key === "plaintextConsent" || key === "encryptionConsent" ? consentText : invalidText;
  }
  return { ok: false, problems };
}

export interface TargetRow { field: "host" | "bucket" | "share" | "root" | "config"; label: string; was: string; now: string; changed: boolean }

/** The address as the owner sees it, before and after: the server and the bucket, share or root. */
export function targetRows(old: ProfileView, form: FormState, address: "network" | "none" = "network"): TargetRow[] {
  const rows: TargetRow[] = [];
  if (profileAddress(old) === "network" || address === "network") {
    const was = "host" in old ? `${old.host}:${old.port}` : "Без сетевого адреса";
    const now = address === "network" ? `${form.host.trim()}:${form.port.trim()}` : "Без сетевого адреса";
    rows.push({ field: "host", label: "Сервер", was, now, changed: was.toLowerCase() !== now.toLowerCase() });
  }
  if ("config" in old) {
    const changed = Object.keys(old.config).length !== Object.keys(form.extensionConfig).length
      || Object.entries(old.config).some(([name, value]) => form.extensionConfig[name] !== value)
      || (address === "network" && old.address !== "none" && (
        old.tls !== form.extensionTls || old.tlsPin?.sha256 !== form.pin?.sha256 || old.plaintextConsent !== form.plaintextConsent
      ));
    if (changed) rows.push({ field: "config", label: "Настройки подключения", was: "Сохранённые", now: "Изменённые", changed: true });
    return rows;
  }
  const resource = old.protocol === "s3" ? { field: "bucket" as const, label: "Бакет", was: old.bucket, now: form.bucket.trim() }
    : old.protocol === "smb" ? { field: "share" as const, label: "Share", was: old.share, now: form.share.trim() }
      : { field: "root" as const, label: "Корень", was: old.root, now: form.root.trim() };
  rows.push({ ...resource, changed: resource.was !== resource.now });
  return rows;
}

export type Tone = "ok" | "info" | "warn" | "bad";
export function protectionOf(profile: ProfileView): { tone: Tone; text: string } {
  const pinned = "tlsPin" in profile && profile.tlsPin !== null;
  if ("config" in profile) {
    if (profile.addressMismatch) return { tone: "bad", text: "Изменился формат адреса" };
    if (profile.extensionState) return { tone: "bad", text: {
      disabled: "Расширение отключено", modified: "Пакет расширения изменён",
      incompatible: "Расширение несовместимо", crashed: "Сбой расширения",
    }[profile.extensionState] };
    if (profile.address === "none") return { tone: "info", text: "Без сетевого адреса" };
    if (profile.tls === "none") return { tone: "bad", text: "Без шифрования" };
    return pinned ? { tone: "info", text: "TLS · отпечаток закреплён" } : { tone: "ok", text: "TLS · системный сертификат" };
  }
  if (profile.protocol === "smb") {
    return profile.encryption === "preferred" ? { tone: "warn", text: "Шифрование желательное" } : { tone: "ok", text: "Подпись и шифрование SMB3" };
  }
  if (profile.protocol === "ftp") {
    if (profile.tls === "none") return { tone: "bad", text: "Без шифрования" };
    const kind = profile.tls === "implicit" ? "Неявный TLS" : "FTPS (STARTTLS)";
    return pinned ? { tone: "info", text: kind + " · отпечаток" } : { tone: "ok", text: kind + " · системный сертификат" };
  }
  return pinned ? { tone: "info", text: "TLS · отпечаток закреплён" } : { tone: "ok", text: "TLS · системный сертификат" };
}

export const needsAttention = (profile: ProfileView) =>
  !!profile.extensionState || (profile.secretSupported !== false && !profile.hasSecret) || profile.warnings.includes("ftp_plaintext") || profile.warnings.includes("smb_encryption_preferred");
export const attentionCount = (profiles: readonly ProfileView[]) => profiles.filter(needsAttention).length;

/** The window title: the list, and how many profiles still need a secret. */
export function pageTitle(profiles: readonly ProfileView[]): string {
  const missing = profiles.filter((profile) => profile.secretSupported !== false && !profile.hasSecret).length;
  return missing ? `(${missing}) Подключения: нужен секрет — Commander` : "Подключения — Commander";
}

export const endpointIdOf = (profile: Pick<ProfileView, "protocol" | "id">) => `${profile.protocol}:${profile.id}`;
