import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendNotification = vi.fn(async () => undefined);
vi.mock("web-push", () => ({
  default: {
    generateVAPIDKeys: () => ({ publicKey: "pub", privateKey: "priv" }),
    sendNotification: (...args: unknown[]) =>
      (sendNotification as (...a: unknown[]) => Promise<void>)(...args),
  },
}));

import plugin, { rpcContract } from "../server";

type Handlers = Record<string, (input: any) => Promise<any>>;

type Harness = {
  handlers: Handlers;
  published: Array<{ channel: string; event: any }>;
  db: Database.Database;
  setSettings: (values: Record<string, unknown>) => void;
};

/** The four statements the plugin shipped before notification_external. */
const SHIPPED_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY NOT NULL,
      source TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      target_kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      read_at INTEGER,
      dismissed_at INTEGER
    )`,
  `CREATE INDEX IF NOT EXISTS notifications_created_at_idx
      ON notifications (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS notifications_unread_idx
      ON notifications (read_at, dismissed_at)`,
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
];

/** Same contract as bb.storage.migrate: the index is the id, append-only. */
function migrateLikeBb(db: Database.Database, statements: string[]): void {
  db.exec(`CREATE TABLE IF NOT EXISTS _bb_migrations (id INTEGER PRIMARY KEY)`);
  const applied = new Set(
    (db.prepare(`SELECT id FROM _bb_migrations`).all() as { id: number }[]).map(
      (r) => r.id,
    ),
  );
  statements.forEach((statement, id) => {
    if (applied.has(id)) return;
    db.exec(statement);
    db.prepare(`INSERT INTO _bb_migrations (id) VALUES (?)`).run(id);
  });
}

/** A database that an older build of the plugin already migrated. */
function installedDatabase(): Database.Database {
  const db = new Database(":memory:");
  migrateLikeBb(db, SHIPPED_STATEMENTS);
  return db;
}

async function boot(
  options: { db?: Database.Database } = {},
): Promise<Harness> {
  const db = options.db ?? new Database(":memory:");
  const published: Harness["published"] = [];
  const kv = new Map<string, unknown>();
  let values: Record<string, unknown> = {};
  let handlers: Handlers = {};
  const bb: any = {
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    settings: {
      define: () => ({
        get: async () => ({
          osNotifications: true,
          appBadge: true,
          sourceThreads: true,
          sourceAssignedTasks: true,
          webPush: false,
          mutedLabels: "",
          ...values,
        }),
      }),
    },
    storage: {
      database: () => db,
      migrate: migrateLikeBb,
      kv: {
        get: async (k: string) => kv.get(k),
        set: async (k: string, v: unknown) => {
          kv.set(k, v);
        },
      },
    },
    rpc: {
      register: (_contract: unknown, h: Handlers) => {
        handlers = h;
      },
    },
    realtime: {
      publish: (channel: string, event: unknown) => {
        published.push({ channel, event });
      },
    },
    http: { route: vi.fn() },
    sdk: {
      plugins: {
        callRpc: async () => {
          throw new Error("labels-pro unavailable");
        },
      },
    },
    server: {},
    onDispose: vi.fn(),
  };
  await plugin(bb);
  return {
    handlers,
    published,
    db,
    setSettings: (v) => {
      values = v;
    },
  };
}

const legacy = {
  id: "asg:NP-1",
  source: "assigned_task" as const,
  title: "Assigned to you · NP-1",
  body: "Do it",
  targetKind: "task" as const,
  targetId: "NP-1",
};

describe("record: upgrade of an installed plugin", () => {
  it("creates notification_external on a database migrated by the old build", async () => {
    const db = installedDatabase();
    db.prepare(
      `INSERT INTO notifications
        (id, source, title, body, target_kind, target_id, created_at, read_at, dismissed_at)
       VALUES ('old1', 'thread', 'Old', 'row', 'thread', 'thr_1', 5, NULL, NULL)`,
    ).run();
    const h = await boot({ db });

    const listed = await h.handlers.list({ includeDismissed: false, limit: 50 });
    expect(listed.items.map((i: any) => i.id)).toEqual(["old1"]);
    expect("href" in listed.items[0]).toBe(false);

    const out = await h.handlers.record({
      id: "ext1",
      source: "external",
      title: "New",
      body: "",
      targetKind: "task",
      targetId: "TB-1",
      href: "/plugins/taskboard/tasks/TB-1",
    });
    expect(out.item.href).toBe("/plugins/taskboard/tasks/TB-1");
    const again = await h.handlers.record({
      id: "ext1",
      source: "external",
      title: "New",
      body: "",
      targetKind: "task",
      targetId: "TB-1",
    });
    expect(again.created).toBe(false);
    expect(again.item.href).toBe("/plugins/taskboard/tasks/TB-1");
    await h.handlers.dismiss({ id: "ext1" });
    expect(await h.handlers.clearDismissed(null)).toEqual({ removed: 1 });
    expect(
      h.db.prepare(`SELECT COUNT(*) AS c FROM notification_external`).get(),
    ).toEqual({ c: 0 });
    h.db.close();
  });

  it("keeps the shipped statements first and in order", async () => {
    const h = await boot();
    const ids = (
      h.db.prepare(`SELECT id FROM _bb_migrations ORDER BY id`).all() as {
        id: number;
      }[]
    ).map((r) => r.id);
    expect(ids.slice(0, 4)).toEqual([0, 1, 2, 3]);
    expect(ids.length).toBeGreaterThan(4);
    h.db.close();
  });
});

describe("record: backward compatibility", () => {
  let h: Harness;
  beforeEach(async () => {
    sendNotification.mockClear();
    h = await boot();
  });
  afterEach(() => h.db.close());

  it("keeps the exact old row shape for a legacy call", async () => {
    const out = await h.handlers.record(legacy);
    expect(out.created).toBe(true);
    expect(Object.keys(out.item).sort()).toEqual(
      [
        "body",
        "createdAt",
        "dismissedAt",
        "id",
        "readAt",
        "source",
        "targetId",
        "targetKind",
        "title",
      ].sort(),
    );
    const listed = await h.handlers.list({
      includeDismissed: false,
      limit: 50,
    });
    expect(Object.keys(listed.items[0]).sort()).toEqual(
      Object.keys(out.item).sort(),
    );
  });

  it("does not touch the text of the built-in sources", async () => {
    const raw = { ...legacy, id: "t1", title: "<b>x</b>  y", body: "a\n\nb" };
    const out = await h.handlers.record(raw);
    expect(out.item.title).toBe("<b>x</b>  y");
    expect(out.item.body).toBe("a\n\nb");
  });

  it("still accepts the old inputs and old source values in the schema", () => {
    expect(rpcContract.record.input.safeParse(legacy).success).toBe(true);
    expect(
      rpcContract.record.input.safeParse({ ...legacy, source: "thread" })
        .success,
    ).toBe(true);
    expect(
      rpcContract.record.input.safeParse({ ...legacy, source: "bogus" })
        .success,
    ).toBe(false);
    expect(
      rpcContract.record.input.safeParse({ ...legacy, extra: 1 }).success,
    ).toBe(false);
  });

  it("an old row without extra data lists without new keys", async () => {
    await h.handlers.record(legacy);
    h.db.exec("DELETE FROM notification_external");
    const listed = await h.handlers.list({
      includeDismissed: false,
      limit: 50,
    });
    expect("href" in listed.items[0]).toBe(false);
    expect("sourceLabel" in listed.items[0]).toBe(false);
  });
});

describe("record: source external", () => {
  let h: Harness;
  beforeEach(async () => {
    sendNotification.mockClear();
    h = await boot();
  });
  afterEach(() => h.db.close());

  const ext = {
    id: "taskboard:assigned:TB-1",
    source: "external" as const,
    sourceLabel: "Taskboard",
    title: "Assigned: TB-1",
    body: "Write the report",
    targetKind: "task" as const,
    targetId: "TB-1",
    href: "/plugins/taskboard/tasks/TB-1",
  };

  it("stores, lists and publishes the label and href", async () => {
    const out = await h.handlers.record(ext);
    expect(out.created).toBe(true);
    expect(out.item.source).toBe("external");
    expect(out.item.sourceLabel).toBe("Taskboard");
    expect(out.item.href).toBe("/plugins/taskboard/tasks/TB-1");

    const listed = await h.handlers.list({
      includeDismissed: false,
      limit: 50,
    });
    expect(listed.items[0].sourceLabel).toBe("Taskboard");
    expect(listed.items[0].href).toBe("/plugins/taskboard/tasks/TB-1");

    const recorded = h.published.filter((p) => p.event.type === "recorded");
    expect(recorded).toHaveLength(1);
    expect(recorded[0].channel).toBe("notifications");
    expect(recorded[0].event.item.href).toBe("/plugins/taskboard/tasks/TB-1");
    expect(recorded[0].event.item.source).toBe("external");
    expect(recorded[0].event.unreadCount).toBe(1);
  });

  it("works without href and sourceLabel", async () => {
    const { href: _h, sourceLabel: _l, ...bare } = ext;
    const out = await h.handlers.record(bare);
    expect(out.created).toBe(true);
    expect("href" in out.item).toBe(false);
    expect("sourceLabel" in out.item).toBe(false);
  });

  it("sanitises and truncates foreign title, body and label", async () => {
    const out = await h.handlers.record({
      ...ext,
      id: "x1",
      sourceLabel: "  <i>Task</i>board\u0000" + "!".repeat(100),
      title: "<img src=x onerror=alert(1)>Hi\n" + "t".repeat(300),
      body: "<script>x</script>line1\nline2 " + "b".repeat(900),
    });
    expect(out.item.title.startsWith("Hi t")).toBe(true);
    expect(out.item.title.length).toBe(120);
    expect(out.item.title).not.toContain("<");
    expect(out.item.body.startsWith("xline1 line2 b")).toBe(true);
    expect(out.item.body.length).toBe(500);
    expect(out.item.body).not.toContain("<");
    expect(out.item.sourceLabel?.startsWith("Taskboard!")).toBe(true);
    expect(out.item.sourceLabel?.length).toBe(40);
  });

  it("rejects a title that is empty after cleaning", async () => {
    await expect(
      h.handlers.record({ ...ext, id: "x2", title: " <b></b>\u0000 " }),
    ).rejects.toThrow();
    const listed = await h.handlers.list({
      includeDismissed: true,
      limit: 50,
    });
    expect(listed.items).toHaveLength(0);
  });

  it("a blank label is stored as no label", async () => {
    const out = await h.handlers.record({
      ...ext,
      id: "x3",
      sourceLabel: "  <b></b> ",
    });
    expect("sourceLabel" in out.item).toBe(false);
  });

  it.each([
    "https://evil.example/plugins/x",
    "//evil.example/plugins/x",
    "/threads/thr_1",
    "javascript:alert(1)",
    "/plugins/x\ny",
    "/plugins/../threads/t",
    "",
  ])("the schema rejects href %j", (href) => {
    expect(
      rpcContract.record.input.safeParse({ ...ext, href }).success,
    ).toBe(false);
  });

  it("the schema accepts source external and a plugin href", () => {
    expect(rpcContract.record.input.safeParse(ext).success).toBe(true);
  });

  it("a repeated id returns created:false with the stored item and no second event", async () => {
    await h.handlers.record(ext);
    const again = await h.handlers.record({ ...ext, title: "Changed" });
    expect(again.created).toBe(false);
    expect(again.item.title).toBe("Assigned: TB-1");
    expect(again.item.href).toBe("/plugins/taskboard/tasks/TB-1");
    expect(
      h.published.filter((p) => p.event.type === "recorded"),
    ).toHaveLength(1);
  });

  it("rejects href and sourceLabel on the built-in sources", async () => {
    await expect(
      h.handlers.record({ ...legacy, id: "y1", href: "/plugins/x/y" }),
    ).rejects.toThrow();
    await expect(
      h.handlers.record({ ...legacy, id: "y2", sourceLabel: "Other" }),
    ).rejects.toThrow();
    const listed = await h.handlers.list({
      includeDismissed: true,
      limit: 50,
    });
    expect(listed.items).toHaveLength(0);
  });

  it("sends no Web Push for external records when sourceExternal is off", async () => {
    h.setSettings({ webPush: true, sourceExternal: false });
    h.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at, updated_at)
         VALUES ('https://push.example/1', 'k', 'a', 1, 1)`,
      )
      .run();
    const out = await h.handlers.record(ext);
    expect(out.created).toBe(true);
    // The record is still logged in the center.
    const listed = await h.handlers.list({ includeDismissed: false, limit: 50 });
    expect(listed.items).toHaveLength(1);
    // A built-in source on the same settings still pushes.
    await h.handlers.record(legacy);
    await vi.waitFor(() => expect(sendNotification).toHaveBeenCalledTimes(1));
    const sent = JSON.parse(
      (sendNotification.mock.calls[0] as unknown as [unknown, string])[1],
    );
    expect(sent.notificationId).toBe("asg:NP-1");
  });

  it("keeps the label and href in the reply for a muted-label thread target", async () => {
    // labels-pro is unavailable in this harness, so nothing is muted: the
    // reply for an external thread record carries the extras too.
    const out = await h.handlers.record({
      ...ext,
      id: "z1",
      targetKind: "thread",
      targetId: "thr_9",
    });
    expect(out.item.sourceLabel).toBe("Taskboard");
    expect(out.item.href).toBe("/plugins/taskboard/tasks/TB-1");
  });

  it("uses href in Web Push when set, the old route otherwise", async () => {
    h.setSettings({ webPush: true });
    h.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at, updated_at)
         VALUES ('https://push.example/1', 'k', 'a', 1, 1)`,
      )
      .run();

    await h.handlers.record(ext);
    await vi.waitFor(() => expect(sendNotification).toHaveBeenCalledTimes(1));
    const first = JSON.parse(
      (sendNotification.mock.calls[0] as unknown as [unknown, string])[1],
    );
    expect(first.href).toBe("/plugins/taskboard/tasks/TB-1");

    const { href: _h, ...noHref } = ext;
    await h.handlers.record({ ...noHref, id: "x4" });
    await vi.waitFor(() => expect(sendNotification).toHaveBeenCalledTimes(2));
    const second = JSON.parse(
      (sendNotification.mock.calls[1] as unknown as [unknown, string])[1],
    );
    expect(second.href).toBe("/plugins/tasks/tasks/task/TB-1");
  });
});
