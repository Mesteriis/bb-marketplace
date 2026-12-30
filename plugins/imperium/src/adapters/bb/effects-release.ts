// P3D-01d: наблюдатель результата `effects.release` — через него и только после фиксации (`ok`) снимается удержание. Тело
// должно нести идентификатор этого запуска: повтор старой команды после перезагрузки отдаёт сохранённый `ok` с чужим.
import type { EffectsReceiver } from "./imperium-start.ts";

export const effectsReleaseReceiver: EffectsReceiver = {
  operation: "effects.release",
  observe(result, release, { command, bootId }) {
    const sent = (command as { payload?: { boot_id?: unknown } | null } | null | undefined)?.payload?.boot_id;
    if (result.status === "ok" && sent === bootId) release();
  },
};
