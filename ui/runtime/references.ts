// File references in a message's text: Markdown links with the `attachment:` scheme, shown where the message placed them.
export type FileReference = {
  readonly start: number;
  readonly end: number;
  readonly image: boolean;
  readonly label: string;
  readonly id: string;
};

export type ReferencePart =
  | { readonly kind: "text"; readonly text: string }
  | ({ readonly kind: "ref" } & FileReference);

const REFERENCE = /(!?)\[((?:\\.|[^\\\]\n])*)\]\(attachment:([A-Za-z0-9_-]+)\)/g;

/** Every `attachment:` reference in `text`, in order. */
export function fileReferences(text: string): FileReference[] {
  const found: FileReference[] = [];
  for (const match of text.matchAll(REFERENCE)) {
    const start = match.index;
    found.push({
      start,
      end: start + match[0].length,
      image: match[1] === "!",
      label: match[2]!.replace(/\\(.)/g, "$1"),
      id: match[3]!,
    });
  }
  return found;
}

/** `text` split into plain runs and the references `known` accepts (all of them without it). */
export function referenceParts(text: string, known?: (id: string) => boolean): ReferencePart[] {
  const parts: ReferencePart[] = [];
  let at = 0;
  for (const reference of fileReferences(text)) {
    if (known && !known(reference.id)) continue;
    if (reference.start > at) parts.push({ kind: "text", text: text.slice(at, reference.start) });
    parts.push({ kind: "ref", ...reference });
    at = reference.end;
  }
  if (at < text.length) parts.push({ kind: "text", text: text.slice(at) });
  return parts;
}

/** `text` with each reference shown as its bracketed name, for previews and titles. */
export function plainReferences(text: string): string {
  return referenceParts(text)
    .map((part) => (part.kind === "text" ? part.text : `[${part.label}]`))
    .join("");
}
