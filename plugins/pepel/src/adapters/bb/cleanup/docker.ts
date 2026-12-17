/**
 * Docker's build cache and the images no container uses. Volumes are never
 * listed: they hold data. Images are removed one by one and never forced, so
 * Docker itself refuses one a container still refers to.
 */
import { z } from "zod";
import { diskText, parseSize } from "../../../core/cleanup-plan";
import type { RunCommand } from "../run-command";
import { type CleanupSource, failureText, jsonLines, runAny, runOk } from "./source";

const UNAVAILABLE = "Docker is not installed or not running.";
/** A prune or a removal can take a while on a large store. */
const SLOW_MS = 5 * 60_000;

const dfSchema = z.object({ Type: z.string(), Reclaimable: z.string() });
const imageSchema = z.object({
  ID: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  Repository: z.string(),
  Tag: z.string(),
  Size: z.string(),
  CreatedSince: z.string().default(""),
});
/** `repo:tag` as Docker accepts it; never something that reads as an option. */
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}$/;
const IMAGE_ID = /^sha256:[0-9a-f]{64}$/;

export interface DockerSettings {
  /** Build-cache entries used more recently than this are kept; 0 removes all unused ones. */
  dockerUnusedDays: number;
}

export function createDockerSources(
  run: RunCommand,
  docker: string,
  settings: () => Promise<DockerSettings>,
): [cache: CleanupSource, images: CleanupSource] {
  const cache: CleanupSource = {
    kind: "docker-cache",
    async collect() {
      const df = await runOk(run, docker, ["system", "df", "--format", "json"], 30_000);
      if (df === null) return { kind: "docker-cache", unavailable: UNAVAILABLE, rows: [] };
      const line = jsonLines(df.stdout)
        .map((entry) => dfSchema.safeParse(entry))
        .find((entry) => entry.success && entry.data.Type === "Build Cache");
      const bytes = line?.success ? parseSize(line.data.Reclaimable) : null;
      if (bytes === null || bytes === 0) return { kind: "docker-cache", unavailable: null, rows: [] };
      const { dockerUnusedDays: days } = await settings();
      return {
        kind: "docker-cache",
        unavailable: null,
        rows: [{
          id: "docker-cache",
          kind: "docker-cache",
          title: "Docker build cache",
          detail:
            days === 0
              ? "Removes every entry no build is using."
              : `Removes entries not used for ${days} days or more; up to this much in all.`,
          bytes,
          preselected: true,
          skipped: null,
          // The age limit is part of what was shown: changing it makes the row stale.
          fingerprint: `docker-cache:${days}`,
        }],
      };
    },
    async apply() {
      const { dockerUnusedDays: days } = await settings();
      const args = ["builder", "prune", "--force", ...(days === 0 ? [] : ["--filter", `until=${days * 24}h`])];
      const result = await runAny(run, docker, args, SLOW_MS);
      if (result === null || result.code !== 0) return { ok: false, detail: failureText(result) };
      const total = result.stdout.split("\n").map((entry) => entry.trim()).find((entry) => entry.startsWith("Total reclaimed space"));
      return { ok: true, detail: total ?? null };
    },
  };

  /** Ids of the images some container, running or stopped, was created from; null when Docker cannot say. */
  async function usedImages(): Promise<Set<string> | null> {
    const containers = await runOk(run, docker, ["ps", "-aq", "--no-trunc"], 30_000);
    if (containers === null) return null;
    const ids = containers.stdout.split("\n").map((entry) => entry.trim()).filter((entry) => /^[0-9a-f]{12,64}$/.test(entry));
    if (ids.length === 0) return new Set();
    const inspected = await runOk(run, docker, ["inspect", "--format", "{{.Image}}", ...ids], 30_000);
    if (inspected === null) return null;
    return new Set(inspected.stdout.split("\n").map((entry) => entry.trim()).filter((entry) => entry !== ""));
  }

  const images: CleanupSource = {
    kind: "docker-images",
    async collect() {
      const listed = await runOk(run, docker, ["image", "ls", "--no-trunc", "--format", "json"], 30_000);
      const used = listed === null ? null : await usedImages();
      if (listed === null || used === null) return { kind: "docker-images", unavailable: UNAVAILABLE, rows: [] };
      const rows = jsonLines(listed.stdout).flatMap((entry) => {
        const parsed = imageSchema.safeParse(entry);
        if (!parsed.success || used.has(parsed.data.ID)) return [];
        const image = parsed.data;
        const named = image.Repository !== "<none>";
        const tagged = named && image.Tag !== "<none>";
        const short = image.ID.slice("sha256:".length, "sha256:".length + 12);
        const reference = `${image.Repository}:${image.Tag}`;
        if (tagged && !REFERENCE.test(reference)) return [];
        return [{
          id: tagged ? `image:${reference}` : `image:${image.ID}`,
          kind: "docker-images" as const,
          // No tag but a repository: pulled by digest, and wanted by whoever pinned it.
          title: tagged ? reference : named ? `${image.Repository}@${short}` : `untagged ${short}`,
          detail: image.CreatedSince === "" ? null : `created ${image.CreatedSince}`,
          bytes: parseSize(image.Size),
          // A nameless image is a leftover of a rebuild; a named one may be wanted again.
          preselected: !named,
          skipped: null,
          fingerprint: image.ID,
        }];
      });
      // Unused images share layers: Docker's own figure says what removing all of them frees.
      const df = rows.length === 0 ? null : await runOk(run, docker, ["system", "df", "--format", "json"], 30_000);
      const line = df === null ? undefined : jsonLines(df.stdout).map((entry) => dfSchema.safeParse(entry)).find((entry) => entry.success && entry.data.Type === "Images");
      const reclaimable = line?.success ? parseSize(line.data.Reclaimable) : null;
      return {
        kind: "docker-images",
        unavailable: null,
        ...(reclaimable === null
          ? {}
          : { note: `Docker counts ${diskText(reclaimable)} reclaimable across unused images; they share layers, so the sizes below add up to more.` }),
        rows,
      };
    },
    async apply(row) {
      const target = row.id.slice("image:".length);
      if (!row.id.startsWith("image:") || !(IMAGE_ID.test(target) || REFERENCE.test(target))) {
        return { ok: false, detail: "Not an image this plan listed." };
      }
      const result = await runAny(run, docker, ["image", "rm", target], SLOW_MS);
      if (result === null || result.code !== 0) return { ok: false, detail: failureText(result) };
      return { ok: true, detail: null };
    },
  };

  return [cache, images];
}
