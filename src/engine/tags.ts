// Tag limits shared by workflow definitions, starts, child runs, sessions and ctx.tag().
export const MAX_TAGS = 32;
export const MAX_TAG_VALUE = 256;

const TAG_KEY = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

/** The problem with one tag, or undefined when it is valid. */
export function tagProblem(key: string, value: unknown): string | undefined {
  if (!TAG_KEY.test(key)) {
    return `Tag key "${key}" must match [a-z0-9][a-z0-9_.-]{0,63}`;
  }
  if (typeof value !== "string" || value.length < 1 || value.length > MAX_TAG_VALUE) {
    return `Tag "${key}" must be a string of 1 to ${MAX_TAG_VALUE} characters`;
  }
  return undefined;
}

/** The problem with a whole tag set, or undefined when it is valid. */
export function tagsProblem(tags: Record<string, string>): string | undefined {
  const entries = Object.entries(tags);
  if (entries.length > MAX_TAGS) {
    const extra = entries[MAX_TAGS];
    return `Tag "${extra?.[0] ?? "?"}" would make more than ${MAX_TAGS} tags on this run`;
  }
  for (const [key, value] of entries) {
    const problem = tagProblem(key, value);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/** Tags from later sources replace tags from earlier ones. */
export function mergeTags(...sources: readonly Record<string, string>[]): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const source of sources) {
    for (const [key, value] of Object.entries(source)) merged[key] = value;
  }
  return merged;
}
