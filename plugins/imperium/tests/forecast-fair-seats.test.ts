import { expect, it } from "vitest";
import { createPipelineForecastCore } from "../src/composition/pipeline-forecast-core.ts";
import { launchSweep } from "../src/core/orchestration/pipeline/fair-seats.ts";
import { PipelineForecastOutput, type PipelineForecastCard } from "../src/core/ports/pipeline-forecast.ts";
import { forecastWorld } from "./support/pipeline-forecast-world.ts";

type Job = { id: string; campaign: string; order: number; duration: number };
type Start = { id: string; at: number };
const campaigns = [{ id: "c1", started_ms: "1" }, { id: "c2", started_ms: "2" }];

async function actual(jobs: readonly Job[]): Promise<Start[]> {
  const { st, uow } = forecastWorld();
  try {
    st.port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c2','p1','Соседняя','active',1,1,'seed')");
    for (const { id, campaign } of jobs) {
      st.port.run("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES (?,?,'p1',?,'ready','runnable',1,1,'seed')",
        [id, campaign, id]);
      st.port.run("INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,plan_key,round,created_at,updated_at,created_by) VALUES (?,?,'build','work',?,1,1,1,'seed')",
        [id, campaign, id]);
    }
    let now = 3;
    const pending = new Map(jobs.map(job => [job.id, job]));
    const starts: Start[] = [];
    while (pending.size > 0) {
      const sweep = launchSweep(uow, () => false, error => { throw error; });
      let issued = false;
      for (const job of pending.values()) sweep.offer({ runId: job.campaign, taskId: job.id, seat: "author",
        startedAt: job.campaign === "c1" ? 1 : 2, launch: async () => {
          if (issued) return;
          issued = true;
          starts.push({ id: job.id, at: now });
          st.port.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,host_id,thread_id,
            fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by)
            VALUES (?,?,'as1',1,'n1','h1',?,1,1,'finished',?,?,'seed')`, [job.id, job.id, job.id, now, now]);
          pending.delete(job.id);
          now += job.duration;
        } });
      await sweep.drain();
      expect(issued).toBe(true);
    }
    return starts;
  } finally { st.close(); }
}

function card(job: Job, focus: string): PipelineForecastCard {
  const length = String(job.duration);
  return { id: job.id, campaign: job.campaign, stage_key: "build", plan_order: job.order, created_ms: "2", after: [],
    visible: job.campaign === focus, required: job.campaign === focus,
    steps: [{ key: "author", role: "author", needs: ["authors"], state: "ready", spent_ms: "0",
      estimate: { kind: "triangle", triangle_ms: [length, length, length], hard: true } }] };
}

/** Независимый эталон: двигаем часы к первому освобождению, в открытое место берём голову старейшей очереди. */
function reference(jobs: readonly Job[], capacity: number): Start[] {
  const pending = campaigns.map(({ id }) => jobs.filter(job => job.campaign === id));
  const last = [-1, -1];
  const ends = Array.from({ length: capacity }, () => 3);
  const starts: Start[] = [];
  while (pending[0]!.length || pending[1]!.length) {
    const now = Math.min(...ends);
    const first = pending[0]!.length > 0 && (pending[1]!.length === 0 || last[0]! <= last[1]!) ? 0 : 1;
    const job = pending[first]!.shift()!;
    starts.push({ id: job.id, at: now });
    last[first] = now;
    ends[ends.indexOf(now)] = now + job.duration;
  }
  return starts;
}

it.each([2, 3])("прогноз совпадает с независимой моделью на случайных парах, мест %i", async capacity => {
  let state = 518;
  const random = (limit: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state >>> 16) % limit;
  };
  let dispose: () => void = () => undefined;
  const schedule = createPipelineForecastCore({ onDispose: fn => { dispose = () => { void fn(); }; } });
  let mismatches = 0;
  try {
    for (let pair = 0; pair < 40; pair++) {
      const jobs = campaigns.flatMap(({ id }) => Array.from({ length: 1 + random(5) }, (_, order) =>
        ({ id: `${id}-${order}`, campaign: id, order, duration: 1 + random(300) })));
      const forecast: Start[] = [];
      for (const { id } of campaigns) {
        const cards = jobs.map(job => card(job, id));
        const output = PipelineForecastOutput.parse(await schedule({ v: 1, as_of_ms: "3", horizon_ms: "10000", campaigns,
          focus_campaign: id, cards, pools: [{ id: "authors", capacity, held_until_ms: [] }],
          explain_cards: cards.filter(card => card.visible).map(card => card.id) }));
        for (const { card_id, forecast: { p50 } } of output.cards) {
          const own = p50.status === "value" ? p50.path?.find(link => link.card_id === card_id) : undefined;
          if (own) forecast.push({ id: card_id, at: Number(own.start_ms) });
        }
      }
      const byId = (a: Start, b: Start) => a.id.localeCompare(b.id);
      if (JSON.stringify(reference(jobs, capacity).sort(byId)) !== JSON.stringify(forecast.sort(byId))) mismatches++;
    }
  } finally { dispose(); }
  expect(mismatches).toBe(0);
});

it("случайные пары заявок: порядок выдачи и старты совпадают с прогнозом", async () => {
  let state = 518;
  const random = (limit: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state >>> 16) % limit;
  };
  let dispose: () => void = () => undefined;
  const schedule = createPipelineForecastCore({ onDispose: fn => { dispose = () => { void fn(); }; } });
  let mismatches = 0;
  try {
    for (let pair = 0; pair < 24; pair++) {
      const jobs = campaigns.flatMap(({ id }) => Array.from({ length: 1 + random(5) }, (_, order) =>
        ({ id: `${id}-${order}`, campaign: id, order, duration: 1 + random(300) })));
      const started = await actual(jobs);
      const forecast: Start[] = [];
      for (const { id } of campaigns) {
        const cards = jobs.map(job => card(job, id));
        const output = PipelineForecastOutput.parse(await schedule({ v: 1, as_of_ms: "3", horizon_ms: "10000", campaigns,
          focus_campaign: id, cards, pools: [{ id: "authors", capacity: 1, held_until_ms: [] }],
          explain_cards: cards.filter(card => card.visible).map(card => card.id) }));
        for (const { card_id, forecast: { p50 } } of output.cards) {
          const own = p50.status === "value" ? p50.path?.find(link => link.card_id === card_id) : undefined;
          if (own) forecast.push({ id: card_id, at: Number(own.start_ms) });
        }
      }
      if (JSON.stringify(started) !== JSON.stringify(forecast.sort((a, b) => a.at - b.at))) mismatches++;
    }
  } finally { dispose(); }
  expect(mismatches).toBe(0);
});
