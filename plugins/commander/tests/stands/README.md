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
| SFTP | **Remote Hub mock, not Docker sshd**: the helper that checks host keys belongs to the Remote Hub plugin and cannot be started by a plain test run | green on the mock; the live Docker run is for task 13 |
| S3, WebDAV, SMB, FTP/FTPS | tasks 9–12 add `tests/stands/<proto>/` | not yet |

## SFTP on a live stand (prepared, not run)

`tests/stands/sftp/conformance.stand.test.ts` runs the shared suite against a real sshd through the Remote Hub of a live
BB instance (`bb plugin rpc call makosh-remote-hub ...`). It connects only when started by hand, after the owner's
go-ahead. It needs a profile with write access and an empty directory on the server; every case works in its own
subdirectory that it removes afterwards.

```sh
COMMANDER_STAND=sftp \
COMMANDER_STAND_PROFILE_ID=<profile uuid> \
COMMANDER_STAND_ROOT=<empty directory on the server> \
COMMANDER_STAND_BB='bb'   # or the command that reaches the stand's BB, for example `env <selector>=<value> bb` \
npx vitest run --project stand
```

Without `COMMANDER_STAND_PROFILE_ID` and `COMMANDER_STAND_ROOT` the file fails at once with a message and opens no
connection.
