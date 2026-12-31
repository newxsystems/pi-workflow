# Rules for this repository

Read `docs/plan.md` before any work, and the current task file in `docs/tasks/`.

## Scope

- Work only inside this repository. Never modify, or run commands that change, any other directory.
- No network calls except installing the pinned packages. No real model calls, keys or paid tokens in examples.
- **Write no tests** (owner decision): no test files, test helpers, test scripts, mutation checks or kill scripts, in the
  repository or outside it. Spend the effort on the code and on reading it again.
  One exception (owner, 2026-12-31): the orchestrator, never the coder or the reviewer, may kill a running host from a
  script outside the repository to check pause (MP1) and subagents (MS1).
- Build only what the task file names. No extra options, layers, or features.
- Do not commit, push, add remotes, or change git configuration.

## Code

- TypeScript run directly by Node 24. Erasable syntax only: no `enum`, `namespace`, parameter properties.
- Top-level imports only, with `.ts` extensions for local files.
- No `any`. Tagged unions for states and results. Casts only with a short comment saying why.
- Check `node_modules` types for external APIs; never guess.
- One concept per file, with a first-line comment saying what the file is for. Short functions. Comments explain why.
- Exact dependency versions. Install with `pnpm install --ignore-scripts`.
- If a requirement is wrong or impossible, say so in the report instead of working around it.

## Before you report

- Run `pnpm check` and every example in `examples/`, and read the full output. Report failures as failures.
- Read every file you changed from top to bottom once more.

## Reviewing

- The question is whether the plan and the task file were implemented correctly. If they were, the verdict is `PASS`.
- Change nothing, write no files, tests or scripts. The orchestrator already ran `pnpm check` and the examples.
- Read only what the prompt names. Open Durable's types only to settle a concrete suspicion, with `grep`, never whole files.
- Answer with findings only: file, line, the sequence that goes wrong, severity `blocker`, `major` or `minor`. Say nothing
  about what holds. No findings you cannot prove.
