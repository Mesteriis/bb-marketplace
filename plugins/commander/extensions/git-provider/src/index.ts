import { defineExtension } from "../../sdk/src/index.ts";
import { gitProvider } from "./provider.ts";

defineExtension({ providers: { "git-ro": gitProvider } });
