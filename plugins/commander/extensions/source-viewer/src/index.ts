import { defineExtension } from "../../sdk/src/index.ts";
import { sourceViewer } from "./viewer.ts";

defineExtension({ viewers: { source: sourceViewer } });
