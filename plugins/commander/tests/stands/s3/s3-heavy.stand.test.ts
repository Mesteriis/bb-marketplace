// S31 (task 13): 1 GiB both ways on MinIO and on Garage; the S3 leftover check is ListMultipartUploads (empty) plus every key
// below the run's prefix. Runs only with COMMANDER_STAND=s3 COMMANDER_STAND_HEAVY=1 (tests/stands/README.md).
import { ListMultipartUploadsCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { afterAll, beforeAll, it } from "vitest";
import { parsePosix } from "../../../src/core/path.ts";
import { createS3Provider } from "../../../src/adapters/bb/s3-provider.ts";
import { ATOMIC, S3_ENDPOINT } from "../../../src/adapters/bb/testing/s3-kit.ts";
import { describeHeavy, roundTripGiB } from "../heavy.ts";
import { upStand, type Stand } from "./stand.ts";

let stand: Stand;

describeHeavy("S3, 1 GiB both ways", () => {
  beforeAll(async () => { stand = await upStand(); }, 240_000);
  afterAll(async () => { await stand?.down(); }, 120_000);
  for (const name of ["minio", "garage"] as const) {
    it(`${name}: SHA-256 equals the literal, no unfinished upload, no stray key`, async () => {
      const server = stand[name];
      const prefix = `heavy-${name}-${Date.now()}`;
      const provider = createS3Provider({
        endpoint: S3_ENDPOINT,
        config: { host: "127.0.0.1", port: server.port, bucket: server.bucket, region: server.region, accessKeyId: server.accessKeyId, tlsPin: { sha256: server.pin, certPem: server.certPem } },
        secret: async () => ({ secretAccessKey: server.secretAccessKey }), access: () => ATOMIC,
      });
      try {
        const dir = parsePosix(`/${prefix}`);
        await provider.mkdir(dir, new AbortController().signal);
        await roundTripGiB({
          label: `S3 ${name}`, remote: provider, remoteEndpoint: S3_ENDPOINT, remoteDir: dir,
          leftovers: async () => {
            const uploads = await server.admin.send(new ListMultipartUploadsCommand({ Bucket: server.bucket }));
            const keys = await server.admin.send(new ListObjectsV2Command({ Bucket: server.bucket, Prefix: prefix }));
            return [
              ...(uploads.Uploads ?? []).map((upload) => `upload:${upload.Key}`),
              ...(keys.Contents ?? []).map((object) => object.Key!).filter((key) => key !== `${prefix}/gib.bin` && key !== `${prefix}/`).map((key) => `key:${key}`),
            ];
          },
        });
      } finally { provider.close(); }
    }, 1_800_000);
  }
});
