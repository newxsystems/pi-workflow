# MB4: retention of snapshot data

The owner decided the design on 2026-11-30: `docs/future/branching.md` §11 is the specification. Given to the MB2/MB3
session as a follow-up prompt: it already knows the code; read only this file and §11. Report:
`docs/reviews/mb4-coder.md` (at most 80 lines). No tests, no real model call, no new dependency, no commit, no network.
**Never touch `apps/`**.

## Rules

Everything in §11, with these details:

1. `openHost({ snapshotRetention?: { days } })`: integer 1 to 3650, default 30.
2. **Pin.** `snapshots pin|unpin <run-id>` and `POST /runs/:id/snapshots/pin|unpin`: only a top-level run. Stored in a
   durable record per execution, together with the removal record.
3. **Drop.** `snapshots drop <run-id>` and `POST /runs/:id/snapshots/drop`: refused for a running run, a pinned run,
   a child run, or one with a branch still restoring; otherwise removes at once and records `drop`.
4. **`ctx.discardSnapshots()`**: `Promise<void>`, an inline operation under the reserved key `wf:discard-snapshots`
   (a second call in the same run is a no-op, not an I1 failure). It stores a mark in the run document. When the
   execution **completes**, its data is removed (in the background after the terminal commit, then recorded as
   `discard`); failed or cancelled runs keep the window. A branch does not inherit the mark.
5. **Prune** at host open and every 24 hours while open, and `snapshots prune [--dry-run]` (prints what it would remove
   and the bytes). It removes data of ended, unpinned executions past the window with no branch still restoring.
   Prune, capture and restore never overlap: one in-process lock around store changes.
6. **Deleting**: references first (git refs, chunk manifests), then data (`git gc --prune=now`, the chunk sweep), so a
   crash leaves only garbage the next prune removes. The removal is recorded durably (date, why: `window`, `drop`,
   `discard`, `missing`) only after the references are gone.
7. **Catalog.** `<database>.snapshots/catalog.json`, written after every capture, drop, discard and prune, rebuilt from
   the durable records at open; a copy, never read to decide anything. `snapshots list` prints the same: per execution
   and workspace the size, age, pinned, and the date it will be removed.
8. **Missing data.** A restore that finds data missing fails with "snapshot data missing"; the next prune records that
   execution as removed with `missing`.
9. **Records.** `show` prints "snapshot data removed on <date> (<why>)". A branch that needs removed data is refused with
   that message; branching from points that need no workspace still works. Events: `snapshots.removed` (why, bytes).

## Invariants to trace

I2, I11, I14, I15, and a crash at each point of a prune or drop: after the refs are deleted but before gc or the sweep;
after the data is gone but before the removal is recorded; while the catalog is written.

## Work items

1. Retention in its own file (for example `src/host/snapshot-retention.ts`); the durable record next to the snapshot
   code; `ctx.discardSnapshots` in the engine.
2. CLI `snapshots list|prune|drop|pin|unpin`, the HTTP routes, `show`.
3. `examples/17-snapshot-retention.ts`, with the folder-based environment kind of 15/16. No option or clock exists only
   for the example: the window rule is shown with `prune --dry-run` on executions that just ended (kept, with their
   computed removal date). It prints and checks: pin and unpin; drop; `discardSnapshots` on a completed run (removed) and on a
   failed run (kept); a refused drop for a running run and a pinned run; a branch refused after a drop; a branch from a
   point needing no workspace still working; data deleted by hand detected as `missing`; `snapshots list` and the
   catalog file; host closed and opened between deleting refs and gc, then a prune finishing the job.

## Acceptance

1. `pnpm check` is clean; examples 01 to 06, 08, 09, 12 to 17 run. `data/` keeps every file that was there.
2. No `any`, no TODO, no tests, no new dependency, no change under `apps/`.
