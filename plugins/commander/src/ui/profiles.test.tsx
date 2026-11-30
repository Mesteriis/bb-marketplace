// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// Dates are drawn in local time; the literals below are UTC.
process.env.TZ = "UTC";
import { s3Matrix } from "../core/capability-matrix.ts";
import type { ProfileView } from "../core/connection-profile.ts";
import type { AgentGrant } from "../core/wire/rpc.ts";
import { EndpointPicker } from "./endpoint-picker.tsx";
import type { ProfilesActions } from "./profile-actions.ts";
import { ProfilesPage, type ProfilesPageProps } from "./profiles.tsx";

vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_Icon: ({ name }: { name: string }) => <svg aria-hidden="true" data-test-icon={name} />,
}));
afterEach(cleanup);
beforeEach(() => { document.title = "Commander"; });

const SECRET = "s3cr3t-fixture";
const base = {
  createdAt: "2026-11-28T10:00:00.000Z", hasSecret: true, probe: null, probeStale: false, probePath: null, probeMarks: [] as string[], targetGeneration: 0, revision: 0, secretAt: "2026-11-27T18:05:00.000Z" as string | null,
  warnings: [] as ProfileView["warnings"], write: { state: "unverified", write: false, window: false, atomicReplace: false } as ProfileView["write"],
};
const assets: ProfileView = { ...base, id: "00000000-0000-4000-8000-000000000001", protocol: "s3", name: "assets-prod", host: "s3.example.test", port: 443, username: "commander-sync", bucket: "site-assets", region: "eu-central-1", tls: "required", tlsPin: null, checkWindowConsent: false };
const oldFtp: ProfileView = { ...base, id: "00000000-0000-4000-8000-000000000002", protocol: "ftp", name: "old-ftp", host: "ftp.example.test", port: 21, username: "legacy", root: "/", tls: "none", tlsPin: null, plaintextConsent: true, checkWindowConsent: false, warnings: ["ftp_plaintext"] };
const media: ProfileView = { ...base, id: "00000000-0000-4000-8000-000000000003", hasSecret: false, protocol: "webdav", name: "docs-webdav", host: "dav.example.test", port: 443, username: "alex", root: "/files/alex/docs", tls: "required", tlsPin: null, checkWindowConsent: false };
const nas: ProfileView = { ...base, id: "00000000-0000-4000-8000-000000000004", protocol: "smb", name: "nas-share", host: "nas.example.test", port: 445, username: "backup-rw", domain: "WORKGROUP", share: "backup", signing: "required", encryption: "required", encryptionConsent: false, checkWindowConsent: false, warnings: ["smb_ntlm_unauthenticated"] };

function actions(overrides: Partial<ProfilesActions> = {}): ProfilesActions & { [K in keyof ProfilesActions]: ReturnType<typeof vi.fn> } {
  return {
    create: vi.fn(async (draft) => ({ ...assets, ...draft, id: "00000000-0000-4000-8000-0000000000aa", hasSecret: false } as ProfileView)),
    update: vi.fn(async (_id, draft) => ({ profile: { ...assets, ...draft } as ProfileView, retargeted: false })),
    remove: vi.fn(async () => undefined),
    resolveProbe: vi.fn(async () => undefined),
    setSecret: vi.fn(async () => undefined),
    test: vi.fn(async () => ({ kind: "confirm" as const, probePath: ".commander-probe-0b8e2f5c-6a52-4c3a-9b57-8a0a7a1f7a11", token: "00000000-0000-4000-8000-0000000000ee" })),
    impact: vi.fn(async () => ({ grants: 2, plans: 1 })),
    ...overrides,
  } as never;
}
function page(props: Partial<ProfilesPageProps> = {}, acts = actions()) {
  const onReload = vi.fn(), onVault = vi.fn();
  const view = render(<ProfilesPage profiles={[assets, oldFtp, media, nas]} error={null} vault="unknown" grants={[]} actions={acts} onReload={onReload} onVault={onVault} {...props} />);
  return { ...view, acts, onReload, onVault };
}
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

test("lists the profiles with protection, secret state, agent grants, counts and the window title", () => {
  const grants: AgentGrant[] = [{ threadId: "t1", endpoint: "s3:" + assets.id as never, scope: { segments: [] }, permissions: ["read"] }, { threadId: "t2", endpoint: "s3:" + assets.id as never, scope: { segments: [] }, permissions: ["read"] }];
  page({ grants });
  const rows = within(screen.getByRole("grid", { name: "Подключения" })).getAllByRole("row").slice(1);
  expect(rows.map((row) => row.querySelector(".pf-name")?.textContent)).toEqual(["S3assets-prod", "FTPold-ftp", "DAVdocs-webdav", "SMBnas-share"]);
  expect(within(rows[0]).getByText("TLS · системный сертификат")).toBeTruthy();
  expect(within(rows[0]).getByText("задан")).toBeTruthy();
  expect(rows[0].querySelector(".pf-col-agents")?.textContent).toBe("2");
  expect(within(rows[1]).getByText("Без шифрования")).toBeTruthy();
  expect(within(rows[2]).getByText("нужен секрет")).toBeTruthy();
  expect(screen.getByText(/4 подключения/)).toBeTruthy();
  expect(screen.getByText("2 требуют внимания")).toBeTruthy();
  expect(document.title).toBe("(1) Подключения: нужен секрет — Commander");
});

test("states: loading, empty with the four protocols, and a read error with a retry", () => {
  const loading = page({ profiles: null });
  expect(screen.getByRole("status", { name: "Читаю профили" })).toBeTruthy();
  loading.unmount();
  const empty = page({ profiles: [] });
  expect(screen.getByText("Подключений пока нет")).toBeTruthy();
  expect(["S3", "WebDAV", "SMB", "FTP"].every((name) => screen.getAllByRole("button", { name }).length > 0)).toBe(true);
  empty.unmount();
  const failed = page({ profiles: null, error: { code: "internal", message: "x" } });
  expect(screen.getByText("Не удалось прочитать профили")).toBeTruthy();
  expect(screen.getByText("Код: internal · повтор безопасен")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Повторить/ }));
  expect(failed.onReload).toHaveBeenCalledTimes(1);
});

test("a Vault that does not answer is shown as a banner and as unknown secrets", () => {
  const view = page({ vault: "unavailable" });
  expect(screen.getByText("Credential Vault недоступен", { selector: "strong" })).toBeTruthy();
  expect(screen.getAllByText("секрет: ?")).toHaveLength(4);
  fireEvent.click(screen.getByRole("button", { name: /Повторить/ }));
  expect(view.onVault).toHaveBeenCalledWith("unknown");
});

test("FTP without encryption cannot be saved without the consent; the footer says so", async () => {
  const { acts } = page({ profiles: [], startNew: "ftp" });
  type("Название", "legacy");
  type("Сервер", "ftp.example.test");
  type("Пользователь", "legacy");
  fireEvent.click(screen.getByRole("radio", { name: "Без шифрования" }));
  const save = screen.getByRole("button", { name: /Сохранить/ });
  expect((save as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("Отметьте согласие, чтобы сохранить")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: /Я понимаю риск и разрешаю передачу без шифрования/ }));
  expect((screen.getByRole("button", { name: /Сохранить/ }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /Сохранить/ }));
  await waitFor(() => expect(acts.create).toHaveBeenCalledTimes(1));
  expect(acts.create).toHaveBeenCalledWith({
    protocol: "ftp", name: "legacy", host: "ftp.example.test", port: 21, username: "legacy", root: "/", tls: "none", tlsPin: null,
    plaintextConsent: true, checkWindowConsent: false,
  });
});

test("SMB with preferred encryption needs the owner's consent to save", () => {
  page({ profiles: [], startNew: "smb" });
  fireEvent.click(screen.getByRole("radio", { name: "Желательное" }));
  expect((screen.getByRole("button", { name: /Сохранить/ }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: /Я понимаю риск и разрешаю данные без шифрования/ }));
  expect((screen.getByRole("button", { name: /Сохранить/ }) as HTMLButtonElement).disabled).toBe(false);
});

test("a new S3 profile is created without the secret, then the secret goes in its own call and is gone from the DOM", async () => {
  const { acts, onVault } = page({ profiles: [], startNew: "s3" });
  type("Название", "garage-stand");
  type("Сервер", "127.0.0.1");
  type("Порт", "3900");
  type("Бакет", "commander-test");
  type("Регион", "garage");
  type("Access key ID", "garage-user");
  const field = screen.getByLabelText("Secret access key") as HTMLInputElement;
  expect(field.type).toBe("password");
  expect(field.autocomplete).toBe("off");
  fireEvent.change(field, { target: { value: SECRET } });
  expect(screen.getByText(/14 символов\. Значение скрыто целиком/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Сохранить/ }));
  await waitFor(() => expect(acts.setSecret).toHaveBeenCalledTimes(1));
  expect(acts.create).toHaveBeenCalledWith({
    protocol: "s3", name: "garage-stand", host: "127.0.0.1", port: 3900, username: "garage-user", bucket: "commander-test",
    region: "garage", tls: "required", tlsPin: null, checkWindowConsent: false,
  });
  expect(JSON.stringify(acts.create.mock.calls)).not.toContain(SECRET);
  expect(acts.setSecret).toHaveBeenCalledWith("00000000-0000-4000-8000-0000000000aa", { secretAccessKey: SECRET }, 0);
  await waitFor(() => expect(onVault).toHaveBeenCalledWith("ok"));
  expect(document.body.innerHTML).not.toContain(SECRET);
  expect(Array.from(document.querySelectorAll("input")).some((input) => input.value === SECRET)).toBe(false);
});

test("a Vault failure keeps the field filled, says the secret was not saved, and marks the Vault unavailable", async () => {
  const acts = actions({ setSecret: vi.fn(async () => { throw Object.assign(new Error(JSON.stringify({ code: "auth_failed", message: "x", retryable: true })), { code: "conflict" }); }) });
  const { onVault } = page({ profiles: [], startNew: "ftp" }, acts);
  type("Название", "n"); type("Сервер", "ftp.example.test"); type("Пользователь", "u");
  fireEvent.change(screen.getByLabelText("Пароль"), { target: { value: SECRET } });
  fireEvent.click(screen.getByRole("button", { name: /Сохранить/ }));
  await screen.findByText("Секрет не сохранён");
  expect(screen.getByText(/Credential Vault не ответил\. Секрет нигде не записан\. Поле осталось заполненным — повторите\./)).toBeTruthy();
  expect(onVault).toHaveBeenCalledWith("unavailable");
  expect((screen.getByLabelText("Пароль") as HTMLInputElement).value).toBe(SECRET);
  // The error text carries no part of the value.
  expect(screen.getByRole("dialog").textContent).not.toContain(SECRET);
});

test("changing the bucket asks first: the table, the three consequences with counts; \"Не менять\" changes nothing", async () => {
  const { acts } = page({ startNew: false });
  fireEvent.click(within(screen.getByRole("grid", { name: "Подключения" })).getByText("assets-prod"));
  fireEvent.keyDown(screen.getByRole("grid", { name: "Подключения" }), { key: "Enter" });
  type("Бакет", "site-assets-staging");
  fireEvent.click(screen.getByRole("button", { name: /Сохранить/ }));
  await screen.findByText("Сменить адресат профиля assets-prod?");
  const table = screen.getByRole("table");
  expect(within(table).getByText("site-assets")).toBeTruthy();
  expect(within(table).getByText("site-assets-staging")).toBeTruthy();
  expect(within(table).getByText(/s3\.example\.test:443 · не менялся/)).toBeTruthy();
  expect(screen.getByText("Права агентов отзовутся: 2 гранта")).toBeTruthy();
  expect(screen.getByText("Подтверждённые планы не запустятся: 1 план")).toBeTruthy();
  expect(screen.getByText("Секрет сбросится")).toBeTruthy();
  expect(document.activeElement?.textContent).toContain("Не менять");
  fireEvent.click(screen.getByRole("button", { name: /Не менять/ }));
  expect(acts.update).not.toHaveBeenCalled();
});

test("confirming the new target saves it and offers the secret again with the reset notice", async () => {
  const acts = actions({ update: vi.fn(async (_id, draft) => ({ profile: { ...assets, ...draft, hasSecret: false } as ProfileView, retargeted: true })) });
  page({}, acts);
  fireEvent.click(within(screen.getByRole("grid", { name: "Подключения" })).getByText("assets-prod"));
  fireEvent.keyDown(screen.getByRole("grid", { name: "Подключения" }), { key: "Enter" });
  type("Бакет", "site-assets-staging");
  fireEvent.click(screen.getByRole("button", { name: /Сохранить/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Сменить адрес и сбросить секрет" }));
  await waitFor(() => expect(acts.update).toHaveBeenCalledTimes(1));
  expect(acts.update.mock.calls[0][0]).toBe(assets.id);
  expect(acts.update.mock.calls[0][1]).toMatchObject({ bucket: "site-assets-staging", host: "s3.example.test" });
  await screen.findByText("Секрет сброшен");
  expect(screen.getByText(/Прежний секрет не будет отправлен на новый адрес — введите его заново\./)).toBeTruthy();
});

test("keys: ⌘N opens the form, j and k move, Enter edits, ? shows the map; single letters are silent in a field", () => {
  page();
  const grid = screen.getByRole("grid", { name: "Подключения" });
  fireEvent.keyDown(grid, { key: "j" });
  expect(grid.querySelector("tr[data-selected] .pf-name")?.textContent).toContain("old-ftp");
  fireEvent.keyDown(grid, { key: "k" });
  expect(grid.querySelector("tr[data-selected] .pf-name")?.textContent).toContain("assets-prod");
  fireEvent.keyDown(grid, { key: "?" });
  expect(screen.getByText("Клавиши · Подключения")).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  fireEvent.keyDown(grid, { key: "n", metaKey: true });
  expect(screen.getByText("Новое подключение", { selector: "h2" })).toBeTruthy();
  const name = screen.getByLabelText("Название");
  fireEvent.keyDown(name, { key: "t" });
  expect(screen.queryByText(/Проверить подключение .*\?/)).toBeNull();
});

test("the check: T shows the exact probe object and the S3 warning, then runs it and shows the steps and the stored date", async () => {
  const result = {
    kind: "result" as const, tls: null, cleanup: "removed" as const, steps: [{ id: "create", ok: true }, { id: "replace", ok: true }, { id: "cleanup", ok: true }],
    probe: { at: "2026-11-28T09:05:00.000Z", target: "a".repeat(64), server: "MinIO", etag: null, atomicCreate: true, atomicReplace: true, versioning: false },
    profile: { ...assets, probe: { at: "2026-11-28T09:05:00.000Z", target: "a".repeat(64), server: "MinIO", etag: null, atomicCreate: true, atomicReplace: true, versioning: false }, write: { state: "atomic", write: true, window: false, atomicReplace: true } } as ProfileView,
  };
  const acts = actions();
  acts.test.mockImplementation(async (_id: string, _generation: number, confirm?: unknown) => confirm ? result : { kind: "confirm", probePath: ".commander-probe-0b8e2f5c-6a52-4c3a-9b57-8a0a7a1f7a11", token: "00000000-0000-4000-8000-0000000000ee" });
  page({}, acts);
  fireEvent.keyDown(screen.getByRole("grid", { name: "Подключения" }), { key: "t" });
  await screen.findByText("Проверить подключение assets-prod?");
  await screen.findByText("site-assets / .commander-probe-0b8e2f5c-6a52-4c3a-9b57-8a0a7a1f7a11");
  expect(acts.test).toHaveBeenCalledTimes(1);
  expect(acts.test).toHaveBeenLastCalledWith(assets.id, 0);
  expect(screen.getByText("Бакет с версионированием оставит следы")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Проверить и записать пробу/ }));
  await screen.findByText("Проверка завершена · assets-prod");
  expect(acts.test).toHaveBeenLastCalledWith(assets.id, 0, { probePath: ".commander-probe-0b8e2f5c-6a52-4c3a-9b57-8a0a7a1f7a11", token: "00000000-0000-4000-8000-0000000000ee" });
  expect(screen.getByText("Файл создан и прочитан")).toBeTruthy();
  expect(screen.getByText("Пробный файл удалён")).toBeTruthy();
  expect(screen.getByText("Совет: правило жизненного цикла бакета")).toBeTruthy();
  expect(screen.getByText(/AbortIncompleteMultipartUpload/)).toBeTruthy();
  expect(screen.getByText("28.11.2026 09:05 · записано в профиль")).toBeTruthy();
});

const CERT = { sha256: "3fa9c1075eb2884d196cf02a73e50b9d44a18e36c75f12b9d0683af4912c7e05", subject: "CN=minio.stand.test", notAfter: "20.11.2027", selfSigned: true, certPem: "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n" };

async function openPin(profile: ProfileView, candidate = CERT) {
  const acts = actions();
  acts.test.mockImplementation(async (_id: string, _generation: number, confirm?: unknown) => confirm
    ? { kind: "result", tls: candidate, cleanup: "none", steps: [{ id: "tls", ok: true }], probe: null, profile }
    : { kind: "confirm", probePath: ".commander-probe-0b8e2f5c-6a52-4c3a-9b57-8a0a7a1f7a11", token: "00000000-0000-4000-8000-0000000000ee" });
  const view = page({ profiles: [profile] }, acts);
  fireEvent.keyDown(screen.getByRole("grid", { name: "Подключения" }), { key: "t" });
  fireEvent.click(await screen.findByRole("button", { name: /Проверить и записать пробу/ }));
  fireEvent.click(await screen.findByRole("button", { name: /Показать сертификат сервера/ }));
  return { ...view, acts };
}

test("TLS pin, first time: the fingerprint is shown before any login; a wrong comparison blocks, a right one allows; pinning updates the profile", async () => {
  const { acts } = await openPin(assets);
  await screen.findByText("Закрепить сертификат сервера?");
  expect(screen.getByText("Учётные данные ещё не отправлялись")).toBeTruthy();
  expect(screen.getByText("CN=minio.stand.test")).toBeTruthy();
  expect(screen.getByLabelText("3F:A9:C1:07:5E:B2:88:4D:19:6C:F0:2A:73:E5:0B:9D:44:A1:8E:36:C7:5F:12:B9:D0:68:3A:F4:91:2C:7E:05")).toBeTruthy();
  const compare = screen.getByLabelText(/Сверить с отпечатком от администратора/);
  fireEvent.change(compare, { target: { value: "00:11" } });
  expect(screen.getByText("Не совпало с предъявленным отпечатком")).toBeTruthy();
  expect((screen.getByRole("button", { name: /^Закрепить/ }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(compare, { target: { value: "3F:A9:C1:07:5E:B2:88:4D:19:6C:F0:2A:73:E5:0B:9D:44:A1:8E:36:C7:5F:12:B9:D0:68:3A:F4:91:2C:7E:05" } });
  fireEvent.click(screen.getByRole("button", { name: /^Закрепить/ }));
  await waitFor(() => expect(acts.update).toHaveBeenCalledTimes(1));
  expect(acts.update.mock.calls[0][1]).toMatchObject({ protocol: "s3", tlsPin: { sha256: CERT.sha256, certPem: CERT.certPem } });
});

test("a certificate issued by a CA cannot be pinned", async () => {
  await openPin(assets, { ...CERT, selfSigned: false });
  await screen.findByText("Закрепить можно только самоподписанный сертификат");
  expect((screen.getByRole("button", { name: /^Закрепить/ }) as HTMLButtonElement).disabled).toBe(true);
});

test("TLS pin changed: both fingerprints, the differing bytes marked, replacing needs the administrator checkbox", async () => {
  const pinned: ProfileView = { ...assets, tlsPin: { sha256: "3fa9c1075eb2884d196cf02a73e50b9d44a1ff36c75f12b9d0683af4912c7e05", certPem: "x" } } as ProfileView;
  const { acts } = await openPin(pinned);
  await screen.findByText("Сертификат сервера изменился");
  expect(screen.getByText("Подключение отклонено — пароль не отправлялся")).toBeTruthy();
  expect(document.querySelectorAll(".pf-fp [data-diff]").length).toBeGreaterThan(0);
  const replace = screen.getByRole("button", { name: "Закрепить новый отпечаток" }) as HTMLButtonElement;
  expect(replace.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: /Я сверил новый отпечаток с администратором сервера/ }));
  expect(replace.disabled).toBe(false);
  fireEvent.click(replace);
  await waitFor(() => expect(acts.update).toHaveBeenCalledTimes(1));
});

test("replacing the secret: the field is masked, shows only the length, and a failure keeps the value for a retry", async () => {
  const setSecret = vi.fn(async () => { throw Object.assign(new Error(JSON.stringify({ code: "auth_failed", message: "x", retryable: true })), { code: "conflict" }); });
  const { onVault } = page({}, actions({ setSecret }));
  fireEvent.click(screen.getByRole("button", { name: "Заменить…" }));
  const field = screen.getByLabelText("Secret access key") as HTMLInputElement;
  expect(field.type).toBe("password");
  fireEvent.change(field, { target: { value: SECRET } });
  expect(screen.getByText(/14 символов\. Значение скрыто целиком/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Сохранить секрет/ }));
  await screen.findByText("Секрет не сохранён");
  expect(onVault).toHaveBeenCalledWith("unavailable");
  expect((screen.getByLabelText("Secret access key") as HTMLInputElement).value).toBe(SECRET);
  expect(screen.getByRole("button", { name: /^Повторить/ })).toBeTruthy();
});

test("removal asks first; \"Не удалять\" has the focus; Delete removes", async () => {
  const { acts, onReload } = page();
  fireEvent.keyDown(screen.getByRole("grid", { name: "Подключения" }), { key: "Backspace", metaKey: true });
  await screen.findByText("Удалить подключение assets-prod?");
  expect(document.activeElement?.textContent).toContain("Не удалять");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Удалить" }));
  await waitFor(() => expect(acts.remove).toHaveBeenCalledWith(assets.id));
  await waitFor(() => expect(onReload).toHaveBeenCalled());
});

const endpoints = [
  { id: "host:test", provider: "local", label: "MacBook Pro", machine: "MacBook Pro", hostId: "test", readOnly: false, caseSensitive: false },
  { id: "sftp:00000000-0000-4000-8000-0000000000b1", provider: "sftp", label: "test-sftp", machine: "h:22", hostId: null, readOnly: false, caseSensitive: true },
  { id: "s3:" + assets.id, provider: "s3", label: "assets-prod", machine: "s3.example.test:443", hostId: null, readOnly: true, caseSensitive: true },
  { id: "ftp:" + oldFtp.id, provider: "ftp", label: "old-ftp", machine: "ftp.example.test:21", hostId: null, readOnly: true, caseSensitive: true },
  { id: "webdav:" + media.id, provider: "webdav", label: "docs-webdav", machine: "dav.example.test:443", hostId: null, readOnly: true, caseSensitive: true },
] as never;

test("the endpoint picker groups devices and connections, tags the risky ones, and opens add and manage by ⌘N and Ctrl+F", () => {
  const onProfiles = vi.fn(), onSelect = vi.fn();
  render(<EndpointPicker label="Правая панель" endpoints={endpoints} current={(endpoints as { id: string }[])[1] as never} profiles={[assets, oldFtp, media]} onSelect={onSelect} onProfiles={onProfiles} />);
  fireEvent.click(screen.getByRole("button", { name: "Правая панель" }));
  const list = screen.getByRole("listbox");
  expect(within(list).getByText("Устройства")).toBeTruthy();
  expect(within(list).getByText("Подключения")).toBeTruthy();
  expect(within(list).getByText("здесь")).toBeTruthy();
  expect(within(list).getByText("без шифрования")).toBeTruthy();
  expect(within(list).getByText("нужен секрет")).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "n", metaKey: true });
  expect(onProfiles).toHaveBeenLastCalledWith("add");
  fireEvent.click(screen.getByRole("button", { name: "Правая панель" }));
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "f", ctrlKey: true });
  expect(onProfiles).toHaveBeenLastCalledWith("manage");
  fireEvent.click(screen.getByRole("button", { name: "Правая панель" }));
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "docs" } });
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(onSelect).toHaveBeenCalledWith("webdav:" + media.id);
});

test("without onProfiles the picker offers no add or manage entry", () => {
  render(<EndpointPicker label="Левая панель" endpoints={endpoints} profiles={[]} onSelect={() => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Левая панель" }));
  expect(screen.queryByText("Добавить подключение…")).toBeNull();
});

test("leftover probe objects are listed; closing a mark asks first and sends the owner's word", async () => {
  const left: ProfileView = { ...assets, probeMarks: [".commander-probe-0b8e2f5c-6a52-4c3a-9b57-8a0a7a1f7a11"] };
  const { acts } = page({ profiles: [left] });
  expect(screen.getByText(".commander-probe-0b8e2f5c-6a52-4c3a-9b57-8a0a7a1f7a11")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Убрано вручную…" }));
  await screen.findByText("Пробный объект убран вручную?");
  expect(document.activeElement?.textContent).toContain("Не отмечать");
  expect(acts.resolveProbe).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Убрано вручную" }));
  await waitFor(() => expect(acts.resolveProbe).toHaveBeenCalledWith(assets.id, ".commander-probe-0b8e2f5c-6a52-4c3a-9b57-8a0a7a1f7a11"));
});

test("the capability matrix of an S3 profile: what the planner will allow, with footnotes; a profile without a provider has none yet", () => {
  const write = { state: "atomic", write: true, window: false, atomicReplace: true } as const;
  const probed: ProfileView = { ...assets, write, matrix: s3Matrix({ write, probe: { at: "2026-11-28T10:00:00.000Z", fresh: true, keepsTime: true } }) };
  page({ profiles: [probed, media] });
  const rows = within(screen.getByRole("grid", { name: "Подключения" })).getAllByRole("row").slice(1);
  fireEvent.click(rows[0]);
  fireEvent.click(screen.getByRole("button", { name: /Матрица возможностей/ }));
  const matrix = within(screen.getByRole("dialog", { name: /Матрица возможностей · assets-prod/ })).getByRole("table", { name: "Матрица возможностей" });
  const cells = Object.fromEntries(within(matrix).getAllByRole("row").slice(1).map((row) => [row.querySelector("td")?.textContent?.replace(/\s+/g, " ").trim(), row.querySelectorAll("td")[1]?.textContent]));
  expect(cells["Запись write"]).toBe("есть1");
  expect(cells["Создать каталог mkdir"]).toBe("есть2");
  expect(cells["Переименование rename"]).toBe("нет3");
  expect(cells["Удаление remove"]).toBe("условно4");
  expect(cells["Атомарная замена atomicReplace"]).toBe("есть5");
  expect(cells["Копия на сервере serverSideCopy"]).toBe("нет");
  expect(cells["Время после копии"]).toBe("сохраняется в x-amz-meta-mtime · проверено 28.11.2026 10:00");
  expect(screen.getByText(/capability_rename/)).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  fireEvent.click(rows[1]);
  expect(screen.queryByRole("button", { name: /Матрица возможностей/ })).toBeNull();
  expect(screen.getByText("Провайдер этого протокола ещё не подключён: матрица появится вместе с ним.")).toBeTruthy();
});

test("the matrix screen shows what the server sent for ANY protocol: a second protocol's own rows, and a copy time that was not proven", () => {
  const ftpMatrix = { rows: [{ capability: "list" as const, cell: { state: "yes" as const, note: null } }, { capability: "write" as const, cell: { state: "conditional" as const, note: "check_window" } }],
    time: [{ id: "copy_time" as const, value: "not_checked" }] };
  page({ profiles: [{ ...oldFtp, matrix: ftpMatrix }, { ...assets, matrix: s3Matrix({ write: { state: "unverified", write: false, window: false, atomicReplace: false }, probe: null }) }] });
  const rows = within(screen.getByRole("grid", { name: "Подключения" })).getAllByRole("row").slice(1);
  fireEvent.click(rows[0]);
  fireEvent.click(screen.getByRole("button", { name: /Матрица возможностей/ }));
  const matrix = within(screen.getByRole("dialog", { name: /Матрица возможностей · old-ftp/ })).getByRole("table", { name: "Матрица возможностей" });
  expect(within(matrix).getAllByRole("row").map((row) => row.textContent?.replace(/\s+/g, " ").trim())).toEqual([
    "Возможностьold-ftp", "Список listесть", "Запись writeусловно1", "Сверка и время", "Время после копиине проверено: сверка по времени будет «неизвестно», пока нет проверки подключения",
  ]);
});

test("creates an extension profile with public fields and saves its credential separately", async () => {
  const { acts } = page({ startNew: "fixture-ro", extensionProtocols: [{
    kind: "fixture-ro", title: "Fixture", profileSchema: {
      repository: { type: "string", title: "Репозиторий" },
      depth: { type: "number", title: "Глубина" },
      hidden: { type: "boolean", title: "Скрытые" },
      token: { type: "secret", title: "Токен" },
    },
  }] });
  expect(screen.getByLabelText("Репозиторий").getAttribute("type")).toBe("text");
  expect(screen.getByLabelText("Глубина").getAttribute("type")).toBe("number");
  expect(screen.getByLabelText("Скрытые").getAttribute("type")).toBe("checkbox");
  expect(screen.getByLabelText("Токен").getAttribute("type")).toBe("password");
  type("Название", "Мой каталог");
  type("Сервер", "fixture.test");
  type("Пользователь", "reader");
  type("Репозиторий", "test-fixture");
  type("Глубина", "3");
  type("Токен", "fixture-only");
  fireEvent.click(screen.getByRole("button", { name: /Сохранить/ }));
  await waitFor(() => expect(acts.create).toHaveBeenCalledWith({
    protocol: "fixture-ro", name: "Мой каталог", host: "fixture.test", port: 443, username: "reader",
    tls: "required", tlsPin: null, plaintextConsent: false, config: { repository: "test-fixture", depth: 3, hidden: false },
  }));
  await waitFor(() => expect(acts.setSecret).toHaveBeenCalledWith(
    "00000000-0000-4000-8000-0000000000aa", { fields: { token: "fixture-only" } }, 0,
  ));
});

test("keeps the profile visible when its extension is disabled", () => {
  page({ profiles: [{
    ...base, id: "00000000-0000-4000-8000-00000000000a", name: "Пример", protocol: "fixture-ro",
    host: "fixture.test", port: 443, username: "reader", tls: "required", tlsPin: null,
    plaintextConsent: false, config: {}, extensionState: "disabled",
  }] });
  const row = screen.getByRole("row", { name: /Пример/ });
  expect(within(row).getByText("Расширение отключено")).toBeTruthy();
});

test.each(["git-ro", "all"])("filters profiles of extension kind %s, including disabled extensions", (protocol) => {
  page({ profiles: [assets, {
    ...base, id: "00000000-0000-4000-8000-00000000000a", name: "Архив", protocol,
    address: "none", config: { repository: "/fixtures/repo" }, extensionState: "disabled",
  }] });
  const filter = within(screen.getByRole("group", { name: "Протокол" }));
  fireEvent.click(filter.getByRole("button", { name: protocol }));
  expect(screen.getByRole("row", { name: /Архив/ })).toBeTruthy();
  expect(screen.queryByRole("row", { name: /assets-prod/ })).toBeNull();
  fireEvent.click(filter.getByRole("button", { name: "Все" }));
  expect(screen.getByRole("row", { name: /assets-prod/ })).toBeTruthy();
});

test("saves an addressless extension profile with no network inputs", async () => {
  const { acts } = page({
    profiles: [], startNew: "git-ro",
    extensionProtocols: [{ kind: "git-ro", title: "Локальный Git", address: "none", profileSchema: { repository: { type: "string", title: "Репозиторий" } } }],
  });
  expect(screen.queryByLabelText("Сервер")).toBeNull();
  expect(screen.queryByLabelText("Порт")).toBeNull();
  expect(screen.queryByLabelText("Пользователь")).toBeNull();
  expect(screen.queryByLabelText("TLS")).toBeNull();
  type("Название", "Архив");
  type("Репозиторий", "/fixtures/repo");
  fireEvent.click(screen.getByRole("button", { name: /Сохранить/ }));
  await waitFor(() => expect(acts.create).toHaveBeenCalledWith({
    protocol: "git-ro", name: "Архив", address: "none", config: { repository: "/fixtures/repo" },
  }));
});
