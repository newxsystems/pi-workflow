// Whether the sidebar is open: the wide window remembers its choice, the drawer is closed and forgets.
import { useCallback, useEffect, useState } from "react";
import { readOpen, writeOpen } from "./storage.ts";

const BESIDE = "(min-width: 900px)";

export function useSidebarOpen(): [boolean, (open: boolean) => void] {
  const [wide, setWide] = useState<boolean>(() => window.matchMedia(BESIDE).matches);
  const [stored, setStored] = useState<boolean>(() => readOpen() ?? true);
  // The drawer is never stored and starts closed, so a wide window's left-open sidebar cannot cover a phone.
  const [drawer, setDrawer] = useState(false);
  useEffect(() => {
    const query = window.matchMedia(BESIDE);
    const onChange = (event: MediaQueryListEvent): void => {
      setWide(event.matches);
      setDrawer(false);
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  const setOpen = useCallback(
    (next: boolean): void => {
      if (wide) {
        setStored(next);
        writeOpen(next);
      } else {
        setDrawer(next);
      }
    },
    [wide],
  );
  return [wide ? stored : drawer, setOpen];
}
