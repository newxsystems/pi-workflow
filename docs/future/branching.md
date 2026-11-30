# Checkpoints, branching and workspace snapshots: future plan

> **STATUS (updated 2026-11-30): B1–B4 implemented and reviewed as milestone MB (MB1–MB4, see `docs/plan.md`).** The original note follows.
>
> **STATUS: FUTURE. Not scheduled, not approved for implementation.**
> This is a direction for later work, written on 2026-11-30. No coder works from this file. When the owner decides
> to start, the decisions in §9 are written into `docs/plan.md` and each phase gets its own file in `docs/tasks/`.
> Until then, `docs/plan.md` wins wherever the two differ. This plan is independent of `docs/future/portable-hosts.md`:
> it targets today's Node host and today's Docker environment only.

## 1. Goal

Continue a past execution from a chosen point, without starting it from the beginning and without changing or deleting
the old execution. Agents that already finished before that point are not run or paid for again. For workflows whose
agents change files, the workspace is restored to the same point.

Today `retry` (M4) starts a new run from the top with the same input; every agent runs again.

## 2. Why the engine fits

A run replays from the top and every operation resolves from its stored result by key. The run document
(`src/engine/run-doc.ts`) already keeps what a branch needs:

- `order`: every operation key in the order its result was delivered (I4), so "everything before X" is well defined;
- `steps`: inline step results, in full;
- `ops`: the Durable task of each agent, child, wait and sleep, whose outcomes outlive the run (I15);
- `sessions`: the conversation of each agent session.

A **branch** is a new execution whose replay is seeded with the old run's results up to the branch point and runs live
from there:

```
old run:  triage ✓ → plan ✓ → code-1 ✓ → review-1 ✓ → code-2 ✗
branch @ code-2:
          triage ⇠ → plan ⇠ → code-1 ⇠ → review-1 ⇠ → code-2 ▶ live → ...      (⇠ reused, not run)
```

## 3. Checkpoints

Two kinds. Both are opt-in; a workflow without them can still be branched at any operation (§4).

| | Plain checkpoint | Directory checkpoint |
|---|---|---|
| Captures | A named point in `order` | The same, plus a snapshot of one workspace |
| Cost | Nearly nothing | The changes since the last snapshot (§6) |
| For | Any workflow | Workflows whose agents change files |

```ts
// Sketch only: names and shapes are settled in the phase's task file.
await ctx.checkpoint("after-plan");                              // durable state only
await ctx.checkpoint("after-code-1", { workspace: "repo" });     // + snapshot of workspace "repo"
```

- The workflow decides **where** directory checkpoints are. The app decides **how** each workspace is snapshotted
  (`git` or `chunks`, §6). A directory checkpoint on a workspace with no snapshot method fails with a clear message.
- A checkpoint key follows I1 like every other key.
- A directory checkpoint is a step: at least once across a crash (I3). Snapshots are content-addressed, so a repeat
  writes the same data and the same reference.
- **Quiet workspace.** A directory checkpoint waits until no live operation uses that workspace, or fails with a message.
  Today one live step per session is enforced; this adds the same rule per workspace.

## 4. Branching

```
pi-workflows branch <run-id> --from <operation key | checkpoint name> [--by NAME]
```

Also as `POST /runs/:id/branch` and `host.runs.branch(id, { from, by })`.

- Only a top-level run that has ended (completed, failed, cancelled). The old execution is never changed.
- The new run has the same workflow, version and input. Trigger `{ kind: "branch", name: by, ref: <old id>, at: <key> }`,
  start key `branch:<old id>:<key>`, so branching twice from the same point gives one run (as I9).
- **Reused:** every operation delivered before the branch point in `order` that **completed**. Failed operations are
  never reused, or I3 would replay the failure.
- **Live:** the branch point and everything after it.
- **Changed code:** the usual reason to branch is a fix. Reused keys the code no longer asks for are ignored; new keys
  before the branch point run live. A different workflow version (D8) is refused unless explicitly allowed.
- **Children:** a child that completed before the branch point is reused whole. A child that failed or was still
  running runs fresh. Branching inside a child is later work.
- **Steps with side effects:** a reused step does not run again ("the email was already sent"). Documented.
- **Agent sessions:** each session continued across turns is forked at its last reused entry with Durable's
  `conversation.fork(entryId)`, so the branch sees the transcript as it was at that point and not the later turns.
- **Records:** executions form a tree. `show`, `search` and the UI show `branch-of` / `branched-by` with the point.
- **Workspaces:** every workspace is restored from its last directory checkpoint at or before the branch point, before
  the first live operation. A workflow that uses a workspace with no such checkpoint is refused, not started on an empty
  directory.

## 5. Where snapshot data lives

Not in the SQLite database: values there are limited to 256 KiB (I13), it already grows (M4), and Durable cannot delete.
The durable record keeps only a small **reference**; the data goes to a snapshot store on the host:

```
data/snapshots/git/<repo>.git     one bare repository per source repository (git method)
data/snapshots/chunks/            content-addressed chunks and manifests (chunks method)
```

The reference: method, workspace, checkpoint key, and for git the checkpoint commit, index tree, `HEAD` commit, branch
name and remote URL without credentials (I17); for chunks the manifest hash; and the size.

## 6. Snapshot methods

### 6.1 Git (the default for every current use case)

Nothing is committed to the user's branch. The snapshot is a commit object no branch points to, kept by a hidden ref:

```bash
INDEX_TREE=$(git write-tree)                       # the staging area as it is (reads the real index only)
export GIT_INDEX_FILE=$(mktemp)                    # a temporary index: the real one is untouched
git read-tree HEAD && git add -A                   # tracked + untracked, .gitignored files skipped
WORK_TREE=$(git write-tree)
rm "$GIT_INDEX_FILE"; unset GIT_INDEX_FILE
SNAP=$(git commit-tree "$WORK_TREE" -p HEAD -m "pi checkpoint <key>")
git update-ref refs/pi/checkpoints/<execution>/<key> "$SNAP"
```

`git status`, `git log` and `git diff` look the same to the agent before and after. The host then copies the new objects
out of the container into `data/snapshots/git/<repo>.git`; git deduplicates across checkpoints and executions, so a
checkpoint costs about what changed since the one before.

Restore into the branch's new, empty workspace:

```bash
git clone --no-checkout <snapshot store> /workspace
git checkout -B <branch> <HEAD at checkpoint>      # branch and HEAD as they were
git read-tree <WORK_TREE> && git checkout-index -a -f   # files as they were
git read-tree <INDEX_TREE>                         # staged vs unstaged as it was
git remote set-url origin <recorded remote URL>
```

| After restore | |
|---|---|
| Tracked files with uncommitted changes, untracked files, deletions | As at the checkpoint |
| Branch, `HEAD`, commits made before the checkpoint | As at the checkpoint |
| Staged vs unstaged | As at the checkpoint |
| Changes and commits made after the checkpoint | Not present; they stay in the old execution |
| Ignored files (`node_modules`, build output, `.env`) | Not present; the app's `onRestore` step rebuilds them |
| Remote side effects (push, PR, API calls) after the checkpoint | Not undone |

### 6.2 Chunks (directories that are not git repositories)

The same interface: files split into content-addressed chunks plus a manifest; unchanged files cost nothing on the next
checkpoint. Exclusions are listed by the app (`node_modules`, `.venv`, caches). Restore writes the manifest's files into
the new workspace, then runs `onRestore`.

### 6.3 What the app configures per workspace

```ts
// Sketch only.
snapshot: {
  method: "git" | "chunks",
  exclude?: string[],          // chunks; git uses .gitignore
  forceInclude?: string[],     // ignored files that must be kept; never credentials (I17)
  maxBytes: number,            // a checkpoint above it fails with a message
  onRestore?: string[],        // command run in the restored workspace, e.g. ["pnpm", "install"]
}
```

## 7. Phases

1. **B1 Plain checkpoints and branching.** `ctx.checkpoint` without a workspace, `branch` from any operation or
   checkpoint, seeded replay, session forks, records and links. Workflows without workspaces only.
2. **B2 Git snapshots.** Directory checkpoints with the git method, the snapshot store, restore before the first live
   operation, `onRestore`, the quiet-workspace rule.
3. **B3 Chunk snapshots.** The chunks method behind the same interface.
4. **B4 Retention.** Removing snapshot data of ended executions; design final in §11 (owner decisions, 2026-11-30). It
   does not wait for M4's rotation: a rotated-out database's executions are ended executions under the same rule.

## 8. Before B1 starts

- Confirm that every agent, child and wait outcome is readable in full after its run ended (I15 promises it; step
  results are in the run document, agent and child outcomes live in Durable task records).
- Confirm how a forked Durable conversation fits D9 (one conversation per execution) and the session index (M4).

## 9. Owner decisions this would add

| Item | Today | Would become |
|---|---|---|
| Triggers | manual, webhook, schedule, retry | + branch |
| I2 | A finished operation never runs again within a run | Also: an operation reused by a branch is not run again |
| I15 | Records stay readable after a run ends | Also: a branch's seed is read from them |
| New invariant | | A branch never changes its source execution; a workspace is restored before the first live operation |
| Storage | One SQLite database | Plus a snapshot store under `data/snapshots/` |

## 10. Open questions

- Submodules: a git snapshot records only the submodule commit. Snapshot each submodule too, or document the limit.
- Whether `branch` may change the input, and if so how reused results computed from the old input are marked.
- Branching inside a child run (nested branch points).
- First checkpoint of a large repository: store from scratch, or record `origin@<sha>` as the base and store only
  objects not on the remote (restore then needs the remote).

## 11. Retention of snapshot data (B4, final design)

Owner decisions, 2026-11-30. Implemented as MB4.

### What is kept

Snapshot data of a **running** execution is always kept. Snapshot data of an **ended** execution is kept while any of
these holds, and deleted otherwise:

- it ended less than the retention window ago: **30 days** by default, `openHost({ snapshotRetention: { days } })`;
- it is **pinned** (`pi-workflows snapshots pin <run-id>`, undone with `unpin`);
- a branch of it has not finished its restore (`wf:restore:*` not completed), so a branch never loses its source.

Within the window every checkpoint is kept; there is no thinning. There is no size cap.

### Removing early

- `pi-workflows snapshots drop <run-id>` and `POST /runs/:id/snapshots/drop`: removes the snapshot data of an ended,
  unpinned execution at once (refused for a running or pinned one, or one with a branch still restoring).
- `ctx.discardSnapshots()` in workflow code, for example after the merge step: marks the execution; its snapshot data
  is removed as soon as the execution **completes**. If it fails or is cancelled the mark is ignored and the window
  applies, because a failed run is the one most likely to be branched. The mark is stored like a step (I2, I3).

### When pruning runs

Automatically when the host opens and once a day after, plus `pi-workflows snapshots prune [--dry-run]`. A prune never
overlaps a capture or a restore: one writer process (I14), one lock in it.

### One place, readable by hand

Everything lives under `<database>.snapshots/`:

```
<database>.snapshots/
  catalog.json                         execution → workspace → checkpoints: key, method, size, created, pinned, state
  git/<workspace>.git                  bare repository; refs/pi/checkpoints/<execution>/<key>
  chunks/manifests/<execution>/<workspace>/<key>.json
  chunks/objects/<2 hex>/<hash>
```

`catalog.json` is a copy written by the host after every capture, drop and prune, and rebuilt from the durable records
at open, like the search index. `pi-workflows snapshots list` prints the same: size per execution and workspace, age,
pinned, removal date. Data deleted by hand is detected: a restore that misses it fails with "snapshot data missing", and
the next prune records it as removed.

### How data is deleted

References first, data second, so a crash leaves only garbage the next prune sweeps:

- git: delete the execution's `refs/pi/checkpoints/<execution>/*`, then `git gc --prune=now`; objects shared with kept
  checkpoints stay.
- chunks: delete the execution's manifests, then sweep chunk files no remaining manifest names.

### What the records show

The checkpoint and its small reference stay in the database (Durable cannot delete). A durable per-execution record
marks the data as removed, with the date and why (window, drop, discard, missing). `show` prints "snapshot data removed
on <date> (<why>)". A branch that needs a removed snapshot is refused with that message; branching from points that need
no workspace still works.
