import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { CACHE_MIGRATIONS, WebCache } from "./cache";
import { findWikiPhoto, pickImage } from "./commons";
import { pickLocation } from "./geocode";
import { declaresImage, sniffImage } from "./image";

import { pinSqliteStatements } from "../zone/sqlite-gc-guard";

// Many throwaway databases: keep their Statements reachable (Node 24 aborts when the GC finalizes one).
pinSqliteStatements();

const bytes = (...values: number[]) => Uint8Array.from(values);
const text = (value: string) => new TextEncoder().encode(value);

describe("sniffImage", () => {
  it("names image types by their leading bytes", () => {
    expect(sniffImage(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe("image/png");
    expect(sniffImage(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(sniffImage(text("GIF89a...."))).toBe("image/gif");
    expect(sniffImage(text("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImage(text("\0\0\0\x1cftypavif"))).toBe("image/avif");
    expect(sniffImage(text('\uFEFF<?xml version="1.0"?>\n<!-- c -->\n<!DOCTYPE svg>\n<svg xmlns="x"/>'))).toBe("image/svg+xml");
  });

  it("refuses what only claims to be an image", () => {
    expect(sniffImage(text("<!doctype html><html><body><svg></svg>"))).toBeNull();
    expect(sniffImage(text('{"error":"not found"}'))).toBeNull();
    expect(sniffImage(bytes(0x89, 0x50, 0x4e))).toBeNull();
    expect(sniffImage(bytes())).toBeNull();
  });

  it("reads image Content-Types, parameters aside", () => {
    expect(declaresImage("image/jpeg")).toBe(true);
    expect(declaresImage("image/svg+xml; charset=utf-8")).toBe(true);
    expect(declaresImage("text/html")).toBe(false);
    expect(declaresImage("application/octet-stream")).toBe(false);
    expect(declaresImage(undefined)).toBe(false);
  });
});

function page(index: number, fields: { mime?: string; width?: number; artist?: string; thumb?: boolean }) {
  return {
    index,
    title: `File:Photo ${index}.jpg`,
    imageinfo: [
      {
        mime: fields.mime ?? "image/jpeg",
        width: fields.width ?? 4000,
        height: 3000,
        url: `https://upload.wikimedia.org/o/${index}.jpg`,
        descriptionurl: `https://commons.wikimedia.org/wiki/File:Photo_${index}.jpg`,
        ...(fields.thumb === false
          ? {}
          : { thumburl: `https://upload.wikimedia.org/t/${index}.jpg`, thumbwidth: 1280, thumbheight: 960 }),
        extmetadata: {
          Artist: { value: fields.artist ?? '<a href="//commons.wikimedia.org/wiki/User:Ann">Ann &amp; Bo</a>' },
          LicenseShortName: { value: "CC BY-SA 4.0" },
          LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" },
        },
      },
    ],
  };
}

describe("pickImage", () => {
  it("takes the first wide-enough JPEG in search order, with its credit", () => {
    const response = { query: { pages: [page(3, {}), page(1, { mime: "image/png" }), page(2, { width: 300 })] } };
    expect(pickImage(response)).toEqual({
      url: "https://upload.wikimedia.org/t/3.jpg",
      width: 1280,
      height: 960,
      title: "Photo 3",
      creator: "Ann & Bo",
      license: "CC BY-SA 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:Photo_3.jpg",
    });
  });

  it("falls back to a PNG, then the original when there is no thumbnail", () => {
    const png = pickImage({ query: { pages: [page(1, { mime: "image/png", thumb: false })] } });
    expect(png?.url).toBe("https://upload.wikimedia.org/o/1.jpg");
    expect(png?.width).toBe(4000);
  });

  it("finds nothing in empty, malformed or unusable answers", () => {
    expect(pickImage({ batchcomplete: true })).toBeNull();
    expect(pickImage(null)).toBeNull();
    expect(pickImage({ query: { pages: [page(1, { mime: "image/tiff" }), page(2, { width: 200 })] } })).toBeNull();
  });

  it("credits an unknown author rather than nobody", () => {
    expect(pickImage({ query: { pages: [page(1, { artist: "  " })] } })?.creator).toBe("Unknown author");
  });
});

describe("pickLocation", () => {
  it("reads GeoJSON [lng, lat] of the first feature", () => {
    const response = { features: [{ geometry: { coordinates: [-9.2159, 38.6916] }, properties: {} }] };
    expect(pickLocation(response)).toEqual({ lat: 38.6916, lng: -9.2159 });
  });

  it("finds nothing in empty or out-of-range answers", () => {
    expect(pickLocation({ features: [] })).toBeNull();
    expect(pickLocation({ features: [{ geometry: { coordinates: [200, 10] } }] })).toBeNull();
    expect(pickLocation("nope")).toBeNull();
  });
});

describe("findWikiPhoto", () => {
  const FILE = "Torre_Bel%C3%A9m_April_2009-4a.jpg";
  const ORIGINAL = `https://upload.wikimedia.org/wikipedia/commons/6/65/${FILE}`;
  const rendition = (width: number, file = FILE) => `https://thumb.wikimedia.org/wikipedia/commons/thumb/6/65/${file}/${width}px-${file}`;

  function summary(fields: Record<string, unknown> = {}) {
    return {
      type: "standard",
      title: "Belém Tower",
      thumbnail: { source: `${rendition(330)}?utm_source=en.wikipedia.org`, width: 330, height: 315 },
      originalimage: { source: rendition(3840), width: 5035, height: 4805 },
      content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Bel%C3%A9m_Tower" } },
      ...fields,
    };
  }

  function fileInfo(fields: { artist?: string | null; license?: string; url?: string; thumburl?: string } = {}) {
    const extmetadata: Record<string, { value: string }> = {
      LicenseShortName: { value: fields.license ?? "CC BY-SA 3.0" },
      LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/3.0" },
    };
    if (fields.artist !== null) extmetadata.Artist = { value: fields.artist ?? '<a href="//commons.wikimedia.org/wiki/User:Alvesgaspar">Alvesgaspar</a>' };
    return {
      query: {
        pages: [
          {
            title: "File:Torre Belém April 2009-4a.jpg",
            imageinfo: [
              {
                mime: "image/jpeg",
                width: 5035,
                height: 4805,
                url: fields.url ?? `${ORIGINAL}?utm_source=commons.wikimedia.org`,
                thumburl: fields.thumburl ?? `${rendition(500)}?utm_campaign=imageinfo`,
                thumbwidth: 500,
                thumbheight: 477,
                descriptionurl: `https://commons.wikimedia.org/wiki/File:${FILE}`,
                extmetadata,
              },
            ],
          },
        ],
      },
    };
  }

  /** A fake network: Wikipedia answers `page` (404 for a missing article), Commons answers `file`. */
  function web(page: unknown, file: unknown = fileInfo()) {
    const asked: string[] = [];
    const get = async (url: string) => {
      asked.push(url);
      const answer = url.startsWith("https://en.wikipedia.org/") ? page : file;
      if (typeof answer === "number") return { ok: false as const, error: `the server answered ${answer}`, status: answer };
      return { ok: true as const, status: 200 as const, url, headers: {}, body: Buffer.from(JSON.stringify(answer)) };
    };
    return { get, asked };
  }

  it("returns the article's lead photo with its author, licence, file page and article", async () => {
    const { get, asked } = web(summary());
    expect(await findWikiPhoto("Belém Tower", get)).toEqual({
      ok: true,
      photo: {
        url: rendition(500),
        width: 500,
        height: 477,
        title: "Torre Belém April 2009-4a",
        creator: "Alvesgaspar",
        license: "CC BY-SA 3.0",
        licenseUrl: "https://creativecommons.org/licenses/by-sa/3.0",
        sourceUrl: `https://commons.wikimedia.org/wiki/File:${FILE}`,
        articleUrl: "https://en.wikipedia.org/wiki/Bel%C3%A9m_Tower",
      },
    });
    expect(asked[0]).toBe("https://en.wikipedia.org/api/rest_v1/page/summary/Bel%C3%A9m_Tower");
    expect(new URL(asked[1]).searchParams.get("titles")).toBe("File:Torre_Belém_April_2009-4a.jpg");
  });

  it("accepts public domain photos", async () => {
    const { get } = web(summary(), fileInfo({ license: "Public domain" }));
    expect(await findWikiPhoto("Belém Tower", get)).toMatchObject({ ok: true, photo: { license: "Public domain" } });
  });

  it("shows no photo without a named author", async () => {
    for (const artist of [null, "  ", "<span></span>"]) {
      const { get } = web(summary(), fileInfo({ artist }));
      expect(await findWikiPhoto("Belém Tower", get), String(artist)).toEqual({ ok: true, photo: null });
    }
  });

  it("shows no photo under a licence that isn't Creative Commons or public domain", async () => {
    for (const license of ["GFDL", "Fair use", "Copyrighted", ""]) {
      const { get } = web(summary(), fileInfo({ license }));
      expect(await findWikiPhoto("Belém Tower", get), license).toEqual({ ok: true, photo: null });
    }
  });

  it("shows no photo from outside Wikimedia Commons, and doesn't ask Commons about it", async () => {
    const local = "https://upload.wikimedia.org/wikipedia/en/6/65/Poster.jpg";
    for (const source of [local, `https://example.com/wikipedia/commons/6/65/${FILE}`, `http://upload.wikimedia.org/wikipedia/commons/6/65/${FILE}`]) {
      const { get, asked } = web(summary({ thumbnail: { source }, originalimage: { source } }));
      expect(await findWikiPhoto("Belém Tower", get), source).toEqual({ ok: true, photo: null });
      expect(asked).toHaveLength(1);
    }
    // Commons' own answer must keep the original on upload.wikimedia.org too.
    const { get } = web(summary(), fileInfo({ url: `https://example.com/wikipedia/commons/6/65/${FILE}` }));
    expect(await findWikiPhoto("Belém Tower", get)).toEqual({ ok: true, photo: null });
  });

  it("shows no photo when the thumbnail and the credited file differ", async () => {
    const other = "Lisbon_skyline.jpg";
    const { get, asked } = web(summary({ thumbnail: { source: rendition(330, other) } }));
    expect(await findWikiPhoto("Belém Tower", get)).toEqual({ ok: true, photo: null });
    expect(asked).toHaveLength(1);
    for (const answer of [fileInfo({ thumburl: rendition(500, other) }), fileInfo({ url: `https://upload.wikimedia.org/wikipedia/commons/1/1a/${other}` })]) {
      const commons = web(summary(), answer);
      expect(await findWikiPhoto("Belém Tower", commons.get)).toEqual({ ok: true, photo: null });
    }
  });

  it("takes a missing article or a disambiguation page as no photo, and a server error as a failed lookup", async () => {
    expect(await findWikiPhoto("Nowhere Tower", web(404).get)).toEqual({ ok: true, photo: null });
    expect(await findWikiPhoto("Mercury", web(summary({ type: "disambiguation" })).get)).toEqual({ ok: true, photo: null });
    expect(await findWikiPhoto("Belém Tower", web(503).get)).toEqual({ ok: false, error: "the server answered 503" });
    expect(await findWikiPhoto("Belém Tower", web(summary(), 500).get)).toEqual({ ok: false, error: "the server answered 500" });
  });
});

describe("WebCache", () => {
  function cacheAt(clock: { now: number }, maxBytes: number) {
    const db = new Database(":memory:");
    for (const statement of CACHE_MIGRATIONS) db.exec(statement);
    return new WebCache(() => db, maxBytes, () => clock.now);
  }

  it("serves entries, marks them expired after their ttl, and renews them", () => {
    const clock = { now: 1_000 };
    const cache = cacheAt(clock, 1_000_000);
    cache.put("a", Buffer.from("body"), '{"mime":"image/png"}', 500);
    expect(cache.get("a")).toMatchObject({ meta: '{"mime":"image/png"}', expired: false });
    clock.now = 1_500;
    expect(cache.get("a")?.expired).toBe(true);
    cache.renew("a", "{}", 500);
    expect(cache.get("a")).toMatchObject({ meta: "{}", expired: false });
    expect(cache.get("missing")).toBeNull();
  });

  it("evicts least recently used entries once over its size", () => {
    const clock = { now: 0 };
    // Each entry counts 1000 body bytes plus 256 bookkeeping: three fit, a fourth doesn't.
    const cache = cacheAt(clock, 4_000);
    for (const key of ["a", "b", "c"]) {
      clock.now += 1;
      cache.put(key, Buffer.alloc(1000), "", 10_000);
    }
    clock.now += 1;
    cache.get("a");
    clock.now += 1;
    cache.put("d", Buffer.alloc(1000), "", 10_000);
    expect(cache.get("b")).toBeNull();
    expect(cache.get("a")).not.toBeNull();
    expect(cache.get("d")).not.toBeNull();
    expect(cache.size()).toBeLessThanOrEqual(4_000 * 0.8);
  });
});

describe("WebCache statements and size", () => {
  function counted() {
    const db = new Database(":memory:");
    for (const statement of CACHE_MIGRATIONS) db.exec(statement);
    const clock = { now: 0 };
    const prepared: string[] = [];
    const sums: string[] = [];
    const original = db.prepare.bind(db);
    vi.spyOn(db, "prepare").mockImplementation(((sql: string) => {
      prepared.push(sql);
      const statement = original(sql);
      if (!sql.includes("SUM(")) return statement;
      const get = statement.get.bind(statement);
      statement.get = ((...args: unknown[]) => {
        sums.push(sql);
        return get(...args);
      }) as typeof statement.get;
      return statement;
    }) as never);
    return { db, cache: new WebCache(() => db, 1_000_000, () => clock.now), prepared, sums, clock };
  }

  it("prepares each statement once, however often it runs", () => {
    const { cache, prepared } = counted();
    for (let i = 0; i < 3; i++) {
      cache.put(`k${i}`, Buffer.from("x"), "", 100);
      cache.get(`k${i}`);
      cache.renew(`k${i}`, "{}", 100);
    }
    const first = prepared.length;
    for (let i = 0; i < 20; i++) {
      cache.put(`k${i % 3}`, Buffer.from("x"), "", 100);
      cache.get(`k${i % 3}`);
      cache.renew(`k${i % 3}`, "{}", 100);
      cache.size();
    }
    expect(prepared.length).toBe(first);
  });

  it("reads the total from the table once, not on every put", () => {
    const { cache, sums } = counted();
    for (let i = 0; i < 10; i++) cache.put(`k${i}`, Buffer.alloc(10), "", 100);
    expect(sums.length).toBe(1);
  });

  it("keeps the total right across replacing, evicting and a reopened table", () => {
    const { db, cache } = counted();
    cache.put("a", Buffer.alloc(100), "", 100);
    cache.put("a", Buffer.alloc(40), "", 100);
    expect(cache.size()).toBe(40 + 256);
    cache.put("b", Buffer.alloc(10), "mm", 100);
    expect(cache.size()).toBe(40 + 256 + 10 + 2 + 256);
    expect(new WebCache(() => db, 1_000_000).size()).toBe(cache.size());
  });

  it("keeps the total right after eviction", () => {
    const db = new Database(":memory:");
    for (const statement of CACHE_MIGRATIONS) db.exec(statement);
    let now = 0;
    const cache = new WebCache(() => db, 4_000, () => ++now);
    for (const key of ["a", "b", "c", "d", "e"]) cache.put(key, Buffer.alloc(1000), "", 10_000);
    const total = (db.prepare("SELECT SUM(bytes) AS t FROM web_cache").get() as { t: number }).t;
    expect(cache.size()).toBe(total);
    // Four puts pass the cap (5024 > 4000) and evict down to two rows; the fifth fits: 3 x 1256.
    expect(total).toBe(3_768);
  });

  it("recounts from the table after an eviction fails halfway", () => {
    const db = new Database(":memory:");
    for (const statement of CACHE_MIGRATIONS) db.exec(statement);
    let now = 0;
    const filler = new WebCache(() => db, 10_000_000, () => ++now);
    for (let i = 0; i < 160; i++) filler.put(`k${i}`, Buffer.alloc(1000), "", 10_000);
    // The same table under a cap of 100_000: the next put must drop about 100 rows, in two 64-row batches.
    const cache = new WebCache(() => db, 100_000, () => ++now);
    const transaction = db.transaction.bind(db);
    let batches = 0;
    vi.spyOn(db, "transaction").mockImplementation(((fn: () => void) => {
      const run = transaction(fn);
      return () => {
        if (++batches === 2) throw new Error("disk");
        return run();
      };
    }) as never);
    expect(() => cache.put("big", Buffer.alloc(1000), "", 10_000)).toThrow("disk");
    vi.restoreAllMocks();
    const total = (db.prepare("SELECT SUM(bytes) AS t FROM web_cache").get() as { t: number }).t;
    expect(cache.size()).toBe(total);
  });
});
