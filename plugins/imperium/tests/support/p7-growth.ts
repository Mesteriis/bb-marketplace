// Проверка РОСТА времени работы для тестов P7 (README §2.5б, D338): машина под нагрузкой замедляет всё разом,
// поэтому сравниваются не миллисекунды, а рост. Меряется процессорное время процесса (ожидание в очереди
// планировщика в него не входит), на каждый размер берётся лучший из повторов. Линейный код даёт на удвоение входа
// ×2, квадратичный ×4; бюджет по умолчанию — ×3 на удвоение.
import { expect } from "vitest";

/** Единственный абсолютный предел теста — страховка от зависания. */
export const HANG_MS = 120_000;

const SIZES: readonly number[] = [65_536, 131_072, 262_144, 524_288];
const PER_DOUBLING = 3;
// Ниже этого замер состоит из шума (сборка мусора, прогрев), а не из работы.
const NOISE_MS = 10;
const REPEATS = 5;

export interface GrowthOptions {
  /** Размеры входа; каждый следующий вдвое больше предыдущего. */
  sizes?: readonly number[];
  /** Во сколько раз время вправе вырасти при удвоении входа. */
  perDoubling?: number;
}

/** Вход из повторов `unit` ровно в `size` знаков. */
export const filled = (unit: string, size: number): string => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);

function cpuMs(run: () => void): number {
  const before = process.cpuUsage();
  run();
  const spent = process.cpuUsage(before);
  return (spent.user + spent.system) / 1000;
}

// Лучший замер; повторяется, только пока не уложился в `enough`.
function fastest(run: () => void, enough: number): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < REPEATS && best > enough; i++) best = Math.min(best, cpuMs(run));
  return best;
}

/** `prepare(size)` готовит вход вне замера и возвращает измеряемое действие. */
export function expectLinearGrowth(prepare: (size: number) => () => void, options: GrowthOptions = {}): void {
  const { sizes = SIZES, perDoubling = PER_DOUBLING } = options;
  const [base, ...larger] = sizes;
  const first = prepare(base as number);
  first();
  let budget = Math.max(fastest(first, 0), NOISE_MS);
  for (const size of larger) {
    budget *= perDoubling;
    expect(fastest(prepare(size), budget), `${size} знаков: рост быстрее линейного`).toBeLessThanOrEqual(budget);
  }
}
