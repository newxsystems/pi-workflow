# pi-workflows

Durable AI workflows as plain TypeScript, on `@earendil-works/pi-durable`: one Node process, one SQLite file.

Status: M1 (core engine), M1b (execution records), M2 (triggers, HTTP, command line), M3 (agents, tools, environments), M4
(search, inspection, retry) and M5 (read-only web UI) accepted. See [docs/plan.md](docs/plan.md).

## The web UI

Attach it to an app file with one line:

```ts
import { webUi } from "./ui/index.ts";

export default defineApp({
  // …database, workflows, models, http
  ui: webUi(),
});
```

The bundle is built in memory with esbuild when the app loads; nothing is built into git and an app without `ui` loads no
React and no esbuild. `serve` prints one login link. The link's code works once and sets a cookie that stays valid until
the API token changes. The UI shows executions, the run tree and sessions; it never writes.

Run the example (a scripted model, no network, a schedule that starts the demo runs):

```
PI_WORKFLOWS_TOKEN=example-token node src/cli.ts serve examples/09-ui.ts
```

Open the printed `UI login:` link. Ctrl-C stops the server. The database is `data/example-09.sqlite`.
