// Bundles a browser UI project in memory with esbuild into a WebUi page and hashed assets.
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { buildSync } from "esbuild";
import type { WebUi, WebUiAsset } from "./http.ts";

/** Inputs to `bundleUi`: one JS/TS/TSX entry, an optional CSS entry, and an optional HTML template. */
export type BundleUiOptions = {
  /** Mount path prefix without trailing slash, e.g. `"/app/harvest"`. */
  readonly basePath: string;
  /** Absolute path to the browser entry module. */
  readonly main: string;
  /** Optional absolute path to a CSS entry file. */
  readonly style?: string;
  /** Optional HTML file path; when omitted a minimal HTML shell is generated. */
  readonly html?: string;
  /** Document title used when generating the default HTML shell. */
  readonly title?: string;
};

const BASE_PATH = /^\/[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/;

/**
 * Bundles a browser dashboard once into memory; a failed build throws esbuild's message so the host does not start.
 * Asset filenames carry a content hash, allowing immutable caching while the HTML page itself stays uncached.
 */
export function bundleUi(options: BundleUiOptions): WebUi {
  if (!BASE_PATH.test(options.basePath)) {
    throw new Error(`bundleUi() needs a basePath like "/app/name", got "${options.basePath}"`);
  }
  const entryPoints: Record<string, string> = { main: options.main };
  if (options.style !== undefined) entryPoints["style"] = options.style;
  let outputs;
  try {
    outputs = buildSync({
      entryPoints,
      outdir: options.basePath,
      publicPath: `${options.basePath}/assets/`,
      entryNames: "[name]-[hash]",
      assetNames: "[name]-[hash]",
      bundle: true,
      write: false,
      platform: "browser",
      format: "esm",
      target: ["es2022"],
      jsx: "automatic",
      minify: true,
      loader: { ".woff2": "file", ".woff": "file", ".png": "file", ".svg": "file" },
      define: { "process.env.NODE_ENV": "\"production\"" },
      logLevel: "silent",
    }).outputFiles;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Bundling UI for "${options.basePath}" failed:\n${message}`);
  }
  const assets = new Map<string, WebUiAsset>();
  let mainFile: string | undefined;
  let styleFile: string | undefined;
  for (const file of outputs) {
    const name = basename(file.path);
    assets.set(`assets/${name}`, { type: contentType(name), body: file.contents });
    if (/^main-[^.]+\.js$/.test(name)) mainFile = name;
    else if (/^style-[^.]+\.css$/.test(name)) styleFile = name;
  }
  if (mainFile === undefined) {
    throw new Error(`Bundling UI for "${options.basePath}" produced no main.js output`);
  }
  const page = buildPage(options, mainFile, styleFile);
  return { page, assets };
}

function buildPage(options: BundleUiOptions, mainFile: string, styleFile: string | undefined): string {
  const mainUrl = `${options.basePath}/assets/${mainFile}`;
  const styleUrl = styleFile === undefined ? undefined : `${options.basePath}/assets/${styleFile}`;
  if (options.html !== undefined) {
    let page = readFileSync(options.html, "utf8");
    page = page.replace(`${options.basePath}/assets/main.js`, mainUrl);
    if (styleUrl !== undefined) page = page.replace(`${options.basePath}/assets/style.css`, styleUrl);
    return page;
  }
  const title = escapeHtml(options.title ?? "pi-workflows");
  const styleTag = styleUrl === undefined ? "" : `\n    <link rel="stylesheet" href="${styleUrl}" />`;
  return (
    `<!doctype html>\n` +
    `<html lang="en">\n` +
    `  <head>\n` +
    `    <meta charset="utf-8" />\n` +
    `    <meta name="viewport" content="width=device-width, initial-scale=1" />\n` +
    `    <meta name="color-scheme" content="light dark" />\n` +
    `    <link rel="icon" href="data:," />\n` +
    `    <title>${title}</title>${styleTag}\n` +
    `    <script type="module" src="${mainUrl}"></script>\n` +
    `  </head>\n` +
    `  <body>\n` +
    `    <div id="root"></div>\n` +
    `  </body>\n` +
    `</html>\n`
  );
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;");
}

function contentType(name: string): string {
  switch (extname(name)) {
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".woff2":
      return "font/woff2";
    case ".woff":
      return "font/woff";
    case ".png":
      return "image/png";
    case ".svg":
      return "image/svg+xml; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}
