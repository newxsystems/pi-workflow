# ME3: idle conversations

Asked for by the owner on 2027-01-01: a conversation that has answered everything stood in the UI as `waiting`, like a run that needs something.

1. A run is **idle** when all it waits for is the next message of a person in one of its sessions (`ctx.nextMessage`). With another wait, sleep,
   step, agent or child open it is not. For the engine it stays a waiting run: it can be paused, cancelled and woken by a reply.
2. The UI, the search and its counts, the CLI and the management tools say `idle` in place of `waiting`, and the search can filter by it.
3. Nothing new is stored in the run: the session's document already names the open wait (MC1).
