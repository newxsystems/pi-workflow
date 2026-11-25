// What the sidebar remembers between page loads: its expanded items, its filters and whether it is open.
const PREFIX = "pi-workflows.sidebar.";

function readText(name: string): string | null {
  try {
    return localStorage.getItem(PREFIX + name);
  } catch {
    // A browser that refuses storage still gets a sidebar with its defaults.
    return null;
  }
}

function writeText(name: string, value: string): void {
  try {
    localStorage.setItem(PREFIX + name, value);
  } catch {
    // Refused storage only loses a preference, never an answer.
  }
}

export function readExpanded(): Set<number> {
  const raw = readText("expanded");
  if (raw === null) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw); // our own array of execution IDs
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed.filter(
        (value): value is number => typeof value === "number" && Number.isInteger(value) && value > 0,
      ),
    );
  } catch {
    return new Set();
  }
}

export function writeExpanded(ids: ReadonlySet<number>): void {
  writeText("expanded", JSON.stringify([...ids]));
}

export function readAgents(): string[] {
  const raw = readText("agents");
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw); // our own array of agent names
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string => typeof value === "string" && value !== "");
  } catch {
    return [];
  }
}

export function writeAgents(names: readonly string[]): void {
  writeText("agents", JSON.stringify(names));
}

export function readSearch(): string {
  return (readText("search") ?? "").slice(0, 200);
}

export function writeSearch(text: string): void {
  writeText("search", text);
}

export function readRunning(): boolean {
  return readText("running") === "1";
}

export function writeRunning(value: boolean): void {
  writeText("running", value ? "1" : "0");
}

/** Undefined until the button was used once; the screen width then decides the first default. */
export function readOpen(): boolean | undefined {
  const value = readText("open");
  if (value === "1") return true;
  if (value === "0") return false;
  return undefined;
}

export function writeOpen(open: boolean): void {
  writeText("open", open ? "1" : "0");
}
