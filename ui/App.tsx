// The viewer's shell: the session sidebar beside one of the three screens by the current route, and a plain link home.
import { useCallback } from "react";
import { useAppRoutes } from "./data.ts";
import { SidebarIcon } from "./icons.tsx";
import { useRoute } from "./router.ts";
import { Execution } from "./screens/Execution.tsx";
import { Executions } from "./screens/Executions.tsx";
import { Session } from "./screens/Session.tsx";
import { Sidebar } from "./sidebar/Sidebar.tsx";
import { useSidebarOpen } from "./sidebar/use-sidebar-open.ts";

export function App() {
  const route = useRoute();
  const appRoutes = useAppRoutes();
  const [sidebarOpen, setSidebarOpen] = useSidebarOpen();
  const closeSidebar = useCallback(() => setSidebarOpen(false), [setSidebarOpen]);
  return (
    <div className="app">
      <header className="app-bar">
        <button
          id="sidebar-button"
          type="button"
          className="sidebar-button"
          aria-label="Toggle the sidebar"
          aria-expanded={sidebarOpen}
          aria-controls="sidebar"
          onClick={() => setSidebarOpen(!sidebarOpen)}
        >
          <SidebarIcon />
        </button>
        <a className="brand" href="/ui/">
          pi-workflows
        </a>
        {appRoutes.length > 0 && (
          <nav className="app-nav" aria-label="App dashboards">
            {appRoutes.map((item) => (
              <a key={item.path} className="app-nav-link" href={item.path}>
                {item.label}
              </a>
            ))}
          </nav>
        )}
      </header>
      <div className="app-body">
        <Sidebar open={sidebarOpen} onClose={closeSidebar} />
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
    </div>
  );
}
