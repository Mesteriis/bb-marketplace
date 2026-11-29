// S31 (task 13): 1 GiB both ways on Samba (signing mandatory, encryption required). Runs only with COMMANDER_STAND=smb
// COMMANDER_STAND_HEAVY=1 (tests/stands/README.md).
import { afterAll, beforeAll, it } from "vitest";
import { describeHeavy, roundTripGiB, treeLeftovers } from "../heavy.ts";
import { endpointFor, standProvider } from "./harness.ts";
import { upSmbStand, type SmbStand } from "./stand.ts";

let stand: SmbStand;

describeHeavy("SMB, 1 GiB both ways", () => {
  beforeAll(async () => { stand = await upSmbStand(); }, 600_000);
  afterAll(async () => { await stand?.down(); }, 120_000);
  it("Samba: SHA-256 equals the literal, nothing but the file on the share", async () => {
    const { provider, profile, root } = await standProvider(stand, stand.ports.enc);
    try {
      const rootName = (root.segments[0] as { t: string }).t;
      await roundTripGiB({
        label: "SMB Samba (signing + encryption)", remote: provider, remoteEndpoint: endpointFor(profile), remoteDir: root,
        leftovers: () => treeLeftovers(provider, { segments: [] }, [`${rootName}/gib.bin`]),
      });
    } finally { await provider.close(); }
  }, 1_800_000);
});
