import { X509Certificate } from "node:crypto";
import tls from "node:tls";
import { CommanderError } from "../../core/errors.ts";
import type { ConnectionProfile, NetworkProtocol } from "../../core/connection-profile.ts";
import type { TlsCandidate } from "../../core/wire/rpc.ts";
import type { ProbeOutcome, ProfileChecker } from "./profile-ops.ts";
import { createDavTransport, davRefusal, discard, readBody, type DavHooks, type DavTransport } from "./webdav-client.ts";
import { normalizeRoot } from "./webdav-paths.ts";
import { bindTime } from "./webdav-provider.ts";
import { parseMultistatus } from "./webdav-xml.ts";

/**
 * The owner's probe of a WebDAV profile (`profile_test`, ADR 0003 §3.1): the one place that writes trial files, and only
 * when the owner asked. Every operation the provider publishes with is probed on its own: `MOVE Overwrite: F` onto an
 * existing name (create), a conditional PUT and a conditional MOVE with a stale and then a fresh ETag of the destination
 * (replace), and a conditional DELETE. After every answer the content is read back, because a server may answer 412 and
 * write anyway, or answer 204 and ignore the condition. The stored result says only what held. The trial file is the
 * exact name the owner confirmed; the helper files carry its name as a prefix; every one holds the probe's own text and is
 * removed only if it still does.
 */
const NS = "urn:commander:v1";
const SOURCE_SECONDS = "1700000000";

async function certificateOf(host: string, port: number, signal: AbortSignal): Promise<TlsCandidate> {
  const name = host.replace(/^\[|\]$/g, "");
  return new Promise<TlsCandidate>((resolve, reject) => {
    // No application data: the handshake only, so nothing but the hello leaves this machine.
    const socket = tls.connect({ host: name, port, servername: /^[\d.:]+$/.test(name) ? undefined : name, rejectUnauthorized: false });
    const stop = () => { socket.destroy(); reject(new CommanderError("cancelled", "Cancelled")); };
    if (signal.aborted) { stop(); return; }
    signal.addEventListener("abort", stop, { once: true });
    socket.once("error", () => { signal.removeEventListener("abort", stop); reject(new CommanderError("connection_failed", "The connection to the server failed", true)); });
    socket.once("secureConnect", () => {
      signal.removeEventListener("abort", stop);
      const leaf = socket.getPeerCertificate(true);
      socket.destroy();
      try {
        const certificate = new X509Certificate(leaf.raw);
        const selfSigned = certificate.subject === certificate.issuer && certificate.verify(certificate.publicKey);
        resolve({
          sha256: certificate.fingerprint256.replaceAll(":", "").toLowerCase(), subject: certificate.subject.replaceAll("\n", ", ").slice(0, 300),
          notAfter: certificate.validTo.slice(0, 40), selfSigned, certPem: certificate.toString(),
        });
      } catch {
        reject(new CommanderError("connection_failed", "The server's certificate could not be read", false));
      }
    });
  });
}

export function createWebdavChecker(deps: { hooks?: DavHooks } = {}): ProfileChecker {
  return {
    supports: (protocol: NetworkProtocol) => protocol === "webdav",
    async probe({ profile, secret, probeKey, signal }): Promise<ProbeOutcome> {
      if (profile.protocol !== "webdav") throw new CommanderError("unsupported", "The server cannot do this operation");
      if (secret === null || !("password" in secret)) {
        throw new CommanderError("auth_failed", "The saved secret is missing", false, "credential_missing");
      }
      const dav = profile as Extract<ConnectionProfile, { protocol: "webdav" }>;
      let candidate: TlsCandidate | null = null;
      try {
        candidate = await certificateOf(dav.host, dav.port, signal);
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
      const helpers = ["t1", "t2", "m"].map((suffix) => `${probeKey}.${suffix}`);
      const names = [probeKey, ...helpers];
      const touched = new Set<string>();

      const send = async (method: string, name: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; reply: Awaited<ReturnType<DavTransport["request"]>> }> => {
        const reply = await transport.request({ method, path: urlOf(name), headers, body: body === undefined ? null : Buffer.from(body), signal });
        return { status: reply.status, reply };
      };
      const status = async (method: string, name: string, headers?: Record<string, string>, body?: string) => {
        const { status: code, reply } = await send(method, name, headers, body);
        discard(reply);
        return code;
      };
      const content = async (name: string): Promise<string | null> => {
        const { status: code, reply } = await send("GET", name);
        if (code === 404) { discard(reply); return null; }
        if (code !== 200) { discard(reply); throw davRefusal(code); }
        return (await readBody(reply, 1024 * 1024)).toString("utf8");
      };
      const look = async (name: string): Promise<{ etag: string | null; modified: string | null; mtimeNs: string | null } | null> => {
        const { status: code, reply } = await send("PROPFIND", name, { depth: "0", "content-type": "application/xml" },
          `<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="${NS}"><d:prop><d:getetag/><d:getlastmodified/><c:mtime-ns/></d:prop></d:propfind>`);
        if (code === 404) { discard(reply); return null; }
        if (code !== 207) { discard(reply); throw davRefusal(code); }
        const item = parseMultistatus((await readBody(reply, 1024 * 1024)).toString("utf8"))[0];
        if (!item) return null;
        return { etag: item.props.etag !== null && item.props.etag.length > 0 ? item.props.etag : null, modified: item.props.modified, mtimeNs: item.props.mtimeNs };
      };
      /** Create a file that must be new: a name that is taken is somebody's, and a 204 says it was taken after the look. */
      const create = async (name: string, body: string, headers: Record<string, string> = {}) => {
        if (await look(name) !== null) throw new CommanderError("already_exists", "The probe object name is already taken");
        const code = await status("PUT", name, { "content-type": "application/octet-stream", ...headers }, body);
        if (code === 201) { touched.add(name); return; }
        if (code >= 200 && code < 300) throw new CommanderError("already_exists", "The probe object name is already taken");
        throw davRefusal(code);
      };
      const exists = async (name: string) => await look(name) !== null;
      const removeOwn = async (name: string): Promise<"removed" | "left" | "none"> => {
        try {
          const body = await content(name);
          if (body === null) return "none";
          if (!ours(body)) return "left";
          const code = await status("DELETE", name);
          if (!(code >= 200 && code < 300) && code !== 404) return "left";
          return await exists(name) ? "left" : "removed";
        } catch {
          return "left";
        }
      };
      const cleanAll = async (): Promise<ProbeOutcome["cleanup"]> => {
        // Everything the probe wrote is gone, by its own removal or because a step already consumed it.
        for (const name of names) {
          if (!touched.has(name)) continue;
          if (await removeOwn(name) === "left") return "left";
        }
        return touched.size > 0 ? "removed" : "none";
      };

      try {
        // The name must be free: a taken one is somebody's file, never overwritten and never removed by this probe.
        await create(probeKey, text(1));
        const first = await look(probeKey);
        const hasEtag = step("etag", first?.etag !== null && first?.etag !== undefined);
        const observed: NonNullable<ProbeOutcome["observed"]> = {
          server: null, etag: first?.etag ?? null, atomicCreate: false, atomicReplace: false, versioning: null, atomicDelete: false,
        };

        // Create: MOVE Overwrite: F onto the existing name must be refused and leave the file as it was.
        await create(helpers[0], text("t1"));
        const refused = await status("MOVE", helpers[0], { destination: absolute(probeKey), overwrite: "F" });
        observed.atomicCreate = step("move_create", refused === 412 && await content(probeKey) === text(1));

        // A conditional PUT: a stale tag is refused with the content kept, a fresh one is taken.
        const staleWrite = await status("PUT", probeKey, { if: `<${absolute(probeKey)}> (["stale"])`, "content-type": "application/octet-stream" }, text(2));
        const afterStale = await content(probeKey);
        const putStale = staleWrite === 412 && afterStale === text(1);
        let putFresh = false;
        if (putStale && hasEtag && first?.etag) {
          const code = await status("PUT", probeKey, { if: `<${absolute(probeKey)}> ([${first.etag}])`, "content-type": "application/octet-stream" }, text(3));
          putFresh = code >= 200 && code < 300 && await content(probeKey) === text(3);
        }
        step("put_conditional", putStale && putFresh);

        // A conditional MOVE onto the file: the destination's tag decides (Overwrite: T).
        const before = await content(probeKey);
        const current = await look(probeKey);
        await create(helpers[1], text("t2"));
        const staleMove = await status("MOVE", helpers[1], { destination: absolute(probeKey), overwrite: "T", if: `<${absolute(probeKey)}> (["stale"])` });
        const moveStale = staleMove === 412 && await content(probeKey) === before && await exists(helpers[1]);
        let moveFresh = false;
        if (moveStale && hasEtag && current?.etag) {
          const code = await status("MOVE", helpers[1], { destination: absolute(probeKey), overwrite: "T", if: `<${absolute(probeKey)}> ([${current.etag}])` });
          moveFresh = code >= 200 && code < 300 && await content(probeKey) === text("t2") && !await exists(helpers[1]);
        }
        observed.atomicReplace = step("move_conditional", hasEtag && moveStale && moveFresh);

        // A conditional DELETE. A stale tag that is honoured keeps the file; one that is ignored has already removed it,
        // and nothing is deleted a second time: the name may now hold somebody else's file.
        const last = await look(probeKey);
        let conditionalDelete = false;
        if (last?.etag) {
          const stale = await status("DELETE", probeKey, { if: `<${absolute(probeKey)}> (["stale"])` });
          const still = await exists(probeKey);
          if (stale === 412 && still) {
            const code = await status("DELETE", probeKey, { if: `<${absolute(probeKey)}> ([${last.etag}])` });
            conditionalDelete = code >= 200 && code < 300 && !await exists(probeKey);
          }
        }
        observed.atomicDelete = step("delete_conditional", conditionalDelete);

        // The time of a copy: X-OC-Mtime on the PUT, or the property bound to the version's ETag. Informational: the provider
        // learns from every copy whether the time was kept.
        await create(helpers[2], text("m"), { "x-oc-mtime": SOURCE_SECONDS });
        const staged = await look(helpers[2]);
        let kept = staged?.modified !== null && staged?.modified !== undefined && Date.parse(staged.modified) === Number(SOURCE_SECONDS) * 1000;
        if (!kept && staged?.etag) {
          const { status: code, reply } = await send("PROPPATCH", helpers[2], { "content-type": "application/xml" },
            `<?xml version="1.0"?><d:propertyupdate xmlns:d="DAV:" xmlns:c="${NS}"><d:set><d:prop><c:mtime-ns>${bindTime(SOURCE_SECONDS + "000000000", staged.etag).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</c:mtime-ns></d:prop></d:set></d:propertyupdate>`);
          const answer = code === 207 ? (await readBody(reply, 1024 * 1024)).toString("utf8") : (discard(reply), "");
          const codes = [...answer.matchAll(/HTTP\/1\.[01]\s+(\d{3})/g)].map((match) => Number(match[1]));
          if (codes.length > 0 && codes.every((value) => value >= 200 && value < 300)) {
            const bound = await look(helpers[2]);
            kept = bound?.mtimeNs === bindTime(SOURCE_SECONDS + "000000000", staged.etag);
          }
        }
        step("mtime_kept", kept);

        observed.server = transport.server() ?? null;
        const cleanup = await cleanAll();
        step("cleanup", cleanup !== "left");
        return { tls: candidate, steps, cleanup, observed };
      } catch (error) {
        // Whatever failed, what the probe wrote is removed if it is provably its own.
        const cleanup = await cleanAll().catch(() => "left" as const);
        if (cleanup === "left") steps.push({ id: "cleanup", ok: false });
        throw error;
      } finally {
        transport.close();
      }
    },
  };
}
