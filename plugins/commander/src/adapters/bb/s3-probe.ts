import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectCommand,
  GetBucketVersioningCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, UploadPartCommand,
} from "@aws-sdk/client-s3";
import { CommanderError } from "../../core/errors.ts";
import type { ConnectionProfile, NetworkProtocol } from "../../core/connection-profile.ts";
import type { TlsCandidate } from "../../core/wire/rpc.ts";
import type { ProbeOutcome, ProfileChecker } from "./profile-ops.ts";
import { fetchCertificate } from "./pinned-tls.ts";
import { createS3Transport, translateS3Error, type TransportHooks } from "./s3-client.ts";

/**
 * The owner's probe of an S3 profile (`profile_test`, ADR 0003 §3.1): the one place that writes a trial object, and only
 * when the owner asked. Every publishing operation is probed on its own — PutObject and CompleteMultipartUpload, each
 * with "create if absent" on an existing key, and with a stale and a fresh `If-Match` — and after every refusal the
 * object is read back, because a server may answer 412 and write anyway. The stored result says only what held on all
 * of them. The trial object is the exact key the owner confirmed, carries the probe's own label, and is removed only
 * if it still carries it.
 */
const LABEL = "commander-probe";
const V = (n: number) => `probe-${n}`;

export function createS3Checker(deps: { hooks?: TransportHooks } = {}): ProfileChecker {
  return {
    supports: (protocol: NetworkProtocol) => protocol === "s3",
    async probe({ profile, secret, probeKey, signal }): Promise<ProbeOutcome> {
      if ("config" in profile || profile.protocol !== "s3") throw new CommanderError("unsupported", "The server cannot do this operation");
      if (probeKey === null) throw new CommanderError("internal", "An S3 check needs its trial object name");
      if (secret === null || !("secretAccessKey" in secret)) {
        throw new CommanderError("auth_failed", "The saved secret is missing", false, "credential_missing");
      }
      const s3 = profile as Extract<ConnectionProfile, { protocol: "s3" }>;
      let candidate: TlsCandidate | null = null;
      try {
        candidate = await fetchCertificate(s3.host, s3.port, signal);
      } catch (error) {
        if (error instanceof CommanderError && error.code === "cancelled") throw error;
        candidate = null;
      }
      const transport = createS3Transport({
        host: s3.host, port: s3.port, bucket: s3.bucket, region: s3.region, accessKeyId: s3.username, tlsPin: s3.tlsPin,
      }, secret, deps.hooks);
      const { client } = transport;
      const bucket = s3.bucket;
      const steps: ProbeOutcome["steps"] = [];
      const uploads: string[] = [];
      let created = false;
      const options = { abortSignal: signal };
      const send = async <T>(run: () => Promise<T>): Promise<T> => {
        try {
          return await run();
        } catch (error) {
          throw translateS3Error(error, signal).error;
        }
      };
      /** Did the server refuse (a 4xx answer) rather than apply the request? Anything else is not an answer we can use. */
      const refused = async (run: () => Promise<unknown>): Promise<boolean> => {
        try {
          await run();
          return false;
        } catch (error) {
          const { error: failure, definite } = translateS3Error(error, signal);
          if (!definite) throw failure;
          if (failure.code === "changed_since_plan") return true;
          throw failure;
        }
      };
      const body = async () => Buffer.from(await (await send(() => client.send(new GetObjectCommand({ Bucket: bucket, Key: probeKey }), options))).Body!.transformToByteArray()).toString();
      const etag = async () => (await send(() => client.send(new HeadObjectCommand({ Bucket: bucket, Key: probeKey }), options))).ETag ?? null;
      const SET_MTIME = "1700000000500000000";
      const metadata = { [LABEL]: probeKey, commander: "1", mtime: SET_MTIME };
      const complete = async (content: string, condition: { IfNoneMatch?: string; IfMatch?: string }) => {
        const started = await send(() => client.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: probeKey, Metadata: metadata }), options));
        const uploadId = started.UploadId!;
        uploads.push(uploadId);
        // One part, the last one: it may be any size.
        const part = await send(() => client.send(new UploadPartCommand({ Bucket: bucket, Key: probeKey, UploadId: uploadId, PartNumber: 1, Body: content, ContentLength: content.length }), options));
        return () => client.send(new CompleteMultipartUploadCommand({
          Bucket: bucket, Key: probeKey, UploadId: uploadId, MultipartUpload: { Parts: [{ PartNumber: 1, ETag: part.ETag }] }, ...condition,
        }), options);
      };
      const step = (id: string, ok: boolean) => { steps.push({ id, ok }); return ok; };
      try {
        const versioning = await client.send(new GetBucketVersioningCommand({ Bucket: bucket }), options).then((out) => out.Status === "Enabled", () => null);
        step("versioning", versioning !== null);
        // The first write: if it fails nothing was established, and the error is the owner's answer (read-only keys, no bucket).
        // The key must be free: a taken one is somebody's object, never overwritten and never removed by this probe.
        const taken = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: probeKey }), options).then(() => true, (error: unknown) => {
          const { error: failure } = translateS3Error(error, signal);
          if (failure.code === "not_found") return false;
          throw failure;
        });
        if (taken) throw new CommanderError("already_exists", "The probe object name is already taken");
        let firstPut: { ETag?: string } | null = null;
        try {
          firstPut = await send(() => client.send(new PutObjectCommand({ Bucket: bucket, Key: probeKey, Body: V(1), Metadata: metadata, IfNoneMatch: "*" }), options));
        } catch (error) {
          if (error instanceof CommanderError && error.code === "changed_since_plan") throw new CommanderError("already_exists", "The probe object name is already taken");
          throw error;
        }
        created = true;
        // The version of OUR write comes from the answer to that write and from nowhere else: a later look at the key could be
        // somebody else's object. Without an ETag in the answer the time check is not made (no step, no field).
        const ours = firstPut?.ETag ?? null;
        // The replace probe below needs the current version of the key; that one may be looked up.
        const first = ours ?? await etag();
        /**
         * Does the server give back the time that was written with an object? The metadata is read from the very version this probe
         * published: a HEAD conditional on that ETag. If the key now holds another object (the HEAD is refused) nothing is concluded
         * (null: not checked), and metadata of somebody else's object is never read.
         */
        const timeOf = async (published: string | null | undefined): Promise<boolean | null> => {
          if (!published) return null;
          try {
            return (await client.send(new HeadObjectCommand({ Bucket: bucket, Key: probeKey, IfMatch: published }), options)).Metadata?.["mtime"] === SET_MTIME;
          } catch (error) {
            const { error: failure, definite } = translateS3Error(error, signal);
            if (definite && failure.code === "changed_since_plan") return null;
            throw failure;
          }
        };
        const keptTime = await timeOf(ours);
        if (keptTime !== null) step("keeps_time", keptTime);
        // PutObject: create if absent on an existing key; then a stale and a fresh If-Match.
        const putCreate = await refused(() => client.send(new PutObjectCommand({ Bucket: bucket, Key: probeKey, Body: V(2), IfNoneMatch: "*", Metadata: metadata }), options)) && await body() === V(1);
        step("put_create", putCreate);
        const putStale = await refused(() => client.send(new PutObjectCommand({ Bucket: bucket, Key: probeKey, Body: V(3), IfMatch: '"stale"', Metadata: metadata }), options)) && await body() === V(1);
        let putFresh = false;
        if (first !== null) {
          try {
            await send(() => client.send(new PutObjectCommand({ Bucket: bucket, Key: probeKey, Body: V(4), IfMatch: first, Metadata: metadata }), options));
            putFresh = await body() === V(4);
          } catch (error) {
            if (!(error instanceof CommanderError) || error.code !== "changed_since_plan") throw error;
          }
        }
        step("put_replace", putStale && putFresh);
        // CompleteMultipartUpload: the same three, on its own.
        const current = await body();
        const completeCreate = await refused(await complete(V(5), { IfNoneMatch: "*" })) && await body() === current;
        step("complete_create", completeCreate);
        const completeStale = await refused(await complete(V(6), { IfMatch: '"stale"' })) && await body() === current;
        const now = await etag();
        let completeFresh = false;
        let publishedByParts: string | null = null;
        if (now !== null) {
          try {
            const published = await (await complete(V(7), { IfMatch: now }))();
            publishedByParts = published.ETag ?? null;
            completeFresh = await body() === V(7);
          } catch (error) {
            const { error: failure, definite } = translateS3Error(error, signal);
            if (!definite || failure.code !== "changed_since_plan") throw failure;
          }
        }
        step("complete_replace", completeStale && completeFresh);
        // The time of a copy must survive on BOTH publication paths. The path by parts is read from the publication that was
        // already made, conditional on the version just seen (the one request that cannot replace anybody else's object):
        // no further, unconditional publication is made for this. If that publication did not happen, the part path is not checked.
        let keptTimeParts: boolean | null = null;
        if (completeFresh) {
          keptTimeParts = await timeOf(publishedByParts);
          if (keptTimeParts !== null) step("keeps_time_parts", keptTimeParts);
        }
        const final = await etag();
        const server = transport.server() ?? null;
        const observed: NonNullable<ProbeOutcome["observed"]> = {
          server, etag: final, atomicCreate: putCreate && completeCreate, atomicReplace: putStale && putFresh && completeStale && completeFresh, versioning,
          // Three states. false only when BOTH checks ran and showed a loss on at least one path; true when both ran and both kept
          // it; any skipped or refused check leaves the field absent (not checked), never false.
          ...(keptTime === null || keptTimeParts === null ? {} : { keepsTime: keptTime && keptTimeParts }),
        };
        // Cleanup: the uploads this probe opened, then the trial object, only if it still carries this probe's label. The removal
        // is also the probe of conditional DELETE: a stale If-Match must be refused with the object kept, a fresh one must delete.
        for (const uploadId of uploads) {
          await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: probeKey, UploadId: uploadId }), { abortSignal: AbortSignal.timeout(15_000) }).catch(() => undefined);
        }
        const removal = await removeOwn(client, bucket, probeKey, final);
        observed.atomicDelete = removal.conditional;
        step("delete_conditional", removal.conditional);
        const cleanup = removal.result;
        step("cleanup", cleanup === "removed");
        // Versions of a versioned bucket stay: the owner is told, nothing of the bucket's history is touched.
        if (versioning === true) step("versions_left", false);
        return { tls: candidate, steps, cleanup, observed };
      } catch (error) {
        // Whatever failed, the trial object and the uploads are cleaned if they are provably ours.
        let cleanup: ProbeOutcome["cleanup"] = created ? "left" : "none";
        if (created) {
          for (const uploadId of uploads) {
            await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: probeKey, UploadId: uploadId }), { abortSignal: AbortSignal.timeout(15_000) }).catch(() => undefined);
          }
          cleanup = await removeOwn(client, bucket, probeKey, null).then((removal) => removal.result, () => "left" as const);
        }
        if (cleanup === "left") steps.push({ id: "cleanup", ok: false });
        throw error;
      } finally {
        transport.close();
      }

      async function removeOwn(client: ReturnType<typeof createS3Transport>["client"], bucket: string, key: string, etag: string | null): Promise<{ result: "removed" | "left" | "none"; conditional: boolean }> {
        const short = { abortSignal: AbortSignal.timeout(15_000) };
        try {
          const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), short);
          if (head.Metadata?.[LABEL] !== key) return { result: "left", conditional: false };
          let conditional = false;
          if (etag !== null) {
            // A stale If-Match on DELETE: honoured means refused with the object kept; ignored means it is gone. Nothing is
            // deleted a second time: after an ignored condition the key may already hold somebody else's object.
            const stale = await refused(() => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key, IfMatch: '"stale"' }), short));
            const still = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), short).then(() => true, () => false);
            if (stale && still) {
              await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key, IfMatch: head.ETag ?? etag }), short);
              conditional = true;
            }
          } else {
            await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), short);
          }
          // Gone is what a 404 on HEAD says, nothing else: another object under the name is not ours to remove.
          const gone = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), short).then(() => false, (error: unknown) => translateS3Error(error).error.code === "not_found");
          return { result: gone ? "removed" : "left", conditional: conditional && gone };
        } catch (error) {
          return { result: translateS3Error(error).error.code === "not_found" ? "removed" : "left", conditional: false };
        }
      }
    },
  };
}
