// The viewer's shell: one of the three screens by the current route, and a plain link home.
import { useRoute } from "./router.ts";
import { Execution } from "./screens/Execution.tsx";
import { Executions } from "./screens/Executions.tsx";
import { Session } from "./screens/Session.tsx";

export function App() {
  const route = useRoute();
  return (
    <div className="app">
      <header className="app-bar">
        <a className="brand" href="/ui/">
          pi-workflows
        </a>
      </header>
      <main className="app-main">
        {route.name === "executions" ? (
          <Executions />
        ) : route.name === "execution" ? (
          <Execution key={route.id} id={route.id} />
        ) : route.name === "session" ? (
          <Session key={route.conversation} conversation={route.conversation} />
        ) : (
          <section className="screen">
            <h1>Not found</h1>
            <p>
              <a href="/ui/">Back to the executions</a>
            </p>
          </section>
        )}
      </main>
    </div>
  );
}
