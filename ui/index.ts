// The Node side of the web UI: bundle the browser files with esbuild in memory and hand the page and assets to the host.
import { readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { buildSync } from "esbuild";
import type { WebUi, WebUiAsset } from "../src/host/http.ts";

const HERE = import.meta.dirname;

/**
 * Bundles `ui/main.tsx` and `ui/style.css` once; a failed build throws esbuild's message and the host does not start.
 * Every asset name carries its content hash and the page names them, so the browser may keep an asset for good and a
 * new build is fetched as soon as the page is.
 */
export function webUi(): WebUi {
  let outputs;
  try {
    outputs = buildSync({
      entryPoints: { main: join(HERE, "main.tsx"), style: join(HERE, "style.css") },
      outdir: "/ui",
      entryNames: "[name]-[hash]",
      assetNames: "[name]-[hash]",
      bundle: true,
      write: false,
      platform: "browser",
      format: "esm",
      target: ["es2022"],
      jsx: "automatic",
      minify: true,
      loader: { ".woff2": "file", ".woff": "file" },
      define: { "process.env.NODE_ENV": "\"production\"" },
      logLevel: "silent",
    }).outputFiles;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`The web UI bundle failed:\n${message}`);
  }
  const assets = new Map<string, WebUiAsset>();
  let page = readFileSync(join(HERE, "index.html"), "utf8");
  for (const file of outputs) {
    const name = basename(file.path);
    assets.set(`assets/${name}`, { type: contentType(name), body: file.contents });
    const entry = /^(main|style)-[^.]+(\.(?:js|css))$/.exec(name);
    if (entry !== null) page = page.replace(`/ui/assets/${entry[1]}${entry[2]}`, `/ui/assets/${name}`);
  }
  return { page, assets };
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
    default:
      return "application/octet-stream";
  }
}
