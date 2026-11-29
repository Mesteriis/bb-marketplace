import { peer } from "./peer.mjs";

peer({ onRequest() { process.exit(17); } });
