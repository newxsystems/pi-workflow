# M6 scenario run (M5b finish + M6 Docker/MCP)

Environment: Node 24.11.0, pnpm 11.21.0, Docker 28.5.1, image `node:24` (plus `alpine:3` for the image-mismatch
checks). Every run used a scripted faux model, loopback HTTP only, databases and probes under `data/m6/`. Docker calls
touched only objects with `pi-workflows.managed=1` that the probes created. `data/m6/` is removed after this report.

Statuses: **passed**, **failed then fixed** (the code in `src/` was changed and the scenario rerun), **failed**, **not run**.

## A. Finish schema and refused answers

- **S1 passed.** Four sessions: A, B and D used one extension `wf.finish.54669b5e6a1bfebb4d15788d41b5cd5f` (D had
  the schema keys in another order); C used `wf.finish.f000094d3398c2f64fe53862aae7e5f4`. Each step had exactly
  `finish,give_up`; `give_up` stayed in `wf.answers`; result `{"one":"1","two":"2","three":3,"four":4}`.
- **S2 passed.** `$defs/$ref` used twice: valid `{a:{n:1},b:{n:2}}` accepted; invalid `{b:{n:"two"}}` refused as
  `value.b.n: expected integer, got string`; the corrected answer was accepted in 5 model turns.
- **S3 passed.** `finish("<json text>")` was accepted and stored as the parsed object (`count:7`); a nested `"9"` for an
  integer was refused inside the tool (`/count: expected integer, got string`), while the Harness had coerced the
  argument. The raw model value was not stored.
- **S4 passed.** Three invalid `finish` calls, `maxTurns` 3 and also 50: exactly 3 model requests, run failed with the
  last validation problem; the I8 limit ended it, not `maxTurns`.
- **S5 passed.** After an `invalid_arguments` refusal and an in-tool refusal, the process was SIGKILLed with
  `failures:2` stored. On restart the count reached 3 exactly and the run failed; no refusal was counted twice and none
  was lost.
- **S6 passed.** Two hosts in one process, same schema: host 1 completed while host 2's step was held; host 1 closed and
  host 2 still offered `finish` and completed `"b"`. Two open steps with the same schema: one ended, the other still
  finished.
- **S7 passed.** Five moments (before registration; while the configuring commit was blocked by a SQLite write lock;
  while the model ran; after `finish` stored but a sibling tool held the round; after the end commit), 3 real SIGKILL
  rounds each. Every reopen completed, every model call was offered `finish`, and no ended step left an open-steps
  entry. The `finish`-stored case made one resumed model request for the interrupted round; the later end-commit case
  made 0.
- **S8 passed.** 20 distinct schemas, 11 random SIGKILLs and reopens. Final run completed with 20 model calls, 0
  `MISSING_FINISH`, and 0 open-step entries.
- **S9 failed (partial).** Finished, failed, give_up, timeout and cancel each ended with 0 open-step entries after a
  kill/reopen. The fault path was simulated by deleting a live step's conversation: after the faulting reopen one stale
  entry remained (`OPENSTEPS 1`); the next open removed it (`OPENSTEPS 0`). The named "kill after the fault end commit"
  itself was not produced.
- **S46 passed.** Ten rounds: two sessions with the same schema, one ended while the other's model call was pending,
  SIGKILL, reopen, then the second finished. Every round: `seen=["b"]`, `finish-offered`, `OPENSTEPS 0`; the finished
  step did not rerun.

## B. Docker workspace lifecycle

- **S10 passed.** 20 fresh executions, two sessions naming `main` at once: exactly one container per execution, both
  saw `a.txt,b.txt`; no "name in use" failure.
- **S11 failed then fixed.** Before the fix, a crash between create and chown/start left `/workspace` root-owned
  (`touch: Permission denied`) on every resumed run. After `ensureNow` repeats `chownVolume` for a found container, all
  5 create-crash, 5 start-crash and 5 `docker kill` rounds completed with `survived` and one container.
- **S12 passed.** `docker rm -f` and `docker stop` between two commands: the next command recreated/restarted the
  container, read `kept`, and left one container.
- **S13 passed.** Complete, fail and cancel (cancel during `sleep 60`): after the end, containers `[]`, our networks
  `[]`, the volume kept; cancel returned `cancelled`.
- **S14 passed.** Killed before `docker rm`, between container and network removal, and after network removal (5 rounds
  each): every open removed the leftovers; kept volumes stayed.
- **S15 failed then fixed.** The 2 s timeout of `trap '' TERM; sleep 300 & wait` used to leave `sh` and `sleep 300`
  inside the container. After the step's own abort signal is passed to the workspace, `ps` found no process and the next
  command answered `ok` in 6 ms. Cancellation during a step is covered by S13 (container gone).
- **S16 passed.** Two databases, same names, `maxContainers:2`: A refused its third workspace with
  `this database already runs 2 containers (maxContainers 2)`; B's container was untouched by A's cleanup and A's
  reopen; only B's volume remained.
- **S17 passed.** `keepDays:0` ended-execution volume removed at open; the live execution's volume kept; the
  differently-labelled lookalike untouched.
- **S29 failed then fixed.** A killed `mcp pull` left a throwaway container because each pull used a random database
  id. After using the stable `mcp-pull` id, the next pull's open cleanup removed it: create/list kills 5/5 now end
  `after=[]`; the lock was old. The "during write" kill was missed (write completed; lock new, no temp file remains).

## C. Isolation, limits and hostile files

- **S18 passed.** Inspect: user `1000:1000`, read-only root, `CapDrop ["ALL"]`, all CapEff 0, `NoNewPrivs:1`,
  memory 256 MiB/swap 256 MiB, 1 CPU, pids 64, no published ports, only `/workspace` volume and the read-only pi-env
  file mounted; no `docker.sock`; `CANARY_SECRET` absent.
- **S19 passed.** `none`: `/proc/net/dev` had only `lo` (plus unused tunnel stubs), no eth0. `internet`: two
  workspaces each got their own network; B refused A's IP (`fetch failed`); `https://example.com` from B returned 200.
- **S20 passed.** Fork bomb hit `Cannot fork`; memory hog exited 137 (`Killed`); tmpfs write exited 1 with `No space
  left on device`; 10 MiB stdout came back as 262144 bytes with `truncated:true`; next command `ok` in 1 ms.
- **S21 passed.** Second workspace could not read `secret.txt`; a second execution with `main` also saw no file;
  `a/../b`, `UPPER`, 33 chars and empty failed with the workspace-name message; the same workspace with `alpine:3`
  failed naming the existing `node:24`.
- **S22 passed.** Unlisted image failed naming the list; listed-but-missing failed with `run: docker pull
  node:24-missing` and did not pull; dead `DOCKER_HOST` failed the step (`Docker is not running...`), while host code
  still ran.
- **S23 passed.** `copyOut`: `/workspace` refused at the symlink, `link`/`dir`/`loop` refused as symlinks, FIFO/socket
  as unsupported, chardev absent; regular file copied `ok`; no host `/etc/passwd` under the target.
- **S24 passed.** `A`/`a` on a case-insensitive host ended in a clean refusal (`EEXIST` for the second name); no final
  target and no partial directory remained, so nothing escaped or was joined out of `hostPath`.
- **S25 failed (partial).** 10,001 files -> `more than 10000 files`; 300 MiB -> `more than 268435456 bytes
  (314572800 bytes)`; 260 MiB -> `(269484032 bytes)`; no partials. A 5,000-dir tree failed with OS `ENAMETOOLONG`
  rather than a task limit; the task file names no depth limit, so this part of the scenario contradicts the task.
- **S26 failed (partial).** Existing file and directory targets refused; five SIGKILLs during a 200 MiB copy left no
  final name; each retry produced all 200 files. The killed copy's `.partial-<uuid>` directory was **not** removed by
  the retry or the next open (same name before and after resume); the task only requires nothing under the final name,
  while the scenario expects the temp to be cleaned.
- **S27 passed.** 20 copies while a file was swapped with a symlink to `/etc/passwd`: 13 copied, 7 clean refusals;
  host links 0, host `/etc/passwd` content 0; `copyIn` of a host tree with a symlink refused it and the secret never
  reached the container.

## D. MCP

- **S28 passed.** No lock, missing server, unknown server, unknown tool and a name collision each refused to start with
  the expected message (collision `mcp__a__b__c`); a marker in the server command stayed absent, so open connected
  nothing.
- **S30 passed.** A changed tool failed the first call naming `mcp pull`; a new tool was not offered; the model-visible
  tools stayed `finish,give_up,mcp__echo__echo`.
- **S31 failed (partial).** Silent call timed out after 700 ms; a server that never initialized failed after 30 s and
  the next call reused the cached failure fast; an aborted slow call ended with the agent timeout and the server process
  stayed alive until host close (the task allows the idle end). The 10-minute total cap has no shortened option and was
  not run.
- **S32 failed.** A 1 MiB text result was limited to 20,585 chars with a truncation warning; a 5 MiB image passed as an
  image; 100,000 notifications did not disturb the host. A 100 MiB single result did **not** become a 20 KiB result:
  after the transport fix it failed as `MCP connection closed` and RSS rose from 130 to 227 MiB; an error result's ANSI
  bytes (`\u001b[31m`) reached the model unchanged.
- **S33 not run (partial).** Mid-call death and malformed JSON each failed the call as `MCP connection closed` without
  crashing the host. Wrong ids, duplicate ids, content-less results, non-UTF8 bytes, the post-crash "interrupted"
  message and the 1 s restart limit were not exercised.
- **S34 not run.** The 10-minute idle end is a fixed constant with no shortened option; the 20-concurrent-first-call
  start and process count were not measured.
- **S35 not run (partial).** A host stdio env secret did not appear in the result, DB or `/info`; a docker server with
  a function env was refused by `mcpStdio`; non-loopback `http://` was refused. The redirect/header test did not reach
  the target HTTP server, so "a redirect to another origin carries no headers" was not proven.
- **S36 passed.** A sandbox server with no docker session, with a local session, or with `alpine:3` while the server
  names `node:24` failed with clear messages; the same-image session offered exactly
  `bash,finish,give_up,mcp__container__echo`.
- **S37 not run (partial).** Login on loopback succeeded; auth file 0600 in a 0700 folder; `status` `signed_in`;
  `pull` added `echo`; `logout` removed the entry and status became `not_signed_in`; a wrong `state` exited 1; a pasted
  redirect URL signed in. Replay of a code and the 5-minute no-reply timeout were not run.
- **S38 passed.** With a 40 s token, two `mcp pull` processes at one expiry made exactly one refresh (2 token calls),
  both succeeded, and the rotated refresh token was the stored one.
- **S39 failed (partial).** SIGKILL while holding the refresh lock left a valid auth file and the lock file. The next
  pull waited about 30 s, exited 0 and left the lock; after the lock was made older than the 60 s stale threshold, a
  pull removed it and recovered. The four named kill moments and 3 rounds each were not run.
- **S40 passed.** A refused refresh made `mcp pull` print `oauth: not signed in; run: pi-workflows mcp login <app file>
  oauth; keeping its locked tools`, exit 1, and keep the one locked tool.
- **S41 passed.** Same URL `signed_in`, changed URL `not_signed_in`; no token text in status; logout removed the only
  entry.
- **S42 passed (partial).** Fresh login made a 0600 file in a 0700 folder; after the fix a 0755 folder is refused, as
  are a 0644 file and a symlink. The pi-auth path pattern is refused in code; an auth file inside a local workspace and
  the full token grep over SQLite/index/logs/process arguments were not run.
- **S45 passed.** `workspaces` listed execution 16 `running` and 26 `kept`; `workspaces rm 16` was refused with HTTP
  409 while live; after `cancel`, it was removed; `GET /workspaces` is the same CLI read and `DELETE /workspaces/:id`
  the same removal. The kept quick volume was removed after the check. `mcp pull|login|logout|status` were run in S37.

## E. Without Docker and old data

- **S43 passed.** Examples 01-06 and 08 exited 0; the copy of 09 on port 8797 served `/info`, `/runs` and `/workspaces`;
  example 11 with Docker removed from PATH printed `Skipping example 11: Docker is not installed or not on PATH` and
  exited 0; example 06 with the no-Docker PATH still showed the local session's exact tools
  (`whoami,finish,give_up,read,write,bash`).
- **S44 not run.** There is no database written by the old code in this working copy, and no migration/mutation of a
  current database was attempted. The old-step behaviour was only read from the M5b report.

## Bugs found and fixed

1. **Docker volume stayed root-owned after a crash between start and chown** (`src/host/docker/docker-environment.ts`,
   `ensureNow`): a found container with the same config was started and returned without `chownVolume`, so user 1000
   could not write `/workspace`. Fix: start a found stopped container and always repeat the chown for a found
   container. Verified by S11 (15/15 rounds).
2. **A timed-out `ctx.step` did not abort its workspace command** (`src/engine/steps.ts`, `src/engine/workflow.ts`):
   `StepInfo.workspace` used the run signal, not the step attempt's signal, so an aborted/timed-out command's process
   stayed in the container. Fix: pass the step's aborted signal into `openWorkspace`. Verified by S15 (`ps` empty, next
   command 6 ms).
3. **A killed `mcp pull` left its throwaway container forever** (`src/host/mcp/pull.ts`): the pull database id was
   random per invocation, so a later pull's open cleanup never matched the old labelled container. Fix: the stable
   id `mcp-pull`. Verified by S29 create/list rounds (`leftovers` then `after=[]`).
4. **A transport error left MCP calls pending** (`src/host/mcp/manager.ts`): `onError` only marked state; a server
   message above the transport bound (or malformed output) left the request to time out. Fix: close the instance on a
   transport error so pending calls fail immediately. Verified by S32/S33 (`MCP connection closed`).
5. **A loose MCP auth folder was accepted** (`src/host/mcp/oauth-store.ts`, `checkAuthFile`): a 0755 folder passed
   even though the file was 0600. Fix: refuse a parent folder accessible by others. Verified by S42 (0755 folder now
   exits 1).

## Leftovers

`pnpm check` is clean. Examples 01-06, 08, 11 exited 0; the 09 copy exited 0. No data/m6 process, no managed
container/network/volume remains, and `data/m6/` was removed after this report. The following scenario parts were not
run and are named above: S9 fault kill, S25 depth limit, S26 stale-temp cleanup, S31 total cap, S32 flood result and
sanitisation, S33 malformed variants, S34 idle/concurrency, S35 redirect/header, S37 replay/timeout, S39 remaining
moments, S42 workspace-path/token grep, S44 old database.
