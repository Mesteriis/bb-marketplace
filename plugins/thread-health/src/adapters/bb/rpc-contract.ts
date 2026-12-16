// The BB wrapping of the plugin's RPC schemas: tags make `health.get` refresh
// when the server invalidates a thread. Shared by the server and the app bundle.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { healthGetOutput, okOutput, threadInput, transferStateSchema } from "../../core/contract.ts";

/** Reads of one thread carry its tag; thread events and transfer saves refresh it. */
export const healthTag = (threadId: string): string => `health:${threadId}`;

export const rpcContract = defineRpcContract({
  "health.get": { input: threadInput, output: healthGetOutput, tags: (input) => [healthTag(input.threadId)] },
  "health.dismiss": { input: threadInput, output: okOutput },
  "transfer.start": { input: threadInput, output: transferStateSchema },
  "transfer.archive": { input: threadInput, output: transferStateSchema },
});
