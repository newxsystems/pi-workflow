// Markdown (CommonMark plus GitHub's tables, strikethrough, task lists and autolinks), rendered as React elements:
// raw HTML stays visible as text and links open only http, https and mailto.
import { Lexer, type Token, type Tokens } from "marked";
import { createElement, Fragment, memo, type ReactNode, useMemo } from "react";
import { CodeBlock } from "./Code.tsx";

const options = { gfm: true, breaks: true };

/** Named character references marked leaves encoded, for rendering with no document to decode them. */
const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  times: "×",
  divide: "÷",
  deg: "°",
  plusmn: "±",
  middot: "·",
  bull: "•",
  larr: "←",
  rarr: "→",
  uarr: "↑",
  darr: "↓",
  harr: "↔",
  rArr: "⇒",
  lArr: "⇐",
  hArr: "⇔",
  le: "≤",
  ge: "≥",
  ne: "≠",
  asymp: "≈",
  infin: "∞",
  minus: "−",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  sect: "§",
  para: "¶",
  check: "✓",
};
const decoded = new Map<string, string>();

/** Text with character references decoded, numeric and named, in one pass. */
function entities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(
    /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/g,
    (reference, decimal, hex, name) => {
      if (decimal !== undefined || hex !== undefined) {
        const code = decimal !== undefined ? Number(decimal) : Number.parseInt(hex, 16);
        return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
          ? "\ufffd"
          : String.fromCodePoint(code);
      }
      let value = decoded.get(reference);
      if (value === undefined) {
        value = NAMED[name] ?? reference;
        if (value !== reference) decoded.set(reference, value);
      }
      return value;
    },
  );
}

/** Links open only web and mail addresses; anything else (javascript:, relative paths) stays text. */
function safeHref(href: string, autolink?: boolean): string | undefined {
  const target = (autolink ? href : entities(href)).trim();
  return /^(https?:|mailto:)/i.test(target) ? target : undefined;
}

function leafText(token: Tokens.Text | Tokens.Generic): string {
  const raw = String(token.raw);
  const text = String(token.text);
  return raw === text ||
    raw.replace(/&#(?:\d{1,7}|[xX][0-9a-fA-F]{1,6});/g, (reference) => entities(reference)) === text
    ? entities(raw)
    : entities(text);
}

function inlineToken(token: Token, key: string, inLink = false): ReactNode {
  switch (token.type) {
    case "text":
      return token.tokens ? (
        <Fragment key={key}>{inline(token.tokens, key, inLink)}</Fragment>
      ) : (
        <Fragment key={key}>{token.escaped ? token.text : leafText(token)}</Fragment>
      );
    case "checkbox":
      return <input key={key} type="checkbox" checked={Boolean(token.checked)} disabled readOnly />;
    case "escape":
      return <Fragment key={key}>{token.text}</Fragment>;
    case "strong":
      return <strong key={key}>{inline(token.tokens, key, inLink)}</strong>;
    case "em":
      return <em key={key}>{inline(token.tokens, key, inLink)}</em>;
    case "del":
      return <del key={key}>{inline(token.tokens, key, inLink)}</del>;
    case "codespan":
      return <code key={key}>{token.text}</code>;
    case "br":
      return <br key={key} />;
    case "link": {
      if (/^\[\^[^\]]+\]$/.test(token.raw)) return <Fragment key={key}>{token.raw}</Fragment>;
      const href = inLink ? undefined : safeHref(token.href, token.autolink);
      const children = inline(token.tokens, key, true);
      return href ? (
        <a key={key} href={href} title={token.title ?? undefined} target="_blank" rel="noreferrer">
          {children}
        </a>
      ) : (
        <Fragment key={key}>{children}</Fragment>
      );
    }
    case "image": {
      // Remote images are not loaded: a link to them, named by their description.
      const href = inLink ? undefined : safeHref(token.href);
      const label = token.text || token.href;
      return href ? (
        <a key={key} href={href} title={token.title ?? undefined} target="_blank" rel="noreferrer">
          {label}
        </a>
      ) : (
        <Fragment key={key}>{label}</Fragment>
      );
    }
    default:
      return <Fragment key={key}>{token.raw}</Fragment>;
  }
}

function inline(tokens: readonly Token[] | undefined, key: string, inLink = false): ReactNode[] {
  return (tokens ?? []).map((token, index) => inlineToken(token, `${key}-${index}`, inLink));
}

function listItem(item: Tokens.ListItem, key: string): ReactNode {
  return (
    <li key={key} className={item.task ? "task" : undefined}>
      {item.tokens.map((child, index) => {
        const id = `${key}-${index}`;
        if (child.type === "checkbox")
          return <input key={id} type="checkbox" checked={Boolean(child.checked)} disabled readOnly />;
        if (child.type === "text") return <Fragment key={id}>{inlineToken(child, id)}</Fragment>;
        return block(child, id);
      })}
    </li>
  );
}

function block(token: Token, key: string): ReactNode {
  switch (token.type) {
    case "space":
      return null;
    case "def":
      return String(token.tag).startsWith("^") ? <p key={key}>{token.raw.trimEnd()}</p> : null;
    case "heading": {
      const tag = `h${Math.min(token.depth + 2, 6)}` as "h3" | "h4" | "h5" | "h6";
      return createElement(tag, { key }, inline(token.tokens, key));
    }
    case "paragraph":
    case "text":
      return <p key={key}>{token.tokens ? inline(token.tokens, key) : entities(token.text)}</p>;
    case "code":
      return <CodeBlock key={key} code={token.text} language={token.lang?.split(/\s/)[0] || undefined} />;
    case "blockquote":
      return (
        <blockquote key={key}>
          <div className="md">
            {/* marked's blockquote token carries its child tokens. */}
            {(token as Tokens.Blockquote).tokens.map((child, index) => block(child, `${key}-${index}`))}
          </div>
        </blockquote>
      );
    case "hr":
      return <hr key={key} />;
    case "list": {
      // A list token's items are list items; marked leaves them off its generic token type.
      const items = (token.items as Tokens.ListItem[]).map((item, index) => listItem(item, `${key}-${index}`));
      if (!token.ordered) return <ul key={key}>{items}</ul>;
      const start = typeof token.start === "number" ? token.start : 1;
      return (
        <ol key={key} start={start === 1 ? undefined : start}>
          {items}
        </ol>
      );
    }
    case "table": {
      // A table token has the header and rows marked's `Tokens.Table` names.
      const table = token as Tokens.Table;
      const align = (cell: Tokens.TableCell) => ({ className: `align-${cell.align ?? "left"}` });
      return (
        <div key={key} className="table-wrap">
          <table>
            <thead>
              <tr>
                {table.header.map((cell, index) => (
                  <th key={`${key}-head-${index}`} {...align(cell)}>
                    {inline(cell.tokens, `${key}-head-${index}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, rowIndex) => (
                <tr key={`${key}-row-${rowIndex}`}>
                  {row.map((cell, cellIndex) => (
                    <td key={`${key}-${rowIndex}-${cellIndex}`} {...align(cell)}>
                      {inline(cell.tokens, `${key}-${rowIndex}-${cellIndex}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "html": {
      // Raw HTML never renders: it stays text, line by line, and comments disappear as they do on GitHub.
      const text = String(token.text).trimEnd();
      if (/^<!--[\s\S]*-->$/.test(text)) return null;
      return (
        <p key={key}>
          {text.split("\n").map((line, index) => (
            <Fragment key={`${key}-${index}`}>
              {index > 0 && <br />}
              {line}
            </Fragment>
          ))}
        </p>
      );
    }
    default:
      return <p key={key}>{token.raw}</p>;
  }
}

/** One top-level block, parsed and rendered only when its source changes. */
const MarkdownBlock = memo(function MarkdownBlock({ source }: { source: string }) {
  return <>{Lexer.lex(source, options).map((token, index) => block(token, `b${index}`))}</>;
});

/** The sources of a message's top-level blocks, with link definitions appended to blocks that may use them. */
function splitMarkdown(text: string): string[] {
  const tokens = new Lexer(options).blockTokens(text.replace(/\r\n?/g, "\n"), []);
  const references = (token: Token) => token.type === "def" && !String(token.tag).startsWith("^");
  const definitions = tokens
    .filter(references)
    .map((token) => token.raw.trimEnd())
    .join("\n");
  return tokens
    .filter((token) => token.type !== "space" && !references(token))
    .map((token) => (definitions && token.raw.includes("[") ? `${token.raw}\n\n${definitions}` : token.raw));
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => splitMarkdown(text), [text]);
  return (
    <div className="md">
      {blocks.map((source, index) => (
        <MarkdownBlock key={index} source={source} />
      ))}
    </div>
  );
});
