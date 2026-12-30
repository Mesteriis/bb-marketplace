import { lastSeatTurns, type PipelineSeat, type SeatTurn } from "../../storage/pipeline-seats.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";

export interface LaunchOffer {
  readonly runId: string;
  readonly taskId: string;
  readonly seat: PipelineSeat;
  readonly background?: boolean;
  readonly startedAt: number;
  launch(): Promise<boolean | void>;
}

export interface LaunchSweep {
  offer(value: LaunchOffer): void;
  after(finish: () => Promise<void>): void;
}

interface Claim {
  readonly index: number;
  readonly runId: string;
  readonly declined: boolean;
  readonly background: boolean;
  readonly startedAt: number;
  readonly last: SeatTurn | undefined;
}

const priority = (a: Claim, b: Claim): number => Number(a.background) - Number(b.background)
  || Number(a.declined) - Number(b.declined)
  || (a.last?.[0] ?? -1) - (b.last?.[0] ?? -1)
  || a.startedAt - b.startedAt
  || Number(a.runId > b.runId) - Number(a.runId < b.runId);

/** Обычный пуск сам проверяет предел. После каждого решения читаем фактически занятые места, включая выдачу через outbox. */
export function launchSweep(uow: UnitOfWork, stopped: () => boolean, report: (error: unknown) => void = () => undefined,
  ordered: (runId: string, work: () => Promise<void>) => Promise<void> = (_runId, work) => work()) {
  const offers: LaunchOffer[] = [];
  const endings: (() => Promise<void>)[] = [];
  const declined = { author: new Set<string>(), review: new Set<string>() };
  const next = (seat: PipelineSeat) => uow.read(reader => {
    const claims = new Map<string, Claim>();
    const runIds = [...new Set(offers.filter(offer => offer.seat === seat).map(offer => offer.runId))];
    const turns = lastSeatTurns(reader, runIds);
    for (const [index, offer] of offers.entries()) {
      if (offer.seat !== seat || claims.has(offer.runId)) continue;
      claims.set(offer.runId, { index, runId: offer.runId, startedAt: offer.startedAt, declined: declined[seat].has(offer.runId),
        background: offer.background === true, last: turns.get(offer.runId)?.[seat] });
    }
    return [...claims.values()].sort(priority)[0]!.index;
  });
  return {
    offer: (value: LaunchOffer) => void offers.push(value),
    after: (finish: () => Promise<void>) => void endings.push(finish),
    async drain() {
      while (offers.length > 0 && !stopped()) {
        const seat = offers[0]!.seat;
        const chosen = offers.splice(next(seat), 1)[0]!;
        let launched = false;
        await ordered(chosen.runId, async () => { launched = (await chosen.launch()) !== false; }).catch(report);
        if (!launched) declined[seat].add(chosen.runId);
      }
      for (const finish of endings) {
        if (stopped()) return;
        await finish().catch(report);
      }
    },
  };
}
