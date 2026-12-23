/**
 * The height the pinned bar took in each chat, kept only while the page lives and only as a number:
 * no message text. It holds the bar's place until the current pin is known, and nothing else.
 */
export function createPinnedMemory() {
  const heights = new Map<string, number>();
  return {
    recall: (id: string) => heights.get(id),
    remember(id: string, height: number) {
      if (height > 0) heights.set(id, height);
    },
    forget(id: string) {
      heights.delete(id);
    },
  };
}

export type PinnedMemory = ReturnType<typeof createPinnedMemory>;
