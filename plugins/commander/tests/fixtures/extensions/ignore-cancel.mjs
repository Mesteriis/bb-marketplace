import { peer } from "./peer.mjs";

peer({
  onRequest() { process.stderr.write("waiting\n"); },
  onCancel() { process.stderr.write("ignoring\n"); },
});
