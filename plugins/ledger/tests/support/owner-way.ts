// K3d-6b, decision 1: a declaration that closes a period (130, 303, 349, 100) is loaded the owner's way — its preview, then
// the load with the preview's token. A stand's RPC wrapped by `ownerWay` does both for `taxArchive.add` of such a
// declaration; the raw call stays for a test of the refusal without a preview.
const closingModels = new Set(["130", "303", "349", "100"]);

type Call = (method: string, input?: unknown, ...rest: any[]) => Promise<unknown>;
export function ownerWay<T extends Call>(raw: T): T {
  return (async (method: string, input?: unknown, ...rest: unknown[]) => {
    const own = input as { kind?: string; model?: string; token?: string } | undefined;
    if (method !== "taxArchive.add" || own?.kind !== "declaration" || !closingModels.has(own.model ?? "")) return raw(method, input, ...rest);
    const { token, ...declaration } = own;
    const session = token === undefined ? {} : { token };
    const shown = await raw("taxArchive.previewDeclaration", { ...session, ...declaration }, ...rest) as { token: string };
    return raw("taxArchive.addDeclaration", { ...session, declaration, confirmation: shown.token }, ...rest);
  }) as T;
}
