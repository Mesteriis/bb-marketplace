import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep, win32 } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { z } from "zod";
import { decodeDocument } from "../../src/adapters/bb/documents/format.ts";
import { decodeOriginal } from "../../src/adapters/bb/expenses/original-format.ts";
import { documentInput, documentRpcSchemas } from "../../src/core/documents/model.ts";
import { expense, expenseRouteSchemas, generalExpenseProject, maxOriginalBytes, original } from "../../src/core/expenses/contracts.ts";
import { id, rate, recordInput, registryRecord, settlement, updateInput, validateRatePeriod } from "../../src/core/registry/model.ts";
import { isTimeZone } from "../../src/core/time/time-zone.ts";

const [business, client, project, contract] = updateInput.options;
const version = recordInput.options[4];
const filePath = z.string().min(1);
const inputSchema = z.strictObject({
  business: business.omit({ kind: true }).partial().refine(value => value.id || value.name),
  client: client.omit({ kind: true, businessId: true }).partial().refine(value => value.id || value.name),
  projects: z.strictObject(project.shape).omit({ kind: true, clientId: true }).partial().required({ id: true }).array(),
  contract: contract.omit({ kind: true, clientId: true }).partial().refine(value => value.id || value.reference),
  contractVersion: version.omit({ kind: true, contractId: true }),
  rates: rate.omit({ kind: true, contractId: true, unit: true }).array(),
  settlement: settlement.omit({ clientId: true, contractId: true, contour: true }),
  expenses: z.strictObject(expense.shape).omit({ projectId: true }).extend({
    id, original: z.strictObject({ path: filePath, kind: original.shape.kind }),
  }).array(),
  documents: documentInput.omit({ contentBase64: true, name: true }).extend({ path: filePath }).array(),
});

const workspace = z.object({
  businesses: business.array(), clients: client.array(), contracts: contract.array(), projects: project.array(),
});
const registryPage = z.object({ items: registryRecord.array(), next: z.int().positive().nullable() });
const envelope = z.object({ ok: z.literal(true), result: z.unknown() });
type Rpc = <T>(method: string, value: object, output: z.ZodType<T>) => Promise<T>;
type Plan = { description: string; write?: () => Promise<unknown> };

class LoadError extends Error {}

function checked<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new LoadError(`Некорректные данные (${label}).`);
  return result.data;
}

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

async function readOriginal(root: string, path: string, archive: boolean) {
  if (isAbsolute(path) || win32.isAbsolute(path) || path.includes("\\") || path.split("/").includes("..")) {
    throw new LoadError("Укажите относительный путь к файлу внутри --documents.");
  }
  const absolute = await realpath(resolve(root, path)).catch(() => {
    throw new LoadError("Не удалось разрешить путь к файлу внутри --documents.");
  });
  const local = relative(root, absolute);
  if (!local || local === ".." || local.startsWith(".." + sep) || isAbsolute(local)) {
    throw new LoadError("Путь к файлу выходит за пределы --documents.");
  }
  const details = await stat(absolute);
  if (!details.isFile() || details.size === 0 || details.size > maxOriginalBytes) {
    throw new LoadError("Требуется непустой обычный файл размером до 5 МиБ.");
  }
  const bytes = await readFile(absolute);
  const content = bytes.toString("base64");
  if (!(archive ? decodeDocument(content) : decodeOriginal(content))) {
    throw new LoadError("Формат файла не поддерживается Ledger.");
  }
  return { name: basename(path), content, sha256: hash(bytes) };
}

function requireUnique(items: readonly { id: string }[], label: string) {
  if (new Set(items.map(item => item.id)).size !== items.length) {
    throw new LoadError(`Повторяются идентификаторы (${label}).`);
  }
}

async function prepare(input: z.infer<typeof inputSchema>, directory: string) {
  requireUnique(input.projects, "projects");
  requireUnique(input.rates, "rates");
  requireUnique(input.expenses, "expenses");
  requireUnique(input.documents, "documents");
  const projectIds = new Set(input.projects.map(item => item.id));
  for (const item of input.rates) {
    if (!projectIds.has(item.projectId)) throw new LoadError("Проект ставки отсутствует в projects.");
    try {
      validateRatePeriod({ ...item, kind: "rate", contractId: "validation", unit: "hour" });
    } catch {
      throw new LoadError("Окончание периода ставки должно быть позже даты начала.");
    }
  }
  if (input.business.timeZone && !isTimeZone(input.business.timeZone)) {
    throw new LoadError("Некорректный часовой пояс предпринимателя.");
  }
  const root = await realpath(directory);
  if (!(await stat(root)).isDirectory()) throw new LoadError("--documents должен указывать на каталог.");
  const expenses = [];
  for (const { original: file, ...fields } of input.expenses) {
    const value = checked(expense, { ...fields, projectId: generalExpenseProject }, "expenses");
    const { name, content, sha256 } = await readOriginal(root, file.path, false);
    const upload = checked(expenseRouteSchemas.expense_original_upload.input, {
      projectId: value.projectId, expenseId: value.id, kind: file.kind, name, content, source: { kind: "manual" },
    }, "expenses.original");
    expenses.push({ value, upload, sha256 });
  }
  const documents = [];
  for (const { path, ...fields } of input.documents) {
    const { name, content, sha256 } = await readOriginal(root, path, true);
    const value = checked(documentInput, { ...fields, name, contentBase64: content }, "documents");
    documents.push({ value, sha256 });
  }
  return { ...input, expenses, documents };
}

function match<T extends { id: string }>(items: T[], id: string | undefined, byLabel: (item: T) => boolean, kind: string) {
  const matches = items.filter(item => id === undefined ? byLabel(item) : item.id === id);
  if (matches.length > 1) throw new LoadError(`Несколько совпадений (${kind}).`);
  return matches[0];
}

function changedFields(before: Record<string, unknown>, after: Record<string, unknown>) {
  return Object.entries(after).filter(([field, value]) => !isDeepStrictEqual(before[field], value)).map(([field, value]) =>
    (field === "iban" || field === "taxId") && typeof value === "string" ? `${field}=…${value.length > 4 ? value.slice(-4) : ""}` : field);
}

async function* pages<T, Cursor extends string | number>(
  read: (after?: Cursor) => Promise<{ items: T[]; next: Cursor | null }>,
) {
  let after: Cursor | undefined;
  const seen = new Set<Cursor>();
  while (true) {
    const { items, next } = await read(after);
    yield* items;
    if (next === null) return;
    if (seen.has(next)) throw new LoadError("Сервер повторил курсор списка.");
    seen.add(next);
    after = next;
  }
}

function byIdPage<T extends { id: string }>(items: T[]) {
  return { items, next: items.length === 100 ? items[99].id : null };
}

async function buildPlan(rpc: Rpc, input: Awaited<ReturnType<typeof prepare>>): Promise<Plan[]> {
  const plan: Plan[] = [];
  const add = (label: string, method: string, value: object, output: z.ZodType, action = "Создать") => {
    plan.push({ description: `${action} ${label}`, write: () => rpc(method, value, output) });
  };
  const existing = (label: string) => plan.push({ description: `Уже есть ${label}` });

  function record<T extends { kind: string; id: string }>(schema: z.ZodType<T>, value: object, before?: T) {
    const after = checked(schema, { ...before, ...value }, "реестр");
    const label = `${after.kind} ${after.id}`;
    if (!before) add(label, "registry.add", after, registryRecord);
    else {
      const fields = changedFields(before, after);
      if (!fields.length) existing(label);
      else {
        const update = updateInput.safeParse(after);
        if (!update.success) throw new LoadError(`Существующая запись отличается и неизменяема (${label}).`);
        add(`${label}: ${fields.join(", ")}`, "registry.update", update.data, registryRecord, "Изменить");
      }
    }
    return after;
  }

  const registry = await rpc("workspace.registry", {}, workspace);
  const businessBefore = match(registry.businesses, input.business.id, item => item.name === input.business.name, "business");
  if (!businessBefore) throw new LoadError("Предприниматель не найден.");
  const owner = record(business, { ...input.business, kind: "business" }, businessBefore);
  const clientBefore = match(registry.clients, input.client.id, item => item.name === input.client.name, "client");
  if (clientBefore && clientBefore.businessId !== owner.id) throw new LoadError("Клиент относится к другому предпринимателю.");
  const customer = record(client, { ...input.client, kind: "client", businessId: owner.id,
    id: clientBefore?.id ?? input.client.id ?? `client-${hash(JSON.stringify([owner.id, input.client.name]))}` }, clientBefore);

  for (const item of input.projects) {
    const before = registry.projects.find(entry => entry.id === item.id);
    if (before && before.clientId !== customer.id) throw new LoadError("Проект относится к другому клиенту.");
    record(project, { ...item, kind: "project", clientId: customer.id }, before);
  }
  const contractBefore = match(registry.contracts, input.contract.id, item => item.reference === input.contract.reference, "contract");
  if (contractBefore && contractBefore.clientId !== customer.id) throw new LoadError("Договор относится к другому клиенту.");
  const agreement = record(contract, { ...input.contract, kind: "contract", clientId: customer.id,
    id: contractBefore?.id ?? input.contract.id ?? `contract-${hash(JSON.stringify([customer.id, input.contract.reference]))}` }, contractBefore);
  const selection = { clientId: customer.id, contractId: agreement.id };
  const current = await rpc("registry.settlementForContract", selection, settlement.nullable());
  if (current?.contour === "employment") throw new LoadError("Договор относится к трудовому контуру.");
  const requested = settlement.parse({ ...selection, contour: "autonomo", ...input.settlement });
  if (isDeepStrictEqual(current, requested)) existing("settlement");
  else {
    const fields = current ? changedFields(current, requested) : [];
    add(fields.length ? `settlement: ${fields.join(", ")}` : "settlement",
      "registry.setSettlement", requested, settlement, current ? "Изменить" : "Создать");
  }

  let previousVersion: z.infer<typeof version> | undefined;
  const versionValue = { ...input.contractVersion, kind: "contractVersion", contractId: agreement.id };
  const rates = new Map(input.rates.map(item => [item.id, item]));
  for (const kind of ["contractVersion", "rate"] as const) {
    for await (const item of pages(after => rpc("registry.list", { kind, after, limit: 100 }, registryPage))) {
      if (item.kind === "contractVersion" && item.id === input.contractVersion.id) {
        previousVersion = item;
      } else if (item.kind === "rate") {
        const incoming = rates.get(item.id);
        if (incoming) {
          record(rate, { ...incoming, kind: "rate", contractId: agreement.id, unit: "hour" }, item);
          rates.delete(item.id);
        }
      }
    }
    if (kind === "contractVersion") record(version, versionValue, previousVersion);
  }
  for (const item of rates.values()) record(rate, { ...item, kind: "rate", contractId: agreement.id, unit: "hour" });

  const expenseIds = new Set(input.expenses.map(item => item.value.id));
  const savedExpenses = new Map<string, z.infer<typeof expense>>();
  if (expenseIds.size) {
    for await (const item of pages(async after => byIdPage(await rpc("expense_list",
      { projectId: generalExpenseProject, after }, expense.array())))) {
      if (expenseIds.has(item.id)) savedExpenses.set(item.id, item);
    }
  }
  for (const { value, upload, sha256 } of input.expenses) {
    const label = `expense ${value.id}`;
    const before = savedExpenses.get(value.id);
    if (!before) add(label, "expense_save", value, expense);
    else {
      let hasOriginal = false;
      let sameFile = false;
      for await (const file of pages(async after => byIdPage(await rpc("expense_original_list",
        { projectId: value.projectId, expenseId: value.id, after }, original.array())))) {
        hasOriginal = true;
        if (file.sha256 === sha256) {
          sameFile = true;
          break;
        }
      }
      if (sameFile) {
        existing(label);
        continue;
      }
      if (hasOriginal) throw new LoadError(`SHA-256 оригинала отличается (${label}).`);
      if (!isDeepStrictEqual(before, value)) throw new LoadError(`Существующий расход без оригинала отличается (${label}).`);
      existing(label);
    }
    add(`оригинал ${label}`, "expense_original_upload", upload, original, "Загрузить");
  }

  const documentRoutes = documentRpcSchemas;
  const savedDocuments = new Map<string, string>();
  if (input.documents.length) {
    for await (const item of pages(after => rpc("documents.list", { includeClosed: true, after },
      documentRoutes["documents.list"].output))) {
      savedDocuments.set(item.id, item.sha256);
    }
  }
  for (const { value, sha256 } of input.documents) {
    const label = `document ${value.id}`;
    const previous = savedDocuments.get(value.id);
    if (previous === undefined) add(label, "documents.add", value, documentRoutes["documents.add"].output);
    else if (previous === sha256) existing(label);
    else throw new LoadError(`SHA-256 документа отличается (${label}).`);
  }
  return plan;
}

async function main() {
  const { values } = parseArgs({ options: {
    server: { type: "string", multiple: true }, input: { type: "string", multiple: true },
    documents: { type: "string", multiple: true }, apply: { type: "boolean", multiple: true },
  } });
  if (values.server?.length !== 1 || values.input?.length !== 1 || values.documents?.length !== 1
    || (values.apply?.length ?? 0) > 1) {
    throw new LoadError("Использование: --server <адрес> --input <JSON> --documents <каталог> [--apply].");
  }
  const address = values.server[0];
  const port = /^http:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(address)?.[1];
  if (!port || Number(port) < 1 || Number(port) > 65535) {
    throw new LoadError("Сервер должен иметь адрес http://127.0.0.1:<порт> без пути.");
  }
  const origin = new URL(address).origin;
  // URL normalizes port 80 away from the Origin header, as does BB.
  const input = await prepare(checked(inputSchema, JSON.parse(await readFile(values.input[0], "utf8")), "входной JSON"),
    values.documents[0]);
  const post = (path: string, value: object, token?: string) =>
    fetch(`${origin}/api/v1/plugins/makosh-ledger/${path}`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
      headers: { "content-type": "application/json", origin, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(value),
    });
  const enter = await post("http/owner/enter", {});
  if (!enter.ok) throw new LoadError(`Не удалось открыть сессию владельца (HTTP ${enter.status}).`);
  const { token } = checked(z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }), await enter.json(), "owner/enter");
  const rpc: Rpc = async (method, value, output) => {
    try {
      const response = await post(`rpc/${method}`, { ...value, token });
      if (!response.ok) throw new LoadError(`Ошибка ${method} (HTTP ${response.status}).`);
      return output.parse(envelope.parse(await response.json()).result);
    } catch (error) {
      if (error instanceof LoadError) throw error;
      throw new LoadError(`Ошибка ${method}: ответ не подтверждён.`);
    }
  };

  try {
    const plan = await buildPlan(rpc, input);
    for (const item of plan) console.log(item.description);
    if (values.apply) {
      for (const item of plan) {
        if (!item.write) continue;
        await item.write();
        console.log(`Записано — ${item.description}`);
      }
    }
  } finally {
    try {
      if ((await post("http/owner/revoke", {}, token)).status !== 204) throw new Error();
    } catch {
      console.error("Сервер не подтвердил завершение сессии владельца (owner/revoke).");
      process.exitCode = 1;
    }
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof LoadError ? error.message : "Загрузка прервана. Проверьте аргументы, JSON, файлы и доступность Ledger.");
  process.exitCode = 1;
}
