// The viewer's three routes, kept in sync with `history.pushState`; no router dependency.
import { useSyncExternalStore } from "react";

export type Route =
  | { name: "executions" }
  | { name: "execution"; id: number }
  | { name: "session"; conversation: number }
  | { name: "unknown" };

function parse(path: string): Route {
  if (path === "/ui" || path === "/ui/") return { name: "executions" };
  const execution = /^\/ui\/e\/(\d+)\/?$/.exec(path);
  if (execution?.[1] !== undefined) return { name: "execution", id: Number(execution[1]) };
  const session = /^\/ui\/c\/(\d+)\/?$/.exec(path);
  if (session?.[1] !== undefined) return { name: "session", conversation: Number(session[1]) };
  return { name: "unknown" };
}

let current: Route = parse(location.pathname);
const listeners = new Set<() => void>();

function announce(): void {
  current = parse(location.pathname);
  for (const listener of [...listeners]) listener();
}

/** Moves to a path with `pushState`; `replace` keeps the current history entry instead. */
export function navigate(path: string, replace = false): void {
  if (path === location.pathname) return;
  if (replace) history.replaceState(undefined, "", path);
  else history.pushState(undefined, "", path);
  announce();
}

/** The current route; a `popstate` recomputes it. */
export function useRoute(): Route {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}

/** Intercepts plain clicks on links inside the viewer and routes them without a page load. */
export function installLinkRouting(): () => void {
  const onPopState = () => announce();
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    const target = event.target;
    const anchor = target instanceof Element ? target.closest("a") : null;
    const href = anchor?.getAttribute("href");
    if (href === null || href === undefined || !href.startsWith("/ui/")) return;
    event.preventDefault();
    navigate(href);
  };
  window.addEventListener("popstate", onPopState);
  document.addEventListener("click", onClick);
  return () => {
    window.removeEventListener("popstate", onPopState);
    document.removeEventListener("click", onClick);
  };
}
