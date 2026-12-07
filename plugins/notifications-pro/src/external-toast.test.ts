import { beforeEach, describe, expect, it } from "vitest";
import {
  externalToastFor,
  resetExternalToastDedupe,
} from "./external-toast";

const event = {
  type: "recorded",
  item: {
    id: "taskboard:assigned:TB-1",
    source: "external",
    title: "Assigned: TB-1",
    body: "Write the report",
    targetKind: "task",
    targetId: "TB-1",
    sourceLabel: "Taskboard",
    href: "/plugins/taskboard/tasks/TB-1",
  },
  unreadCount: 3,
};

const on = { osEnabled: true, sourceEnabled: true };

describe("externalToastFor", () => {
  beforeEach(() => resetExternalToastDedupe());

  it("returns the toast for a recorded external item", () => {
    expect(externalToastFor(event, on)).toEqual({
      id: "taskboard:assigned:TB-1",
      title: "Assigned: TB-1",
      body: "Write the report",
      tag: "bb-notifications-pro:external:taskboard:assigned:TB-1",
      href: "/plugins/taskboard/tasks/TB-1",
      source: "external",
      targetKind: "task",
      targetId: "TB-1",
    });
  });

  it("shows the same id only once", () => {
    expect(externalToastFor(event, on)).not.toBeNull();
    expect(externalToastFor(event, on)).toBeNull();
  });

  it("ignores other event types", () => {
    expect(externalToastFor({ ...event, type: "dismiss" }, on)).toBeNull();
    expect(externalToastFor({ ...event, type: "mark-read" }, on)).toBeNull();
  });

  it("ignores items of the built-in sources", () => {
    for (const source of ["thread", "assigned_task"]) {
      expect(
        externalToastFor(
          { ...event, item: { ...event.item, source } },
          on,
        ),
      ).toBeNull();
    }
  });

  it("respects the desktop-notifications switch", () => {
    expect(
      externalToastFor(event, { osEnabled: false, sourceEnabled: true }),
    ).toBeNull();
  });

  it("respects the external-source switch", () => {
    expect(
      externalToastFor(event, { osEnabled: true, sourceEnabled: false }),
    ).toBeNull();
  });

  it("a switched-off toast does not consume the id", () => {
    expect(
      externalToastFor(event, { osEnabled: false, sourceEnabled: true }),
    ).toBeNull();
    expect(externalToastFor(event, on)).not.toBeNull();
  });

  it("drops an unsafe href but still shows the toast", () => {
    const toast = externalToastFor(
      { ...event, item: { ...event.item, href: "https://evil.example" } },
      on,
    );
    expect(toast).not.toBeNull();
    expect(toast?.href).toBeNull();
  });

  it("remembers a bounded number of ids", () => {
    expect(externalToastFor(event, on)).not.toBeNull();
    for (let i = 0; i < 600; i += 1) {
      externalToastFor(
        { ...event, item: { ...event.item, id: `other:${i}` } },
        on,
      );
    }
    // The oldest id was forgotten; the newest is still remembered.
    expect(externalToastFor(event, on)).not.toBeNull();
    expect(
      externalToastFor(
        { ...event, item: { ...event.item, id: "other:599" } },
        on,
      ),
    ).toBeNull();
  });

  it("tolerates a malformed payload", () => {
    expect(externalToastFor(null, on)).toBeNull();
    expect(externalToastFor({ type: "recorded" }, on)).toBeNull();
    expect(
      externalToastFor({ type: "recorded", item: { source: "external" } }, on),
    ).toBeNull();
  });
});
