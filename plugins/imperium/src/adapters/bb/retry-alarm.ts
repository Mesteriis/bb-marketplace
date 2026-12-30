// Один отложенный такт — к самому раннему из названных сроков повтора. Опроса нет: нет срока — нет и таймера.
export function retryAlarm(ring: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let at: number | undefined;
  let stopped = false;
  return {
    /** Позвонить через `ms`; уже назначенный более ранний срок остаётся. */
    in(ms: number): void {
      if (stopped) return;
      const delay = Math.min(ms, 2_147_483_647);
      const when = Date.now() + delay;
      if (at !== undefined && at <= when) return;
      clearTimeout(timer);
      at = when;
      timer = setTimeout(() => {
        at = undefined;
        ring();
      }, delay);
    },
    stop(): void {
      stopped = true;
      clearTimeout(timer);
      at = undefined;
    },
  };
}
