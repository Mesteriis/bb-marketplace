// P3B-05: вызовы инструментов агента. Тред и провайдера в разрешатель передаёт хост; в теле вызова их нет.
import { exposedSchemas, parseCall, type ParsedCall, type TransportIds } from "./rpc-schemas.ts";

export const TOOL_PAYLOADS = exposedSchemas("tool");

export const parseToolCall = (name: string, input: unknown, ids: TransportIds): ParsedCall => parseCall("tool", TOOL_PAYLOADS, name, input, ids);
