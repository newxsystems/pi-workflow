# MB2: git workspace snapshots

The owner asked for it on 2026-11-30. Design: `docs/future/branching.md` §3, §5, §6.1, §6.3. Starts after MR1 is accepted,
on top of MB1 and MR1.

Read `AGENTS.md`, `docs/plan.md`, the sections "Durable 1.6.0 facts" of `docs/tasks/m1-core.md` and
`docs/tasks/m3-agents.md`, `docs/future/branching.md`, `docs/tasks/mb1-branching.md`, this file, then every file in
`src/engine/`, `src/host/host.ts`, `src/host/local-environment.ts`, `src/host/docker/`, `src/cli.ts`, and
`examples/11-docker.ts` and `examples/13-branching.ts`. One task, one session. Report: `docs/reviews/mb2-coder.md` (at
most 100 lines). No tests, no real model call, no new dependency, no commit, no network (no image pull). **Never touch
`apps/`**: it has the owner's uncommitted work.

## Goal

A branch of an execution whose agents changed files in a workspace starts with that workspace as it was at the last
directory checkpoint, instead of being refused (MB1 rule 3).

```ts
const REPO: EnvironmentReference = { kind: "docker", image: "node:24", workspace: "repo" };
await ctx.agent("code-1", { agent: "coder", session: "coder", environment: REPO, prompt, schema: Code });
await ctx.checkpoint("after-code-1", { environment: REPO });     // + git snapshot of workspace "repo"
```

```ts
openHost({
  ...,
  snapshots: {
    repo: { method: "git", path: "/workspace", maxBytes: 200 * 1024 * 1024, onRestore: ["pnpm", "install"] },
  },
});
```

## Rules

1. **Configuration** per workspace name in `openHost({ snapshots })`: `method: "git"` (MB3 adds `"chunks"`), `path`
   (absolute, the repository root inside the workspace, default `/workspace`), `maxBytes` (required, integer ≥ 1),
   `forceInclude?: string[]` (ignored paths to keep; relative, no `..`), `onRestore?: string[]` (argv). `openHost`
   refuses anything else.
2. **Which environments.** Only a kind whose every execution gets its own, initially empty workspace can be snapshotted
   and restored. Such a kind says so with a new field on `EnvironmentDefinition`; `docker` sets it, `local` does not.
3. **`ctx.checkpoint(key, { environment })`** is a directory checkpoint: an inline step (at least once, I3) whose stored
   value is the snapshot reference. It fails with a clear message when: the workspace has no `snapshots` entry; its kind
   cannot snapshot; a live agent operation of this execution has a session on that workspace; `git` is missing in the
   workspace or `path` is not a repository; the snapshot is above `maxBytes`. A plain `ctx.checkpoint(key)` is unchanged.
4. **Capture** inside the workspace, through `StepInfo.workspace(...)`'s `exec`/`copyOut`, with the commands of
   `docs/future/branching.md` §6.1: the real index's tree (`git write-tree`), the working tree through a temporary
   `GIT_INDEX_FILE` (tracked and untracked, `.gitignore` respected, `forceInclude` added with `-f`), a commit object with
   `HEAD` as parent (none when the repository has no commit yet), and the hidden ref
   `refs/pi/checkpoints/<execution>/<key>`. The user's branch, index, `HEAD` and files are not changed. Then a bundle of
   that ref, excluding the previous checkpoint commit of the same execution and workspace when there is one, is copied
   out and fetched into the host store.
5. **Host store**: `<database>.snapshots/git/<workspace>.git`, one bare repository per workspace name, created on first
   use; host `git` runs with `node:child_process` (argv, never a shell string). Fetching the same bundle twice is
   harmless.
6. **The reference** (the step's value): method, workspace name, the checkpoint commit, the index tree, the `HEAD` commit
   or null, the branch name or null (detached), the `origin` URL with any user and password removed, or null, and the
   bundle size. Never a credential (I17).
7. **Branching** replaces MB1 rule 3's refusal:
   - A workspace is **used before the branch point** when a session attached to it has a reused agent operation, in the
     run or in a reused child.
   - Each such workspace needs a directory checkpoint among the reused operations that comes **after** the last reused
     operation that used it; otherwise the branch is refused with a message naming the workspace and the operation.
   - The branch records, in its start commit, the workspaces to restore and their references.
8. **Restore** happens before the branch's first live operation, as an engine step under the reserved key
   `wf:restore:<workspace>`, at least once: empty the workspace path, make a bundle of the checkpoint ref from the host
   store, copy it in, then `git clone --no-checkout`, check out the recorded branch at the recorded `HEAD` (or detached,
   or an unborn branch), `read-tree` + `checkout-index -a -f` of the working tree, `read-tree` of the index tree, set or
   remove `origin` as recorded, and keep the checkpoint ref so later checkpoints of the branch are incremental. Then
   `onRestore` runs in `path`; a non-zero exit fails the step. A failed restore fails the branch run with the message.
9. **Records.** Events `snapshot.created` (workspace, key, bytes) and `workspace.restored` (workspace, from key, source
   run). `show` marks directory checkpoints with their workspace and size, and the restore steps.
10. **MR1.** A reminder turn is an agent operation like any other for rule 3's "live agent operation on that workspace".

## Invariants to trace

I2, I3 (a repeated capture or restore after a crash gives the same result), I11, I13 (the reference is far below
256 KiB), I15, I17 (no credential in the reference, the store or a log), I18. Plus a crash at each point: after the
commit object is written in the workspace but before the step is stored; after copy-out but before the fetch; in the
middle of a restore; after the restore but before `onRestore` ends.

## Work items

1. The engine: directory checkpoints, the branch check, the restore step. Snapshot code in its own files (for example
   `src/engine/snapshots.ts` for the engine side, `src/host/git-snapshots.ts` for the host store and commands).
2. `src/host/host.ts`: the `snapshots` option and its checks. `src/host/docker/`: the new kind field.
   `src/engine/environments.ts`: the field. `src/index.ts`: export new public types.
3. `src/cli.ts`: `show` as in rule 9.
4. `examples/15-git-snapshots.ts`, scripted model, no network, its own fresh database and folders under `data/`, removes
   only those, ends by itself. It defines its own small environment kind for the example (a fresh host directory per
   execution and workspace under its `data/` folder, with the new field set), so it needs no Docker. It prints and checks:
   a repository with a commit, an agent (scripted) that edits a tracked file, adds an untracked file and stages one
   change, then a directory checkpoint; a later step that fails; a branch from it that finds the workspace exactly as at
   the checkpoint (file contents, untracked file present, staged change still staged, `HEAD` and branch) and the old
   workspace untouched; an ignored file absent and `onRestore` recreating it; a second checkpoint in the branch that is
   incremental (smaller bundle); refusals: no checkpoint after the last use, a workspace without `snapshots`, a `local`
   environment; the host closed and opened in the middle of a branch's restore, still correct; `show` of both.
   When Docker and the `node:24` image are present (as in example 11), it also runs one capture and one restore against
   the `docker` kind; otherwise it says it skipped that part.
5. Nothing else. `README.md` and `docs/plan.md` are written by the orchestrator.

## Out

Chunk snapshots (MB3), cleanup of snapshot data, submodule contents, restoring into the same execution, a UI for
snapshots, storing snapshots anywhere but the host store.

## Acceptance

1. `pnpm check` is clean; examples 01 to 06, 08, 09, 12, 13, 14 and 15 run. `data/` keeps every file that was there.
2. The invariants above hold; the report names the code for each, and what a crash leaves at each listed point.
3. No `any`, no TODO, no tests, no new dependency, no change under `apps/`.
