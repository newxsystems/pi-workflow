# M6 review

Accepted on 2026-11-25. Scenarios by Sonnet 5.5, run by the coder in a fresh session; two reviews by Sonnet 5.5.

**Scenario run** (`m6-scenarios.md`): six bugs fixed. Workspace left root-owned after a crash; a timed-out step left its command
running; a killed `mcp pull` left its container; pending MCP calls hung on a broken connection; a loose auth folder was
accepted; `mcp login` hung after an early refusal (not listed in that report).

**First review:** 2 must fix (concurrent `mcp pull`s removed each other's container; a finished `copyOut` made the retry fail),
10 should fix (`.git`, OAuth lock, tokens not redacted, over-redaction, chown on every connection, maps never trimmed, partial
folders, `onError` closing shared servers, unbounded messages, lost auth file writes). All fixed, and control sequences are
stripped. **Second review** of these fixes: OAuth lock after pid reuse, directory bound of `copyOut`, redaction gaps. All
fixed; checked by the orchestrator by reading and by the coder's probes, not reviewed a third time.

**Checked by the orchestrator:** `pnpm check`, examples 01 to 06, 08 and 11 before the fixes; 01, 04, 06, 08 and 11 on the
merged tree; no container left, no foreign container changed.

**Not tested:** S14 a cleanup error reported and retried; S24 most hostile names; S25 a depth limit; S31 the 10 minute cap; S33
wrong or duplicate IDs, non-UTF-8, restart after a crash; S34 idle end and 20 first calls at once; S35 headers on a redirect;
S37 replayed code and login time limit; S39 all kill moments of the refresh lock (the lock was rewritten and probed
afterwards); S42 full token search; S44 (dropped by the owner). Never run against a real MCP service, a real OAuth sign-in or
a real model.

**Accepted limits:** a token rotated by the server but not yet saved at a kill needs a new `mcp login`; `copyOut` refuses links;
`chown -R` cut off after the root folder leaves its children root-owned; an oversized MCP message is recognised by pi-mcp's
message text.
