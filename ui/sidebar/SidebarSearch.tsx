// The sidebar's search: one text field that asks 200 ms after the last key and is cleared by Escape.
import { useEffect, useRef, useState } from "react";

const MAX_LENGTH = 200;

export function SidebarSearch({ initial, onText }: { initial: string; onText: (text: string) => void }) {
  const [draft, setDraft] = useState(initial);
  const latest = useRef(onText);
  latest.current = onText;
  useEffect(() => {
    const timer = setTimeout(() => latest.current(draft), 200);
    return () => clearTimeout(timer);
  }, [draft]);
  return (
    <div className="sidebar-search">
      <input
        id="sidebar-search"
        type="search"
        value={draft}
        maxLength={MAX_LENGTH}
        placeholder="Search name…"
        aria-label="Search leads and workflow executions"
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          // The first Escape clears the search; with nothing to clear it reaches the drawer's own handler.
          if (event.key !== "Escape" || draft === "") return;
          event.preventDefault();
          event.stopPropagation();
          setDraft("");
          latest.current("");
        }}
      />
    </div>
  );
}
