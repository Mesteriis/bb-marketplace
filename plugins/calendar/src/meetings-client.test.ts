import { describe, expect, it, vi } from "vitest";
import { createMeetingsClient } from "./meetings-client.js";

describe("meetings client", () => {
  it("lists meeting facts without requesting transcript content", async () => {
    const call = vi.fn(async ({ method }: { method: string }) => method === "meetings.list" ? { meetings: [{ id: "m1", title: "Planning", status: "done", createdAt: 1, startedAt: null, recordingStartedAt: null, endedAt: null, durationSec: 0, calendarEventKey: null }], nextBefore: null } : {});
    const client = createMeetingsClient(call as never);
    expect(await client.list()).toMatchObject([{ id: "m1", title: "Planning" }]);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]?.[0]).toMatchObject({ pluginId: "meetings", method: "meetings.list" });
  });

  it("loads transcript only on demand and pages safely", async () => {
    let count = 0;
    const call = vi.fn(async ({ method, input }: { method: string; input: { afterId?: number } }) => {
      if (method === "meetings.segments") {
        count++;
        return count === 1
          ? { segments: Array.from({ length: 5000 }, (_, id) => ({ id, start: id, end: id + 1, speakerKey: "spk:1", speaker: "A", source: "acoustic", text: "line" })), final: true, lastId: 4999, total: 5001 }
          : { segments: [{ id: 5000, start: 5000, end: 5001, speakerKey: "spk:1", speaker: "A", source: "acoustic", text: "last" }], final: true, lastId: 5000, total: 5001 };
      }
      return { meetings: [], nextBefore: null };
    });
    const client = createMeetingsClient(call as never);
    expect(call).not.toHaveBeenCalled();
    const transcript = await client.transcript("m1");
    expect(transcript).toHaveLength(5001);
    expect(call.mock.calls.map(([arg]) => arg)).toMatchObject([
      { method: "meetings.segments", input: { id: "m1", afterId: -1 } },
      { method: "meetings.segments", input: { id: "m1", afterId: 4999 } },
    ]);
  });
});

it("передаёт состояние расшифровки из meetings.get", async () => {
  const call = async () => ({meeting:{id:"m",title:"test",status:"done",createdAt:1,startedAt:null,recordingStartedAt:null,endedAt:2,durationSec:0,calendarEventKey:null,participants:[],summaryMd:null,speakerNames:{},maxDurationMinutes:60,transcriptStatus:"finalizing",transcriptProgress:0.4,transcriptError:null}});
  expect(await createMeetingsClient(call as never).transcriptState("m")).toEqual({state:"preparing",progress:0.4,error:null});
});

it.each([
  ["none", "unavailable"], ["live", "preparing"], ["finalizing", "preparing"], ["done", "ready"], ["failed", "error"],
] as const)("передаёт состояние %s как %s", async (transcriptStatus, state) => {
  const call = async () => ({meeting:{id:"m",title:"test",status:"done",createdAt:1,startedAt:null,recordingStartedAt:null,endedAt:2,durationSec:0,calendarEventKey:null,participants:[],summaryMd:null,speakerNames:{},maxDurationMinutes:60,transcriptStatus,transcriptProgress:null,transcriptError:transcriptStatus === "failed" ? "failed" : null}});
  expect(await createMeetingsClient(call as never).transcriptState("m")).toEqual({state,progress:null,error:transcriptStatus === "failed" ? "failed" : null});
});
