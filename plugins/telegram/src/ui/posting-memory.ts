import type { PostingPermissions } from "../core/contract.ts";

export type RememberedPosting = { permissions: PostingPermissions };

export const canWrite = (permissions: PostingPermissions) =>
  permissions.text || permissions.photo || permissions.document || permissions.video === true;

/**
 * Posting rights as last answered for each chat, kept only while the page lives. They decide how the
 * composer looks while current rights are on their way, never whether anything may be sent. Telegram
 * grants them per chat, so a forum's topics have no entry of their own.
 */
export function createPostingMemory() {
  const chats = new Map<string, RememberedPosting>();
  return {
    recall: (id: string) => chats.get(id),
    remember(id: string, permissions: PostingPermissions) {
      chats.set(id, { permissions });
    },
    forget(id: string) {
      chats.delete(id);
    },
  };
}
