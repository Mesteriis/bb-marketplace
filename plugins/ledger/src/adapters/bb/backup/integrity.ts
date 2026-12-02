export function requireIntegrity(value: unknown): asserts value {
  if (!value) throw new Error("Нарушена целостность данных или ссылок снимка Ledger.");
}

export function parseJson(value: unknown): unknown {
  requireIntegrity(typeof value === "string");
  try {
    return JSON.parse(value);
  } catch {
    requireIntegrity(false);
  }
}
