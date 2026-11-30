import { closeSync } from "node:fs";
import { peer } from "./peer.mjs";

let scheduled = false;
peer({
  onRequest() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      closeSync(3);
      setInterval(() => {}, 60_000);
    }, 30);
  },
});
