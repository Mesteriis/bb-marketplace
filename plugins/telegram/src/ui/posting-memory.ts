import type { PostingPermissions } from "../core/contract.ts";

/**
 * What the parts of the composer that depend on posting rights take of the column, what the field takes of
 * that, and the column's gap. Each part counts with its margins and one gap.
 */
export type ComposerSize = { block: number; field: number; gap: number };

export type RememberedPosting = { permissions: PostingPermissions; size?: ComposerSize };

export const canWrite = (permissions: PostingPermissions) =>
  permissions.text || permissions.photo || permissions.document || permissions.video === true;

/**
 * Posting rights as last answered for each chat, kept only while the page lives. They decide how the
 * composer looks while current rights are on their way, never whether anything may be sent. Telegram
 * grants them per chat, so a forum's topics have no entry of their own.
 */
export function createPostingMemory() {
  const chats = new Map<string, RememberedPosting>();
  let lastWritable: ComposerSize | undefined;
  return {
    recall: (id: string) => chats.get(id),
    remember(id: string, permissions: PostingPermissions) {
      chats.set(id, { permissions, size: chats.get(id)?.size });
    },
    forget(id: string) {
      chats.delete(id);
    },
    measure(id: string, size: ComposerSize) {
      const known = chats.get(id);
      if (!known || size.block <= 0) return;
      known.size = size;
      if (canWrite(known.permissions)) lastWritable = size;
    },
    /** The composer last seen in a chat that can be written to: what a first visit is likely to get. */
    lastWritable: () => lastWritable,
  };
}
