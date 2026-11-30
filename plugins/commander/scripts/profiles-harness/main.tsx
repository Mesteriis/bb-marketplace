// Screenshot harness for the connections page: the real components, BB-like theme variables, scripted interaction.
import { createRoot } from "react-dom/client";
import { useState } from "react";
import type { ProfileView } from "../../src/core/connection-profile.ts";
import type { ExtensionProfileProtocol } from "../../src/core/wire/rpc.ts";
import { EndpointPicker } from "../../src/ui/endpoint-picker.tsx";
import type { ProfilesActions, VaultState } from "../../src/ui/profile-actions.ts";
import { ProfilesPage } from "../../src/ui/profiles.tsx";
import "../../src/ui/workspace.css";

const at = "2026-11-28T14:20:00.000Z";
const base = { createdAt: at, hasSecret: true, probePath: null, probeMarks: [] as string[], probeStale: false, targetGeneration: 0, revision: 0, secretAt: "2026-11-27T18:05:00.000Z" as string | null, warnings: [] as ProfileView["warnings"] };
const probe = { at, target: "a".repeat(64), server: "MinIO", etag: null, atomicCreate: true, atomicReplace: true, versioning: false };
const atomic = { state: "atomic", write: true, window: false, atomicReplace: true } as const;
const unverified = { state: "unverified", write: false, window: false, atomicReplace: false } as const;
const pin = { sha256: "3fa9c1075eb2884d196cf02a73e50b9d44a18e36c75f12b9d0683af4912c7e05", certPem: "x" };
const profiles: ProfileView[] = [
  { ...base, id: "00000000-0000-4000-8000-000000000001", protocol: "s3", name: "assets-prod", host: "s3.example.test", port: 443, username: "commander-sync", bucket: "site-assets", region: "eu-central-1", tls: "required", tlsPin: null, checkWindowConsent: false, probe, write: atomic },
  { ...base, id: "00000000-0000-4000-8000-000000000002", protocol: "s3", name: "minio-stand", host: "127.0.0.1", port: 9000, username: "stand-user", bucket: "commander-test", region: "us-east-1", tls: "required", tlsPin: pin, checkWindowConsent: false, probe, write: atomic, warnings: ["tls_pinned"] },
  { ...base, id: "00000000-0000-4000-8000-000000000003", protocol: "webdav", name: "docs-webdav", host: "dav.example.test", port: 443, username: "alex", root: "/files/alex/docs", tls: "required", tlsPin: null, probe: { ...probe, atomicCreate: false }, write: { state: "unconfirmed", write: false, window: false, atomicReplace: true } },
  { ...base, id: "00000000-0000-4000-8000-000000000004", protocol: "smb", name: "nas-share", host: "nas.example.test", port: 445, username: "backup-rw", domain: "WORKGROUP", share: "backup", signing: "required", encryption: "preferred", encryptionConsent: true, probe, write: atomic, warnings: ["smb_encryption_preferred", "smb_ntlm_unauthenticated"] },
  { ...base, id: "00000000-0000-4000-8000-000000000005", protocol: "ftp", name: "old-ftp", host: "ftp.example.test", port: 21, username: "legacy", root: "/", tls: "none", tlsPin: null, plaintextConsent: true, checkWindowConsent: false, probe: null, write: unverified, warnings: ["ftp_plaintext"] },
  { ...base, id: "00000000-0000-4000-8000-000000000006", protocol: "ftp", name: "media-ftps", host: "ftp.example.test", port: 990, username: "media", root: "/media", tls: "implicit", tlsPin: pin, plaintextConsent: false, checkWindowConsent: false, hasSecret: false, probe: null, write: unverified, warnings: ["tls_pinned"] },
];
const CERT = { sha256: pin.sha256, subject: "CN=minio.stand.test", notAfter: "20.11.2027", selfSigned: true, certPem: "x" };
const CHANGED = { ...CERT, sha256: "3fa9c1075eb2884d196cf02a73e50b9d44a18e36c75f12b9d0683af4912c7e05".replace("44a18e36", "8b17d24e") };
const probePath = ".commander-probe-7c1e4a90-1111-4222-8333-444455556666";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function click(text: RegExp | string, within: ParentNode = document) {
  const match = (value: string) => typeof text === "string" ? value.trim() === text : text.test(value);
  const element = [...within.querySelectorAll<HTMLElement>("button, tr, [role=radio], a, label")].find((item) => match(item.textContent ?? "") || match(item.getAttribute("aria-label") ?? ""));
  if (!element) throw new Error("no element for " + String(text));
  element.click();
  await sleep(40);
}
function fill(label: string, value: string) {
  const input = [...document.querySelectorAll<HTMLInputElement>("input")].find((item) => item.labels?.[0]?.textContent?.trim() === label || item.placeholder === label);
  if (!input) throw new Error("no field " + label);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
function press(target: Element | null, key: string, init: KeyboardEventInit = {}) {
  (target ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
}

const actions = (overrides: Partial<ProfilesActions> = {}): ProfilesActions => ({
  create: async (draft) => ({ ...profiles[0], ...draft } as ProfileView),
  update: async (_id, draft) => ({ profile: { ...profiles[0], ...draft } as ProfileView, retargeted: false }),
  remove: async () => undefined,
  resolveProbe: async () => undefined,
  setSecret: async () => undefined,
  test: async (_id, _generation, confirm) => confirm
    ? { kind: "result", tls: null, cleanup: "removed", steps: [{ id: "create", ok: true }, { id: "replace", ok: true }, { id: "cleanup", ok: true }, { id: "put_if_absent", ok: false }], probe: { ...probe, atomicCreate: false },
      profile: { ...profiles[2], probe: { ...probe, atomicCreate: false }, write: { state: "unconfirmed", write: false, window: false, atomicReplace: true } } as ProfileView }
    : { kind: "confirm", probePath, token: "00000000-0000-4000-8000-0000000000ee" },
  impact: async () => ({ grants: 2, plans: 1 }),
  ...overrides,
});

function Page(props: { list?: ProfileView[] | null; error?: boolean; vault?: VaultState; startNew?: boolean | string; acts?: ProfilesActions; extensionProtocols?: ExtensionProfileProtocol[] }) {
  const [vault, setVault] = useState<VaultState>(props.vault ?? "ok");
  return <div style={{ height: "100vh" }}><ProfilesPage extensionProtocols={props.extensionProtocols} profiles={props.list === undefined ? profiles : props.list} error={props.error ? { code: "internal", message: "x" } : null} vault={vault}
    grants={[{ threadId: "t1", endpoint: ("s3:" + profiles[0].id) as never, scope: { segments: [] }, permissions: ["read"] }, { threadId: "t2", endpoint: ("s3:" + profiles[0].id) as never, scope: { segments: [] }, permissions: ["read"] },
      { threadId: "t3", endpoint: ("webdav:" + profiles[2].id) as never, scope: { segments: [] }, permissions: ["read"] }]}
    actions={props.acts ?? actions()} onReload={() => undefined} onVault={setVault} startNew={props.startNew} /></div>;
}

const endpoints = [
  { id: "host:test", provider: "local", label: "MacBook Pro", machine: "MacBook Pro", hostId: "test", readOnly: false, caseSensitive: false },
  { id: "sftp:00000000-0000-4000-8000-0000000000b1", provider: "sftp", label: "test-sftp", machine: "h:22", hostId: null, readOnly: false, caseSensitive: true },
  ...profiles.map((profile) => ({ id: `${profile.protocol}:${profile.id}`, provider: profile.protocol, label: profile.name, machine: `${profile.host}:${profile.port}`, hostId: null, readOnly: true, caseSensitive: true })),
] as never;

async function drive(scene: string) {
  const grid = () => document.querySelector("[role=grid]");
  const row = (name: string) => [...document.querySelectorAll("tbody tr")].find((item) => item.textContent?.includes(name)) as HTMLElement;
  switch (scene) {
    case "list": break;
    case "form-s3":
      await click("Новое подключение⌘N"); fill("Название", "garage-stand"); fill("Сервер", "127.0.0.1"); fill("Порт", "3900"); fill("Бакет", "commander-test"); fill("Регион", "garage");
      fill("Access key ID", "garage-user"); fill("Secret access key", "x".repeat(19)); await sleep(30); break;
    case "form-ftp":
      await click("Новое подключение⌘N"); await click("FTP", document.querySelector("[role=dialog] .pf-seg")!); fill("Название", "old-ftp"); fill("Сервер", "ftp.example.test"); fill("Пользователь", "legacy");
      fill("Пароль", "x".repeat(19)); await click("Без шифрования"); await sleep(30); break;
    case "secret":
      row("assets-prod").click(); await sleep(30); await click("Заменить…"); fill("Secret access key", "x".repeat(40)); await sleep(30); break;
    case "retarget":
      row("assets-prod").click(); await sleep(30); press(grid(), "Enter"); await sleep(60); fill("Бакет", "site-assets-staging"); await click(/^Сохранить/); await sleep(150); break;
    case "tls-first": {
      const acts = actions({ test: async (_id, _generation, confirm) => confirm ? { kind: "result", tls: CERT, cleanup: "none", steps: [{ id: "tls", ok: true }], probe: null, profile: { ...profiles[1], tlsPin: null } as ProfileView } : { kind: "confirm", probePath, token: "00000000-0000-4000-8000-0000000000ee" } });
      root.render(<Page acts={acts} list={profiles.map((profile, index) => index === 1 ? { ...profile, tlsPin: null } as ProfileView : profile)} />); await sleep(60);
      row("minio-stand").click(); await sleep(30); press(grid(), "t"); await sleep(80); await click(/Проверить и записать пробу/); await sleep(80); await click(/Показать сертификат/); await sleep(60); break;
    }
    case "tls-changed": {
      const acts = actions({ test: async (_id, _generation, confirm) => confirm ? { kind: "result", tls: CHANGED, cleanup: "none", steps: [{ id: "tls", ok: true }], probe: null, profile: profiles[1] } : { kind: "confirm", probePath, token: "00000000-0000-4000-8000-0000000000ee" } });
      root.render(<Page acts={acts} />); await sleep(60);
      row("minio-stand").click(); await sleep(30); press(grid(), "t"); await sleep(80); await click(/Проверить и записать пробу/); await sleep(80); await click(/Показать сертификат/); await sleep(60); break;
    }
    case "probe-confirm": row("assets-prod").click(); await sleep(30); press(grid(), "t"); await sleep(100); break;
    case "probe-result": row("docs-webdav").click(); await sleep(30); press(grid(), "t"); await sleep(100); await click(/Проверить и записать пробу/); await sleep(100); break;
    case "detail": row("nas-share").click(); await sleep(60); break;
    case "capabilities": row("assets-prod").click(); await sleep(40); await click("Матрица возможностей…"); await sleep(80); break;
    case "help": press(grid(), "?"); await sleep(60); break;
    case "remove": row("old-ftp").click(); await sleep(30); press(grid(), "Backspace", { metaKey: true }); await sleep(60); break;
    default: break;
  }
  (window as unknown as { __ready: boolean }).__ready = true;
}
const safeDrive = (scene: string) => drive(scene).catch((error: unknown) => {
  console.error("scene " + scene + ": " + String(error));
  (window as unknown as { __ready: boolean }).__ready = true;
});

const params = new URLSearchParams(location.search);
const scene = params.get("scene") ?? "list";
const root = createRoot(document.getElementById("root")!);
const extensionProtocol: ExtensionProfileProtocol = { kind: "fixture-ro", title: "Файлы каталога", profileSchema: {
  repository: { type: "string", title: "Репозиторий" }, depth: { type: "number", title: "Глубина" },
  hidden: { type: "boolean", title: "Показывать скрытые файлы" }, token: { type: "secret", title: "Токен доступа" },
} };
const disabledProfile: ProfileView = {
  ...base, id: "00000000-0000-4000-8000-00000000000a", protocol: "fixture-ro", name: "Каталог отчётов",
  host: "catalog.example.test", port: 443, username: "reader", tls: "required", tlsPin: null,
  plaintextConsent: false, config: { repository: "reports", depth: 2, hidden: false }, extensionState: "disabled",
  probe: null, write: { state: "unconfirmed", write: false, window: false, atomicReplace: false },
};
const special: Record<string, JSX.Element> = {
  "form-addressless": <Page list={[]} startNew="git-ro" extensionProtocols={[{
    kind: "git-ro", title: "Локальный Git", address: "none",
    profileSchema: { repository: { type: "string", title: "Репозиторий" }, ref: { type: "string", title: "Ветка, тег или коммит" } },
  }]} />,
  "form-extension": <Page startNew="fixture-ro" extensionProtocols={[extensionProtocol]} />,
  "extension-disabled": <Page list={[disabledProfile, profiles[0]]} />,
  loading: <Page list={null} vault="unknown" />,
  empty: <Page list={[]} />,
  error: <Page list={null} error vault="unknown" />,
  vault: <Page vault="unavailable" list={profiles.slice(0, 4)} />,
  picker: <div className="cm-workspace" style={{ height: "100vh" }}><div className="cm-source" style={{ paddingTop: 12 }}>
    <EndpointPicker label="Правая панель" endpoints={endpoints} current={(endpoints as { id: string }[])[1] as never} profiles={profiles} onSelect={() => undefined} onProfiles={() => undefined} /></div></div>,
};
root.render(special[scene] ?? <Page startNew={false} />);
setTimeout(() => {
  if (scene === "picker") (document.querySelector(".cm-picker-trigger") as HTMLElement).click();
  void sleep(60).then(() => special[scene] && scene !== "picker" ? ((window as unknown as { __ready: boolean }).__ready = true) : safeDrive(scene));
}, 80);
