# Vendored `smb` 0.12.1 — Commander's patch

`vendor/smb` is the crate `smb` 0.12.1 from crates.io (MIT, <https://github.com/afiffon/smb-rs>), unchanged except for the patch in
`PATCH.diff` (two files: `src/connection.rs`, `src/session/channel.rs`). `smb-helper/Cargo.toml` selects it with
`[patch.crates-io] smb = { path = "vendor/smb" }`; the `Cargo.toml` of the crate itself is the published one.

## What and why

In 0.12.1 a response whose status is not the expected one never reaches the session's security check. `Connection::recvo` turns it
into `Err(ReceivedErrorMessage | UnexpectedMessageStatus)` first; `ChannelMessageHandler::recvo` / `recvo_internal` then return that
error with `?` before `_verify_incoming` (signature required, encryption required) runs. An error answer whose "signed" flag is
simply absent is therefore accepted as the server's word — in a signed session and also in a session where encryption is
required. An attacker on the path can forge "no such file", "access denied" or "end of directory", which Commander would
show or act on (a sync with deletes treats an entry that "does not exist" as absent). Responses that carry a signature are verified
by the transformer as before; success answers without a signature were already refused.

The patch splits `Connection::recvo` into `recvo_unmatched` (receive, command, direction, sequence) and `match_status`, and makes
the channel verify the message between them. Nothing else changes: session setup still skips the check by design (the check is
still passed `skip_security_validation` there), and a legitimate error answer (signed, or encrypted when encryption is required)
reaches the caller as before. An unprotected answer after setup is now `Error::InvalidMessage("Message not signed or encrypted…")`
(or "not encrypted"), which the helper reports as `connection_failed/signature_required`.

Tests: `tests/stands/smb/smb.stand.test.ts` ("forged error answers are refused"): forged NOT_FOUND on CREATE, forged
NO_MORE_FILES on a listing, a forged plain error under `encryption: required`, and a sync with deletes over a forged empty listing.

## Updating

1. Download the new `smb` version, replace `vendor/smb` with its sources (without `Cargo.lock`), set the `version` in
   `smb-helper/Cargo.toml` (`=x.y.z`).
2. Re-apply `PATCH.diff` (`patch -p1 -d vendor/smb < vendor/PATCH.diff`); if upstream fixed the problem, drop the patch, the
   `[patch.crates-io]` section and this directory, and make sure the stand tests above still pass.
3. Regenerate the diff: keep a pristine copy of the crate, `diff -ru pristine smb > PATCH.diff`.
4. `cargo audit`, `scripts/test-build-smb-helper.sh`, a new `bin/SHA256SUMS`, `THIRD_PARTY_NOTICES.md`.

## Text for the upstream report (NOT sent: publishing needs the owner's go-ahead)

> **Responses with an error status skip signature/encryption verification**
> `smb` 0.12.1. `ConnectionMessageHandler::recvo` returns `Err(ReceivedErrorMessage)`/`Err(UnexpectedMessageStatus)` when the
> status is not one of `ReceiveOptions::status`. `ChannelMessageHandler::recvo` and `recvo_internal` propagate it with `?` before
> `_verify_incoming`, so a message without the signed flag (and, with `EncryptionMode::Required`, without encryption) that carries an
> error status is accepted as the server's answer. Reproduction: a TCP proxy between client and server that, after session
> setup, replaces the server's answer to a CREATE with a hand-made unsigned SMB2 header with `STATUS_OBJECT_NAME_NOT_FOUND` — the
> client reports "not found" for an existing file; the same with a plain error to the first encrypted exchange under
> `EncryptionMode::Required`. Expected: `Error::InvalidMessage("Message not signed or encrypted…")`. Suggested fix: split the status
> matching from `recvo` and verify the message in the channel before matching (patch attached: `PATCH.diff`).
