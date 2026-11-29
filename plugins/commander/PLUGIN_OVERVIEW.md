Makosh Commander is an experimental two-pane file manager for BB. It works
with files on every connected BB host, on SFTP servers reached through
Remote Hub, where your SSH profiles and secrets stay, and on S3-compatible,
SMB, FTP/FTPS and WebDAV storage through connection profiles you keep in
Commander, with the secret in Credential Vault.

## What you get

- Two panes with tabs, keyboard control (F3 view, F4 edit, F5 copy, F6
  move, F7 directory, F8 delete) and a virtual list that shows a large
  directory's first page at once.
- Plans before changes: copy, move, delete, rename and directory creation
  show a plan you confirm. Jobs run in a queue that survives a reload or a
  BB restart, asks you about conflicts, and can retry unfinished items.
- Compare directories by size and time or by SHA-256, and compute a file's
  SHA-256.
- Sync two directories left to right, right to left or both ways. Newer
  files on the target are kept; deletions are a separate plan you confirm.
- Search by name, mask, a safe regex subset, metadata or content.
- Batch rename by template and counter or by find and replace.
- View text, hex and images (F3). Edit a file (F4) and write it back; a
  file changed meanwhile is a conflict you can resolve by saving beside it.
- Open ZIP and TAR archives as a panel and extract them, including
  encrypted ZIP with a password you enter. Create a ZIP or TAR from files
  and directories; it is built privately on the server and published under
  its name in one step, so a half-written archive never appears.
- SFTP through Remote Hub: you grant Commander read or write access per
  profile in Remote Hub. Remote reads that cost a lot ask you to confirm
  the size first.
- S3-compatible storage: directories are key prefixes. You enter the access
  key and secret, pin a self-signed certificate if needed, and run "Check connection": it writes one trial
  object, shows its name first, and removes it. Writes are offered only
  when that check proved the server honours conditional writes, or when you
  accept a check window yourself. Large files go up in parts and are verified
  by SHA-256. S3 has no rename: a batch rename is refused, a move is a copy and
  then a removal of the source. The "Capability matrix" shows what is allowed
  and why.
- SMB 3 (signed): writes after a passed check, replace only with your
  check-window consent. FTP/FTPS (certificate pinned on both channels):
  writes only with that consent. See docs/security.md.
- WebDAV: writes are atomic only after a passed probe of the server;
  otherwise only with your check-window consent. Directories are never deleted.
- A thread tab, a `bb makosh-commander` CLI (endpoints, ls, plan, pack,
  extract, run, jobs, cancel) and agent tools. An agent works only within
  the paths and rights you grant to its thread and sees text or hex rather
  than images. It opens an archive only with read access to it (never an
  encrypted one), extracts only into a directory it may write, and sees
  refused archive entries as a code and a count, never as names.

## Limits

- S3: keys that no path can name (`a//b`, `./c`, `../d`) show as one read-only
  entry per prefix and are never removed with their folder. Removal of an
  object, and creation on a server without conditional writes, have a check
  window: a concurrent change between the check and the action can be lost.
  A connection cut during an upload can leave an unfinished multipart upload
  that Commander cannot find after a restart; set a bucket rule
  `AbortIncompleteMultipartUpload`.

- Experimental. The archive helper ships for macOS on Apple silicon only.
- SMB is verified only against Samba 4.17 in Docker (SMB 3 with mandatory signing and required encryption). A Windows server or a NAS has not been tried and is not covered by the release checks.
- The release is not verified against the owner's real S3 or NAS storage, and SFTP has not run against a Docker sshd in 2b; see `docs/stage-2b-acceptance.md`, "Не проверено".
- Symbolic links are listed, never followed when writing.
- Case is proven per directory; unproven means collision. An offline BB host: jobs wait.
- A copy to a BB host keeps the source's modification time; a copy to SFTP does not, so a sync of such a pair says "unknown".
- An archive that expands more than 100 times is refused once it passes 16 MiB.
