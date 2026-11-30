import { CommanderError } from "../../core/errors.ts";
import type { ConnectionProfile, NetworkProtocol } from "../../core/connection-profile.ts";
import type { TlsCandidate } from "../../core/wire/rpc.ts";
import type { ProbeOutcome, ProfileChecker } from "./profile-ops.ts";
import { fetchCertificate } from "./pinned-tls.ts";
import { createDavTransport, davRefusal, discard, readBody, type DavHooks, type DavReply } from "./webdav-client.ts";
import { normalizeRoot } from "./webdav-paths.ts";
import { isEntityTag, isStrongTag } from "./webdav-etag.ts";
import { bindTime } from "./webdav-provider.ts";
import { parseMultistatus } from "./webdav-xml.ts";

/**
 * The owner's probe of a WebDAV profile (`profile_test`, ADR 0003 §3.1): the one place that writes trial files, and only
 * when the owner asked. Every operation the provider publishes with is probed on its own, and after every answer the
 * content is read back, because a server may answer 412 and write anyway, or answer 2xx and ignore the condition:
 * - `move_create`: `MOVE Overwrite: F` onto an existing name is refused and the file stays;
 * - `put_create`: `PUT If-None-Match: *` on an existing name is refused (Go and rclone answer 204 and replace it);
 * - `put_conditional`: a PUT conditional on the file's version, stale refused and fresh taken;
 * - `move_source_conditional`: a MOVE conditional on the version of the SOURCE;
 * - `move_conditional`: a MOVE conditional on the source's and the destination's versions (replace), the destination's
 *   ETag strong (Apache serves a weak one for a file changed in the last second: it is read again until it is strong);
 * - `delete_conditional`: a DELETE conditional on the version.
 * Atomic create is claimed only if the first four held; without them a write needs the owner's check-window consent.
 * The trial file is the exact name the owner confirmed; the helper files carry its name as a prefix; every one holds the
 * probe's own text. A file is removed only by a DELETE conditional on the ETag of the answer that showed its body, and only
 * on a server that was proven to honour that; elsewhere the file stays and the owner is told its path (cleanup "left").
 */
const NS = "urn:commander:v1";
const SOURCE_SECONDS = "1700000000";
/** A strong ETag is awaited this many times, this long apart (a file changed in the last second has a weak one on Apache). */
const STRONG_ATTEMPTS = 5;
const STRONG_WAIT_MS = 600;

// ETags go through webdav-etag.ts: only a well-formed ETag counts at all, and only a strong one goes into a condition.
const isStrong = isStrongTag;

export function createWebdavChecker(deps: { hooks?: DavHooks } = {}): ProfileChecker {
  return {
    supports: (protocol: NetworkProtocol) => protocol === "webdav",
    async probe({ profile, secret, probeKey, signal }): Promise<ProbeOutcome> {
      if ("config" in profile || profile.protocol !== "webdav") throw new CommanderError("unsupported", "The server cannot do this operation");
      if (secret === null || !("password" in secret)) {
        throw new CommanderError("auth_failed", "The saved secret is missing", false, "credential_missing");
      }
      if (probeKey === null) throw new CommanderError("internal", "A WebDAV check needs its trial file name");
      const dav = profile as Extract<ConnectionProfile, { protocol: "webdav" }>;
      let candidate: TlsCandidate | null = null;
      try {
        candidate = await fetchCertificate(dav.host, dav.port, signal);
      } catch (error) {
        if (error instanceof CommanderError && error.code === "cancelled") throw error;
        candidate = null;
      }
      const transport = createDavTransport({ host: dav.host, port: dav.port, root: dav.root, username: dav.username, tlsPin: dav.tlsPin }, { password: secret.password }, deps.hooks);
      const root = normalizeRoot(dav.root);
      const urlOf = (name: string) => (root === "/" ? "" : root) + "/" + encodeURIComponent(name);
      const absolute = (name: string) => `https://${transport.authority}${urlOf(name)}`;
      const text = (n: number | string) => `commander-probe ${probeKey} ${n}`;
      const ours = (body: string | null) => body !== null && body.startsWith(`commander-probe ${probeKey} `);
      const steps: ProbeOutcome["steps"] = [];
      const step = (id: string, ok: boolean) => { steps.push({ id, ok }); return ok; };
      const names = [probeKey, ...["t1", "t2", "m", "s", "d"].map((suffix) => `${probeKey}.${suffix}`)];
      const [, t1, t2, m, s, d] = names;
      const touched = new Set<string>();
      let deleteConditional = false;

      const send = async (method: string, name: string, headers: Record<string, string> = {}, body?: string): Promise<DavReply> =>
        transport.request({ method, path: urlOf(name), headers, body: body === undefined ? null : Buffer.from(body), signal });
      const status = async (method: string, name: string, headers?: Record<string, string>, body?: string) => {
        const reply = await send(method, name, headers, body);
        discard(reply);
        return reply.status;
      };
      /** The body of a file with the ETag of the very answer that carried it (the validator of what was read). */
      const read = async (name: string): Promise<{ body: string; tag: string | null } | null> => {
        const reply = await send("GET", name);
        if (reply.status === 404) { discard(reply); return null; }
        if (reply.status !== 200) { discard(reply); throw davRefusal(reply.status); }
        const served = reply.headers["etag"];
        return { body: (await readBody(reply, 1024 * 1024)).toString("utf8"), tag: typeof served === "string" && isEntityTag(served) ? served : null };
      };
      const content = async (name: string) => (await read(name))?.body ?? null;
      /** The body and the ETag of the same answer, read again for a while while the tag is weak (a file changed a moment ago). */
      const readStrong = async (name: string): Promise<{ body: string; tag: string | null } | null> => {
        let seen = await read(name);
        for (let attempt = 1; attempt < STRONG_ATTEMPTS && seen !== null && seen.tag !== null && !isStrong(seen.tag); attempt++) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, STRONG_WAIT_MS);
            signal.addEventListener("abort", () => { clearTimeout(timer); reject(new CommanderError("cancelled", "Cancelled")); }, { once: true });
          });
          seen = await read(name);
        }
        return seen;
      };
      const look = async (name: string): Promise<{ etag: string | null; modified: string | null; mtimeNs: string | null } | null> => {
        const reply = await send("PROPFIND", name, { depth: "0", "content-type": "application/xml" },
          `<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="${NS}"><d:prop><d:getetag/><d:getlastmodified/><c:mtime-ns/></d:prop></d:propfind>`);
        if (reply.status === 404) { discard(reply); return null; }
        if (reply.status !== 207) { discard(reply); throw davRefusal(reply.status); }
        const item = parseMultistatus((await readBody(reply, 1024 * 1024)).toString("utf8"))[0];
        if (!item) return null;
        return { etag: isEntityTag(item.props.etag) ? item.props.etag : null, modified: item.props.modified, mtimeNs: item.props.mtimeNs };
      };
      const exists = async (name: string) => await look(name) !== null;
      /** The ETag of a file once it is strong, read again for a while (a weak one means "changed a moment ago"). */
      const strongTag = async (name: string): Promise<string | null> => {
        for (let attempt = 0; attempt < STRONG_ATTEMPTS; attempt++) {
          const tag = (await look(name))?.etag ?? null;
          if (tag === null || isStrong(tag)) return tag;
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, STRONG_WAIT_MS);
            signal.addEventListener("abort", () => { clearTimeout(timer); reject(new CommanderError("cancelled", "Cancelled")); }, { once: true });
          });
        }
        // Exhausted: a tag that is still weak is no strong tag.
        const last = (await look(name))?.etag ?? null;
        return isStrong(last) ? last : null;
      };
      /** Create a file that must be new: a name that is taken is somebody's, and a 204 or 412 says it was taken after the look. */
      const create = async (name: string, body: string, headers: Record<string, string> = {}) => {
        if (await look(name) !== null) throw new CommanderError("already_exists", "The probe object name is already taken");
        // If-None-Match: * — a server that honours it refuses a file that took the name after the look.
        const code = await status("PUT", name, { "content-type": "application/octet-stream", "if-none-match": "*", ...headers }, body);
        if (code === 201) { touched.add(name); return; }
        if ((code >= 200 && code < 300) || code === 412) throw new CommanderError("already_exists", "The probe object name is already taken");
        throw davRefusal(code);
      };
      /** A dead property set on a file of the probe and read back in a PROPFIND answer. */
      const roundTripProperty = async (name: string): Promise<boolean> => {
        const value = `probe-${probeKey.slice(-12)}`;
        const reply = await send("PROPPATCH", name, { "content-type": "application/xml" },
          `<?xml version="1.0"?><d:propertyupdate xmlns:d="DAV:" xmlns:c="${NS}"><d:set><d:prop><c:secret>${value}</c:secret></d:prop></d:set></d:propertyupdate>`);
        const answer = reply.status === 207 ? (await readBody(reply, 1024 * 1024)).toString("utf8") : (discard(reply), "");
        const codes = [...answer.matchAll(/HTTP\/1\.[01]\s+(\d{3})/g)].map((match) => Number(match[1]));
        if (codes.length === 0 || !codes.every((code) => code >= 200 && code < 300)) return false;
        const shown = await send("PROPFIND", name, { depth: "0", "content-type": "application/xml" },
          `<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="${NS}"><d:prop><c:secret/></d:prop></d:propfind>`);
        if (shown.status !== 207) { discard(shown); return false; }
        return parseMultistatus((await readBody(shown, 1024 * 1024)).toString("utf8"))[0]?.props.secret === value;
      };
      const ifOf = (...parts: [string, string][]) => parts.map(([name, tag]) => `<${absolute(name)}> ([${tag}])`).join(" ");
      const ok2 = (code: number) => code >= 200 && code < 300;

      /** The file goes only by a DELETE conditional on the ETag of the answer that showed its body; otherwise it stays. */
      const removeOwn = async (name: string): Promise<"removed" | "left" | "none"> => {
        try {
          const seen = await readStrong(name);
          if (seen === null) return "none";
          if (!ours(seen.body)) return "left";
          if (!deleteConditional || !isStrong(seen.tag)) return "left";
          const code = await status("DELETE", name, { if: ifOf([name, seen.tag]) });
          if (!ok2(code) && code !== 404) return "left";
          return await exists(name) ? "left" : "removed";
        } catch {
          return "left";
        }
      };
      const cleanAll = async (): Promise<ProbeOutcome["cleanup"]> => {
        // Everything the probe wrote is gone, by its own removal or because a step already consumed it.
        let left = false;
        for (const name of names) {
          if (!touched.has(name)) continue;
          if (await removeOwn(name) === "left") left = true;
        }
        if (left) return "left";
        return touched.size > 0 ? "removed" : "none";
      };

      try {
        // The name must be free: a taken one is somebody's file, never overwritten and never removed by this probe.
        await create(probeKey, text(1));
        const first = await read(probeKey);
        // The file that was just written must hold what was written: a name taken in the same instant is not ours.
        if (first === null || first.body !== text(1)) throw new CommanderError("already_exists", "The probe object name is already taken");
        const hasEtag = step("etag", first.tag !== null);
        const observed: NonNullable<ProbeOutcome["observed"]> = {
          server: null, etag: first.tag, atomicCreate: false, atomicReplace: false, versioning: null, atomicDelete: false, keepsTime: false,
        };

        // Create by MOVE: Overwrite: F onto the existing name must be refused and leave the file as it was.
        await create(t1, text("t1"));
        const moveCreate = step("move_create", await status("MOVE", t1, { destination: absolute(probeKey), overwrite: "F" }) === 412 && await content(probeKey) === text(1));

        // Create by PUT: If-None-Match: * on the existing name must be refused with the content kept (Go and rclone replace it).
        const putCreateStatus = await status("PUT", probeKey, { "if-none-match": "*", "content-type": "application/octet-stream" }, text(2));
        const putCreate = step("put_create", putCreateStatus === 412 && await content(probeKey) === text(1));

        // A conditional PUT: a stale tag is refused with the content kept, a fresh one is taken.
        const current1 = hasEtag ? await readStrong(probeKey) : await read(probeKey);
        const staleWrite = await status("PUT", probeKey, { if: ifOf([probeKey, '"stale"']), "content-type": "application/octet-stream" }, text(3));
        const afterStale = await content(probeKey);
        const putStale = staleWrite === 412 && afterStale === current1?.body;
        let putFresh = false;
        if (putStale && hasEtag && isStrong(current1?.tag ?? null)) {
          const code = await status("PUT", probeKey, { if: ifOf([probeKey, current1!.tag!]), "content-type": "application/octet-stream" }, text(4));
          putFresh = ok2(code) && await content(probeKey) === text(4);
        }
        const putConditional = step("put_conditional", putStale && putFresh);

        // A MOVE conditional on the SOURCE's version, onto a free name.
        await create(s, text("s"));
        const sourceTag = await strongTag(s);
        let sourceStale = false;
        let sourceFresh = false;
        if (isStrong(sourceTag)) {
          const staleCode = await status("MOVE", s, { destination: absolute(d), overwrite: "F", if: ifOf([s, '"stale"']) });
          sourceStale = staleCode === 412 && await exists(s) && !await exists(d);
          if (!sourceStale && await exists(d)) touched.add(d);
          if (sourceStale) {
            const code = await status("MOVE", s, { destination: absolute(d), overwrite: "F", if: ifOf([s, sourceTag]) });
            sourceFresh = ok2(code) && await content(d) === text("s") && !await exists(s);
            if (sourceFresh) touched.add(d);
          }
        }
        const moveSource = step("move_source_conditional", sourceStale && sourceFresh);

        // A MOVE onto the file conditional on both versions (replace). The destination's ETag must be strong.
        await create(t2, text("t2"));
        const destTag = hasEtag ? await strongTag(probeKey) : null;
        // The source's tag is awaited until it is strong too: a weak tag of a moment ago is no validator for a condition.
        const sourceTag2 = hasEtag ? await strongTag(t2) : null;
        const before = await content(probeKey);
        let replaceOk = false;
        if (isStrong(sourceTag2) && isStrong(destTag)) {
          const staleDest = await status("MOVE", t2, { destination: absolute(probeKey), overwrite: "T", if: ifOf([t2, sourceTag2], [probeKey, '"stale"']) });
          const staleDestRefused = staleDest === 412 && await content(probeKey) === before && await exists(t2);
          let staleSourceRefused = false;
          if (staleDestRefused) {
            const staleSource = await status("MOVE", t2, { destination: absolute(probeKey), overwrite: "T", if: ifOf([t2, '"stale"'], [probeKey, destTag]) });
            staleSourceRefused = staleSource === 412 && await content(probeKey) === before && await exists(t2);
          }
          if (staleDestRefused && staleSourceRefused) {
            const code = await status("MOVE", t2, { destination: absolute(probeKey), overwrite: "T", if: ifOf([t2, sourceTag2], [probeKey, destTag]) });
            replaceOk = ok2(code) && await content(probeKey) === text("t2") && !await exists(t2);
          }
        }
        observed.atomicReplace = step("move_conditional", replaceOk);

        // A conditional DELETE. A stale tag that is honoured keeps the file; one that is ignored has already removed it, and
        // nothing is deleted a second time: the name may now hold somebody else's file.
        const last = await readStrong(probeKey);
        let conditionalDelete = false;
        if (last !== null && ours(last.body) && isStrong(last.tag)) {
          const stale = await status("DELETE", probeKey, { if: ifOf([probeKey, '"stale"']) });
          const still = await exists(probeKey);
          if (stale === 412 && still) {
            // The name may have been taken since: the file is deleted only if it still is the one that was read, by that very tag.
            const again = await read(probeKey);
            if (again !== null && ours(again.body) && again.tag === last.tag) {
              const code = await status("DELETE", probeKey, { if: ifOf([probeKey, last.tag]) });
              conditionalDelete = ok2(code) && !await exists(probeKey);
            }
          }
        }
        observed.atomicDelete = step("delete_conditional", conditionalDelete);
        deleteConditional = conditionalDelete;
        // The reservation of a temp name is proven by a secret kept as a dead property of the empty file: it must round-trip.
        await create(m, text("m"), { "x-oc-mtime": SOURCE_SECONDS });
        const propertySecret = step("property_secret", await roundTripProperty(m));
        observed.atomicCreate = moveCreate && putCreate && putConditional && moveSource && propertySecret && conditionalDelete;

        // The time of a copy: X-OC-Mtime on the PUT, or the property bound to the version's ETag. Informational: the provider
        // learns from every copy whether the time was kept.
        const staged = await look(m);
        let kept = staged?.modified !== null && staged?.modified !== undefined && Date.parse(staged.modified) === Number(SOURCE_SECONDS) * 1000;
        if (!kept && hasEtag) {
          // The property is bound to the version's ETag, so the tag must be a strong one (awaited: Apache's is weak for a second after
          // a change and then turns into another text, which would unbind the property).
          const stagedTag = await strongTag(m);
          if (isStrong(stagedTag)) {
            const reply = await send("PROPPATCH", m, { "content-type": "application/xml", if: ifOf([m, stagedTag]) },
              `<?xml version="1.0"?><d:propertyupdate xmlns:d="DAV:" xmlns:c="${NS}"><d:set><d:prop><c:mtime-ns>${bindTime(SOURCE_SECONDS + "000000000", stagedTag).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</c:mtime-ns></d:prop></d:set></d:propertyupdate>`);
            const answer = reply.status === 207 ? (await readBody(reply, 1024 * 1024)).toString("utf8") : (discard(reply), "");
            const codes = [...answer.matchAll(/HTTP\/1\.[01]\s+(\d{3})/g)].map((match) => Number(match[1]));
            if (codes.length > 0 && codes.every((value) => value >= 200 && value < 300)) {
              // The property counts only if the ETag the same answer shows is still the one it was bound to: a server whose ETag moves
              // with the property would have the provider reject this binding.
              const bound = await look(m);
              kept = bound?.mtimeNs === bindTime(SOURCE_SECONDS + "000000000", stagedTag) && bound.etag === stagedTag;
            }
          }
        }
        observed.keepsTime = step("mtime_kept", kept);

        observed.server = transport.server() ?? null;
        const cleanup = await cleanAll();
        step("cleanup", cleanup !== "left");
        return { tls: candidate, steps, cleanup, observed };
      } catch (error) {
        // Whatever failed, what the probe wrote is removed if it is provably its own and the server honours a conditional DELETE.
        const cleanup = await cleanAll().catch(() => "left" as const);
        if (cleanup === "left") steps.push({ id: "cleanup", ok: false });
        throw error;
      } finally {
        transport.close();
      }
    },
  };
}
