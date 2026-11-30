# MB3: chunk workspace snapshots

The owner asked for it on 2026-11-30. Design: `docs/future/branching.md` §6.2, §6.3, §11 (layout). Given to the MB2
session as a follow-up prompt: it already knows the code; read only this file, `docs/future/branching.md` §6.2, §6.3 and
§11, and what you changed in MB2. Report: `docs/reviews/mb3-coder.md` (at most 80 lines). No tests, no real model call, no
new dependency, no commit, no network. **Never touch `apps/`**.

## Goal

Directory checkpoints and restore for a workspace that is not a git repository, behind the same interface as MB2.

```ts
snapshots: {
  research: { method: "chunks", path: "/workspace", maxBytes: 200 * 1024 * 1024,
              exclude: ["node_modules", ".cache"], onRestore: ["npm", "ci"] },
}
```

## Rules

1. **Configuration.** `method: "chunks"` with `path`, `maxBytes`, `exclude?: string[]` (relative patterns: a path or a
   trailing `/**`; no `..`), `onRestore?`. `forceInclude` is a git option only; `openHost` refuses it for chunks, and
   refuses `exclude` for git.
2. **Capture** through the workspace handle: walk `path` (regular files, directories, symlinks kept as links, the
   executable bit kept; other kinds refused with a message), skip `exclude`, split each file into chunks of at most
   4 MiB named by their SHA-256, copy out only chunks the store does not have, and write a manifest (paths, modes, link
   targets, chunk lists, sizes). The total of files is checked against `maxBytes`. Moving files uses `copyOut`/`exec`;
   check its byte limits and split work so no single call exceeds them.
3. **Store.** `<database>.snapshots/chunks/objects/<first 2 hex>/<hash>` and
   `<database>.snapshots/chunks/manifests/<execution>/<workspace>/<key>.json`. Writes go to a temporary name and are
   renamed, so a crash never leaves a partial chunk or manifest under its final name. Writing an existing chunk is
   skipped.
4. **The reference** (the step value): method, workspace, the manifest's hash, the number of files and the total size.
5. **Restore**: as MB2 rule 8 with the same reserved key and timing: empty `path`, copy in the chunks the manifest names,
   rebuild every file, link and mode, verify each file's hash, then `onRestore`. A missing chunk or manifest fails with
   "snapshot data missing".
6. **Branching, records, events, `show`**: exactly as MB2, with the method shown.
7. **Catalog.** If MB2 did not already write `<database>.snapshots/catalog.json`, do not add it here; MB4 does.

## Invariants to trace

I2, I3 (a repeated capture or restore gives the same result), I13, I15, I17, I18. Crash points: in the middle of
copying chunks out; after chunks but before the manifest; in the middle of a restore.

## Work items

1. The chunk store and commands in their own file (for example `src/host/chunk-snapshots.ts`); the engine dispatches by
   method.
2. `examples/16-chunk-snapshots.ts`, same style as example 15 (its own folder-based environment kind, no Docker
   needed): a directory with nested folders, a symlink, an executable file, a large file (> 4 MiB) and an excluded
   folder; a checkpoint; a failing step; a branch that restores it exactly (contents, modes, link) without the excluded
   folder and with `onRestore` run; a second checkpoint that copies only changed chunks (print how many); a chunk deleted
   by hand making a restore fail with "snapshot data missing"; host closed and opened during a restore.

## Acceptance

1. `pnpm check` is clean; examples 01 to 06, 08, 09, 12 to 16 run. `data/` keeps every file that was there.
2. No `any`, no TODO, no tests, no new dependency, no change under `apps/`.
