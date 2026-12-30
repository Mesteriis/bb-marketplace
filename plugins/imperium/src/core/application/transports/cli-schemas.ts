// P3B-05: вызовы CLI — только операции набора A0 (N-07). command_id создаётся на каждый запуск команды (ADR-0006 §1).
import { exposedSchemas, parseCall, type ParsedCall, type TransportIds } from "./rpc-schemas.ts";

export const CLI_PAYLOADS = exposedSchemas("cli");

export const parseCliCall = (name: string, input: unknown, ids: TransportIds): ParsedCall => parseCall("cli", CLI_PAYLOADS, name, input, ids);
