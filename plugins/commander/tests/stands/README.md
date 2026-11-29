# Provider stands

Provider checks that need a real server (stage 2b, ADR 0003) live here, one directory per protocol:
`tests/stands/<proto>/*.stand.test.ts`. An ordinary `npm run check` never runs them: they are a separate vitest
project, `stand`, that exists only when `COMMANDER_STAND=<proto>` is set.

```sh
COMMANDER_STAND=s3 npx vitest run --project stand
```

## Rules

- Docker on this machine, `127.0.0.1`, no host directory mounted into a container.
- Throwaway keys and passwords of the stand only; never a real secret or address. The Credential Vault is replaced by
  its port (no Keychain, no system dialog).
- The stand starts in `beforeAll` and is removed in `afterAll`: containers, volumes, images pulled for the run,
  temporary keys and `known_hosts` lines.
- Every provider passes the shared suite `runProviderConformance(name, make, { caps, caseSensitive, tls })` from
  `src/adapters/bb/testing/provider-conformance.ts` on its own stand. A run against a mock does not count as "ready".
- A TLS provider also passes the wrong-pin check against `startFakeTlsServer` (`fake-tls-server.ts`): both counters, of
  credentials and of file content bytes, stay at 0.

## Status

| Protocol | Stand | Suite |
|---|---|---|
| BB hosts (`local`) | real files through the host harness | green, `src/adapters/bb/provider-conformance.test.ts` |
| BB hosts, second host | live stand: a Linux BB host (LXC) next to the Mac host, through the owner RPC of the stand Commander only | `COMMANDER_STAND=host`, `tests/stands/host/` (see below) |
| SFTP | **Remote Hub mock, not Docker sshd**: the helper that checks host keys belongs to the Remote Hub plugin and cannot be started by a plain test run | green on the mock; the live Docker run is for task 13 |
| S3 | MinIO and Garage in Docker (`tests/stands/s3/compose.yml`, images by digest, TLS proxy with a pinned self-signed certificate) | green on both, `COMMANDER_STAND=s3` (35 passed, 1 skipped: `x` + `x/y` on MinIO); also on an in-memory server, `src/adapters/bb/s3-provider.conformance.test.ts` |
| SMB | Samba 4.17 in Docker (Debian 12 by digest), `tests/stands/smb/`, `COMMANDER_STAND=smb`; a TCP proxy (`smb-proxy.ts`) strips signatures and loses answers | suite green on the encryption-required Samba, plus the refusal and interrupted-write cases |
| WebDAV | Apache 2.4.71 mod_dav, Go x/net/webdav (hacdias/webdav) and rclone 1.76.0 in Docker (`tests/stands/webdav/compose.yml`, images by full digest, TLS proxy with a pinned self-signed certificate) | green on all three, `COMMANDER_STAND=webdav` (52 passed, 2 skipped); also on an in-memory server, `src/adapters/bb/webdav-provider.conformance.test.ts` |
| FTP/FTPS | vsftpd 3.0.3 in Docker (`tests/stands/ftp/compose.yml`: explicit TLS, implicit TLS, plain, no MDTM, foreign PASV; base image `debian@sha256:268fb24c…` by full digest, built locally; self-signed leaf pinned). The container keeps its own restart loop: vsftpd 3.0.3 exits after a TLS session | green, `COMMANDER_STAND=ftp` (21 tests); also on an in-memory FTPS server, `src/adapters/bb/ftp-provider.conformance.test.ts` |

## Heavy runs (S31)

`tests/stands/*/*-heavy.stand.test.ts` move 1 GiB both ways (S3 MinIO and Garage, WebDAV Apache, Go and rclone, SMB, FTPS) and,
on Apache, 100 files of 64 KiB in one plan. They are skipped as a whole (the stand is not even started) unless
`COMMANDER_STAND_HEAVY=1` is set on top of `COMMANDER_STAND=<proto>`, so an ordinary `COMMANDER_STAND=<proto>` run never moves a
gibibyte. The data is the deterministic stream of `src/adapters/bb/testing/stream-fixture.ts` and its SHA-256 is a literal
(`STREAM_FIXTURE_SHA256[1024]`); `COMMANDER_HEAVY_LOG=<file>` appends one JSON line per result (times, load average, leftovers).

```sh
COMMANDER_STAND=s3 COMMANDER_STAND_HEAVY=1 COMMANDER_HEAVY_LOG=heavy.jsonl npx vitest run --project stand s3-heavy
```

Results and the panel probe (`scripts/panel-probe/probe.mjs`): `docs/stage-2b-acceptance.md`.

## SFTP on a live stand (prepared, not run)

`tests/stands/sftp/live-conformance.mjs` checks the shared invariants that are visible from outside against a real
sshd, through the **Commander** of a live BB stand (its owner RPC over the stand's HTTP API: `plan_create`, `plan_run`,
`job_get`, `dir_list`, `entry_stat`, `file_read`). It does not call Remote Hub: `hub_sftp_*` answers only another
plugin's backend (`caller_not_plugin`). It starts only when the stand directory holds `host-confirmed` with the owner's
go-ahead, creates `/home/fixture/in/conformance-<uuid>` on the server and `source/conformance-<uuid>` locally, and
removes both at the end.

```sh
node tests/stands/sftp/live-conformance.mjs /private/tmp/commander-2a-v.<id>
```

It prints one JSON line per check: `PASS`, `FAIL` or `MOCK-ONLY`. The provider-level invariants it cannot reach from
outside are listed as `MOCK-ONLY`; they are covered by `src/adapters/bb/provider-conformance.test.ts` (SftpProvider on
the Remote Hub mock).

## Second BB host (S26)

`tests/stands/host/host.stand.test.ts` runs `runProviderConformance` against a second BB host of a live stand and the
64 MiB round trip, through the owner RPC of the Commander on that stand (`rpc-provider.ts` turns each provider call into
an RPC or a plan). Cases a plan cannot express are listed by `unreachable` with the reason and stay covered by the run on
real files. Variables: `COMMANDER_STAND=host`, `COMMANDER_STAND_URL`, `COMMANDER_STAND_MAC`, `COMMANDER_STAND_SECOND`,
`COMMANDER_STAND_DIR` (an own `/private/tmp/commander-2b-s26.*` on the Mac), `COMMANDER_STAND_REMOTE`
(`/home/bbhost/s26`, made once with `node tests/stands/host/live.ts base`). The run removes what it made on both sides.

`live.ts` holds the steps that need the stand owner in the middle (`offline-start`, `offline-status`, `offline-finish`: the
second host is stopped while a 1 GiB copy runs, then started, and the retry is checked).
