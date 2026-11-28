import { CommanderError } from "../../core/errors.ts";
import type { FileProvider } from "../../core/provider.ts";
import type { ArchiveProvider } from "./archive-provider.ts";

/**
 * What an agent sees of an open archive (S14b): never anything that needs a password. The owner's password belongs
 * to the owner's dialog, so an archive opened with it must not decrypt anything for a thread. An archive flagged
 * encrypted cannot be listed at all, and an encrypted entry cannot be statted, read or planned; the plain entries
 * of a mixed archive follow the usual rules.
 */
const needsPassword = () => new CommanderError("auth_failed", "The archive is encrypted: an agent cannot enter a password", false, "password_required");

export function agentArchiveView(inner: ArchiveProvider, encrypted: () => boolean): FileProvider {
  const guard = async (path: Parameters<ArchiveProvider["needsPassword"]>[0], signal: AbortSignal) => {
    if (await inner.needsPassword(path, signal)) throw needsPassword();
  };
  return {
    endpoint: inner.endpoint,
    capabilities: inner.capabilities,
    async list(path, opts, signal) {
      if (encrypted()) throw needsPassword();
      return inner.list(path, opts, signal);
    },
    async stat(path, signal) {
      await guard(path, signal);
      return inner.stat(path, signal);
    },
    async read(path, offset, length, expect, signal) {
      await guard(path, signal);
      return inner.read(path, offset, length, expect, signal);
    },
    async finishRead(path, expect, signal) {
      await guard(path, signal);
      return inner.finishRead(path, expect, signal);
    },
    openWrite: (...args) => inner.openWrite(...args),
    mkdir: (...args) => inner.mkdir(...args),
    rename: (...args) => inner.rename(...args),
    remove: (...args) => inner.remove(...args),
  };
}
