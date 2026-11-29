import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { peer } from "./peer.mjs";

peer({
  onRequest() {
    const path = fileURLToPath(new URL("group-grandchild.mjs", import.meta.url));
    const child = spawn(process.execPath, [path], { stdio: "ignore" });
    child.once("spawn", () => process.stderr.write("grandchild " + child.pid + "\n"));
  },
});
