# MD1: pi-env without a host path mount

The owner asked for it on 2026-11-30. Given to the MB2–MB4 coder session as a follow-up prompt after MB4: it already
knows the code; read only this file and `src/host/docker/docker-environment.ts`. Report: `docs/reviews/md1-coder.md`
(at most 50 lines). No tests, no real model call, no new dependency, no commit, no network. **Never touch `apps/`**.

## Why

Each workspace container gets the pi-env program by a bind mount of a host path
(`-v <node_modules/.../pi-env>:/opt/pi-env/pi-env:ro`). The Docker daemon resolves that path on its own machine. When
the host itself runs in a container that talks to the daemon through a mounted socket or `DOCKER_HOST`, the path does
not exist there and every environment tool fails. After this task the host needs only a reachable daemon: no path
shared with it.

## Rules

1. **A pi-env volume.** The program is delivered in a named Docker volume, one per program content:
   `pi-workflows-pi-env-<first 16 hex of the SHA-256 of the binary>`, with the managed label and a label naming the
   hash. It is mounted read-only at `/opt/pi-env` (the program stays at `/opt/pi-env/pi-env`, so the exec commands do not
   change). The bind mount of the host path is removed.
2. **Filling it.** If the volume does not exist or is not marked complete: create it, create (do not start) a short-lived
   helper container from the workspace's own image (`--pull never`, `--network none`, no command run) with the volume at
   `/opt/pi-env`, `docker cp` the binary to `/opt/pi-env/pi-env`, make sure it is executable by any user (check how
   `docker cp` keeps the mode and owner; fix with a second step if needed, still without network), remove the helper,
   then mark the volume complete (a label cannot be added later: use a marker file written last, for example
   `/opt/pi-env/.complete`, checked before use). A crash at any point leaves either a complete volume or one that the next
   use refills; two creates in the same process are already serialized (`createTail`); another process racing is handled
   by tolerating "already exists" like the network code does.
3. **Why not `docker cp` into the workspace container:** the container runs with `--read-only`, and the workspace volume
   is writable by the agent. Neither may hold the program.
4. **Config hash.** The container's config hash uses the binary's SHA-256 instead of its path, size and mtime, so a new
   pi-env version replaces containers (volumes with files stay, as today) and moving the installation does not.
5. **Cleanup.** The existing cleanup also removes `pi-workflows-pi-env-*` volumes of this host's database that no
   container uses and whose hash is not one of the current binaries. Never a volume without the managed label.
6. **Unchanged:** image architecture detection, the exec commands, I18 (the container still reaches only its own
   workspace; the pi-env volume is read-only), every limit and flag of `docker run`.
7. **Docs.** `README.md` (the sentence about what is mounted) and the first-line comment of the file if it changes.

## Invariants to trace

I14, I17, I18. Crash points: after the volume is created but before the copy; after the copy but before the marker.

## Work items

1. The change in `src/host/docker/docker-environment.ts` (a separate small file for the volume if it grows past a few
   functions).
2. No new example. If Docker and `node:24` are present, run the existing Docker examples (07, 10, 11 if they exist and
   need no network or model) and say which ran; otherwise say Docker was not available.

## Acceptance

1. `pnpm check` is clean; examples 01 to 06, 08, 09, 12 to 17 run. `data/` keeps every file that was there.
2. No `any`, no TODO, no tests, no new dependency, no change under `apps/`.
