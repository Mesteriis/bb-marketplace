Makosh Commander is an experimental two-pane file manager for BB. It works
with files on every connected BB host, on SFTP servers reached through
Remote Hub, where your SSH profiles and secrets stay, and on S3-compatible
storage (MinIO, Garage and the like) through connection profiles you keep in
Commander, with the secret in Credential Vault.

## What you get

- Two panes with tabs, keyboard control (F3 view, F4 edit, F5 copy, F6
  move, F7 directory, F8 delete) and a virtual list that shows the first
  page of a large directory at once and keeps the cursor while the rest
  loads.
- Plans before changes: copy, move, delete, rename and directory creation
  show a plan you confirm. Jobs run in a queue that survives a reload or a
  BB restart, asks you about conflicts, and can retry unfinished items.
- Compare directories by size and time or by SHA-256, and compute a file's
  SHA-256.
- Sync two directories left to right, right to left or both ways. Newer
  files on the target are kept; deletions are a separate plan you confirm
  on its own.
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
  key and secret in the profile, pin a self-signed certificate by its
  SHA-256 if you need to, and run "Check connection": it writes one trial
  object, shows its exact name first, and removes it. Writes are offered only
  when that check proved the server honours conditional writes, or when you
  accept a check window yourself. Large files go up in parts and are verified
  by SHA-256. S3 has no rename: a batch rename is refused, a move is a copy and
  then a removal of the source. The "Capability matrix" of a profile shows what
  is allowed and why.
- SMB shares (SMB 3 only, signed): the client is a separate helper program. You enter the login, domain and password in the profile and run "Check connection", which writes trial files, shows their exact names first and removes them; writes are offered only when that check proved that creating without replacement is refused by the server and that replacing works. Encryption is required by default; "if possible" needs your explicit consent. Renames and replacements are atomic on the server; a copy keeps the source's modification time. SMB 1, SMB 2.x and DFS links are refused.
- A thread tab, a `bb makosh-commander` CLI (endpoints, ls, plan, pack,
  extract, run, jobs, cancel) and agent tools. An agent works only within
  the paths and rights you grant to its thread and sees text or hex rather
  than images. It opens an archive only with read access to the archive
  file (never an encrypted one that needs a password), extracts only into a
  directory it may write, and sees refused archive entries as a code and a
  count, never as names.

## Limits

- S3: keys that no path can name (`a//b`, `./c`, `../d`) show as one read-only
  entry per prefix and are never removed with their folder. Removal of an
  object, and creation on a server without conditional writes, have a check
  window: a concurrent change between the check and the action can be lost.
  A connection cut during an upload can leave an unfinished multipart upload
  that Commander cannot find after a restart; set a bucket rule
  `AbortIncompleteMultipartUpload`.

- SMB: NTLM does not prove the server's identity before the password response is sent (also with required encryption); a name with a lone UTF-16 surrogate is listed exactly but cannot be opened, renamed or removed (the SMB library opens names only through text); removal and a replacing rename check the version just before the request, so a concurrent change in between can be lost; the SMB helper ships for macOS on Apple silicon only.
- Experimental. The archive helper ships for macOS on Apple silicon only.
- Symbolic links are listed, never followed when writing.
- A copy to a BB host keeps the source's modification time (to about half a microsecond); a copy to SFTP does not (Remote Hub has no call to set it), so a sync of such a pair says "unknown" instead of "equal" — an open item.
- An archive that expands more than 100 times is refused once it passes 16 MiB (a deflated 1 MiB of zeros opens fine).
