# M3 review

Reviewer: FIX, three findings. One accepted (5 below). Two rejected with evidence: tasks cannot run before the agent host is installed (`Harness.open`, `commit`, `root` and `configure` do not start scheduling in 1.6.0; only `resume`, `abort`, `signal` and the waits do), and two live steps in one session are refused by `engine/workflow.ts`.

Fixes sent to the coder:

1. [major, orchestrator] The absolute database path is stored in runs, agent steps and schedules; a moved database fails every later agent step (reproduced).
2. [major, orchestrator] `defineApp` and `serve` have no environments.
3. [minor, orchestrator] Refused and missing answers are counted separately, so a fourth chance exists (reproduced).
4. [minor, orchestrator] A model error or a turn limit gets a follow-up prompt, three times in total (reproduced).
5. [minor, reviewer] `verify` prepares the step again; a definition changed between two starts fails a healthy step.
6. [minor, orchestrator] The answer tools compare start times; a clock that is set back refuses a valid `finish`.
7. [minor, orchestrator] Unknown `environmentTools` and a tool listed twice are accepted; `create` falls back to the home directory.
8. [minor, orchestrator] Two comments are wrong.

Reproduced and fine: 87 random kills in three rounds (30 prompts each, none twice, none lost, every `op.ended` once), text-only answers, three refusals, JSON text, `finish` beside another tool, `give_up`, deadline and the next step in the same session, unknown agent, another agent or environment in a session, a tool of another agent, refused environments, cancel and close during a shell command, the command's variables.

Accepted after the fixes. Checked: 1 to 8 are fixed; another 65 random kills in three rounds, nothing lost or repeated; a moved database and a moved schedule go on.
Real call (owner's go-ahead, 2026-11-25, `opencode-go` / `deepseek-v4.1-flash`): one step, a host tool call, then `finish`; $0.0002; 2 minutes 9 seconds, not explained (0.7 s of it was our CPU time). The model sent the value as JSON text in a string, which `finish` accepts.
Known and left: a crash between a refused `finish` and its tool result counts that refusal twice.
