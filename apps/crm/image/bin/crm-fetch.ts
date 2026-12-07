// Fetches up to 10 URLs with curl and Playwright, saving HTML, visible text and structured page facts under /workspace/shared/pages/.
import { readFile, writeFile } from "node:fs/promises";
import {
  appendIndex,
  closeBrowser,
  DESKTOP_UA,
  detectBlocked,
  ensureSharedDirs,
  findIndexed,
  isoNow,
  normalizeUrl,
  PAGES_DIR,
  printResult,
  pw,
  pwEval,
  runProcess,
  startDeadline,
  urlKey,
} from "./shared.ts";

const MAX_URLS = 10;

type LinkFact = { readonly text: string; readonly href: string };
type ImageFact = {
  readonly src: string;
  readonly alt: string;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly displayedWidth: number;
  readonly displayedHeight: number;
};
type FormFact = {
  readonly action: string;
  readonly fields: number;
  readonly requiredFields: number;
  readonly labels: readonly string[];
};
type SocialFact = { readonly platform: string; readonly href: string };

type BrowserPageData = {
  readonly finalUrl: string;
  readonly title: string;
  readonly metaDescription: string | null;
  readonly viewport: string | null;
  readonly generator: string | null;
  readonly h1: readonly string[];
  readonly h2: readonly string[];
  readonly links: readonly LinkFact[];
  readonly images: readonly ImageFact[];
  readonly forms: readonly FormFact[];
  readonly telLinks: readonly string[];
  readonly mailtoLinks: readonly string[];
  readonly emails: readonly string[];
  readonly socials: readonly SocialFact[];
  readonly footerText: string;
  readonly innerText: string;
};

type PageRecord = {
  readonly url: string;
  readonly finalUrl: string;
  readonly httpStatus: number | null;
  readonly fetchedAt: string;
  readonly blocked: string | null;
  readonly title: string;
  readonly metaDescription: string | null;
  readonly viewport: string | null;
  readonly generator: string | null;
  readonly h1: readonly string[];
  readonly h2: readonly string[];
  readonly links: readonly LinkFact[];
  readonly images: readonly ImageFact[];
  readonly forms: readonly FormFact[];
  readonly telLinks: readonly string[];
  readonly mailtoLinks: readonly string[];
  readonly emails: readonly string[];
  readonly socials: readonly SocialFact[];
  readonly footerText: string;
  readonly browserError?: string;
};

const PAGE_EXTRACT_JS = `
  const clean = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const meta = (name) => {
    const el = document.querySelector('meta[name="' + name + '" i]');
    const content = el ? el.getAttribute("content") : null;
    return content !== null ? content.trim() : null;
  };
  const innerText = (document.body ? document.body.innerText : "").slice(0, 200000);
  const h1 = [...document.querySelectorAll("h1")].map((e) => clean(e.innerText)).filter(Boolean).slice(0, 20);
  const h2 = [...document.querySelectorAll("h2")].map((e) => clean(e.innerText)).filter(Boolean).slice(0, 20);
  const host = location.hostname.replace(/^www\\./i, "").toLowerCase();

  const internal = [];
  const external = [];
  const seenLink = new Set();
  const telSet = new Set();
  const mailtoSet = new Set();
  const socialMap = new Map();
  const socialPlatform = (href) => {
    let h = "";
    try { h = new URL(href).hostname.replace(/^www\\./i, "").toLowerCase(); } catch { return null; }
    if (h === "facebook.com" || h.endsWith(".facebook.com") || h === "fb.com") return "facebook";
    if (h === "instagram.com" || h.endsWith(".instagram.com")) return "instagram";
    if (h === "linkedin.com" || h.endsWith(".linkedin.com")) return "linkedin";
    if (h === "wa.me" || h === "whatsapp.com" || h.endsWith(".whatsapp.com")) return "whatsapp";
    if (h === "youtube.com" || h.endsWith(".youtube.com") || h === "youtu.be") return "youtube";
    if (h === "x.com" || h === "twitter.com" || h.endsWith(".twitter.com")) return "x";
    if (h === "yelp.com" || h.endsWith(".yelp.com")) return "yelp";
    return null;
  };

  for (const a of document.querySelectorAll("a[href]")) {
    const rawHref = (a.getAttribute("href") || "").trim();
    if (!rawHref || rawHref.startsWith("#") || /^javascript:/i.test(rawHref)) continue;
    if (/^tel:/i.test(rawHref)) {
      const num = decodeURIComponent(rawHref.slice(4)).trim();
      if (num) telSet.add(num);
      continue;
    }
    if (/^mailto:/i.test(rawHref)) {
      const addr = decodeURIComponent(rawHref.slice(7).split("?")[0] || "").trim().toLowerCase();
      if (addr) mailtoSet.add(addr);
      continue;
    }
    let href = rawHref;
    try { href = new URL(rawHref, location.href).href; } catch { continue; }
    const plat = socialPlatform(href);
    if (plat && !socialMap.has(href)) socialMap.set(href, { platform: plat, href });
    const key = href;
    if (seenLink.has(key)) continue;
    seenLink.add(key);
    const entry = { text: clean(a.innerText || a.getAttribute("aria-label") || "").slice(0, 120), href };
    let linkHost = "";
    try { linkHost = new URL(href).hostname.replace(/^www\\./i, "").toLowerCase(); } catch {}
    if (linkHost === host) internal.push(entry);
    else external.push(entry);
  }

  const links = internal.concat(external).slice(0, 200);
  const images = [...document.querySelectorAll("img")].slice(0, 100).map((img) => {
    const rect = img.getBoundingClientRect();
    return {
      src: img.currentSrc || img.getAttribute("src") || "",
      alt: clean(img.getAttribute("alt") || "").slice(0, 160),
      naturalWidth: img.naturalWidth || 0,
      naturalHeight: img.naturalHeight || 0,
      displayedWidth: Math.round(rect.width),
      displayedHeight: Math.round(rect.height),
    };
  });

  const labelFor = (el, form) => {
    const id = el.getAttribute("id");
    if (id) {
      const lbl = form.querySelector('label[for="' + CSS.escape(id) + '"]');
      if (lbl && clean(lbl.innerText)) return clean(lbl.innerText).slice(0, 80);
    }
    const parentLabel = el.closest("label");
    if (parentLabel && clean(parentLabel.innerText)) return clean(parentLabel.innerText).slice(0, 80);
    return clean(el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name") || "").slice(0, 80);
  };

  const forms = [...document.querySelectorAll("form")].slice(0, 20).map((form) => {
    const controls = [...form.querySelectorAll("input, textarea, select")].filter((el) => {
      const t = (el.getAttribute("type") || "").toLowerCase();
      return t !== "hidden" && t !== "submit" && t !== "button" && t !== "reset" && t !== "image";
    });
    let requiredFields = 0;
    const labels = [];
    for (const el of controls) {
      if (el.required || el.getAttribute("aria-required") === "true") requiredFields++;
      const l = labelFor(el, form);
      if (l) labels.push(l);
    }
    const rawAction = form.getAttribute("action") || "";
    let action = rawAction;
    try { action = rawAction ? new URL(rawAction, location.href).href : location.href; } catch {}
    return { action, fields: controls.length, requiredFields, labels: labels.slice(0, 30) };
  });

  const emailMatches = innerText.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}/g) || [];
  const emails = [...new Set(emailMatches.map((e) => e.toLowerCase()))].slice(0, 30);
  const footerEl = document.querySelector("footer");
  const footerText = footerEl && clean(footerEl.innerText)
    ? clean(footerEl.innerText).slice(0, 1500)
    : innerText.trim().slice(-500);

  return {
    finalUrl: location.href,
    title: clean(document.title),
    metaDescription: meta("description"),
    viewport: meta("viewport"),
    generator: meta("generator"),
    h1,
    h2,
    links,
    images,
    forms,
    telLinks: [...telSet].slice(0, 20),
    mailtoLinks: [...mailtoSet].slice(0, 20),
    emails,
    socials: [...socialMap.values()].slice(0, 20),
    footerText,
    innerText,
  };
`;

type CurlInfo = { readonly httpStatus: number | null; readonly finalUrl: string; readonly error?: string };

async function curlPage(url: string, htmlPath: string): Promise<CurlInfo> {
  const result = await runProcess(
    "curl",
    ["-sSL", "-m", "30", "-A", DESKTOP_UA, "-o", htmlPath, "-w", "%{http_code}\n%{url_effective}", url],
    35_000,
  );
  const lines = result.stdout.trim().split(/\r?\n/);
  const code = Number(lines[0] ?? "");
  const httpStatus = Number.isInteger(code) && code > 0 ? code : null;
  const finalUrl = lines[1]?.trim() || url;
  if (!result.ok && httpStatus === null) {
    await writeFile(htmlPath, "", "utf8");
    return { httpStatus: null, finalUrl, error: result.timedOut ? "curl timed out" : `curl exit ${String(result.exitCode)}` };
  }
  return { httpStatus, finalUrl };
}

function summarizeRecord(record: PageRecord, key: string, cached: boolean): string {
  const flags = [
    record.blocked ? `blocked:${record.blocked}` : "",
    record.browserError ? `not read:${record.browserError}` : "",
    cached ? "cached" : "",
  ].filter(Boolean);
  const statusTag = [String(record.httpStatus ?? "err"), ...flags].join(" ");
  const firstH1 = record.h1[0] ? record.h1[0].slice(0, 50) : "-";
  const emails = [...new Set([...record.mailtoLinks, ...record.emails])].slice(0, 3);
  const socials = [...new Set(record.socials.map((s) => s.platform))];
  const parts = [`[${statusTag}] ${record.finalUrl}`];
  // Empty facts from a failed browser read must not look like a page without links, forms or emails.
  if (record.browserError) {
    parts.push("the browser could not read this page: its facts are unknown, not empty; read it yourself");
  } else {
    parts.push(
      `title: ${record.title.slice(0, 60) || "-"} | h1: ${firstH1} | links:${String(record.links.length)} imgs:${String(record.images.length)} forms:${String(record.forms.length)}`,
    );
  }
  const contacts: string[] = [];
  if (emails.length > 0) contacts.push(`emails:${emails.join(",")}`);
  if (record.telLinks.length > 0) contacts.push(`tel:${record.telLinks.slice(0, 2).join(",")}`);
  if (socials.length > 0) contacts.push(`socials:${socials.join(",")}`);
  if (contacts.length > 0) parts.push(contacts.join(" | "));
  parts.push(`files: pages/${key}.{html,txt,json}`);
  return parts.join("\n");
}

async function main(): Promise<void> {
  startDeadline();
  const rawArgs = process.argv.slice(2);
  if (rawArgs.length === 0 || rawArgs.length > MAX_URLS) {
    process.stderr.write(`usage: crm-fetch <url> [<url> ...] (1 to ${String(MAX_URLS)} URLs)\n`);
    process.exit(1);
  }
  await ensureSharedDirs();

  const urls: string[] = [];
  for (const raw of rawArgs) {
    try {
      urls.push(normalizeUrl(raw));
    } catch {
      process.stderr.write(`invalid URL: ${raw}\n`);
      process.exit(1);
    }
  }

  const summaries: string[] = [];
  const toFetch: { readonly url: string; readonly key: string; readonly index: number }[] = [];
  const queuedKeys = new Set<string>();

  for (const [index, url] of urls.entries()) {
    const key = urlKey(url);
    if (queuedKeys.has(key)) continue;
    const indexed = await findIndexed("page", url);
    if (indexed !== null) {
      try {
        const raw = await readFile(`${PAGES_DIR}/${key}.json`, "utf8");
        // Stored by this script with the PageRecord structure.
        const record = JSON.parse(raw) as PageRecord;
        // A page the browser failed to read is fetched again; only a real read is reused.
        if (record.browserError === undefined) {
          summaries[index] = summarizeRecord(record, key, true);
          queuedKeys.add(key);
          continue;
        }
      } catch {
        // Stored JSON missing: fall through and fetch cleanly.
      }
    }
    queuedKeys.add(key);
    toFetch.push({ url, key, index });
  }

  if (toFetch.length > 0) {
    await closeBrowser();
    let browserOpen = false;
    try {
      for (const item of toFetch) {
        const htmlPath = `${PAGES_DIR}/${item.key}.html`;
        const txtPath = `${PAGES_DIR}/${item.key}.txt`;
        const jsonPath = `${PAGES_DIR}/${item.key}.json`;
        const fetchedAt = isoNow();
        const curl = await curlPage(item.url, htmlPath);

        const nav = browserOpen ? await pw(["goto", item.url]) : await pw(["open", item.url]);
        if (nav.ok) {
          browserOpen = true;
        } else {
          await closeBrowser();
          browserOpen = false;
        }
        const extracted = nav.ok ? await pwEval<BrowserPageData>(PAGE_EXTRACT_JS) : null;

        let record: PageRecord;
        if (extracted !== null && extracted.ok) {
          const data = extracted.value;
          const blocked = detectBlocked(data.innerText, data.title, data.finalUrl);
          await writeFile(txtPath, data.innerText, "utf8");
          record = {
            url: item.url,
            finalUrl: data.finalUrl || curl.finalUrl,
            httpStatus: curl.httpStatus,
            fetchedAt,
            blocked,
            title: data.title,
            metaDescription: data.metaDescription,
            viewport: data.viewport,
            generator: data.generator,
            h1: data.h1,
            h2: data.h2,
            links: data.links,
            images: data.images,
            forms: data.forms,
            telLinks: data.telLinks,
            mailtoLinks: data.mailtoLinks,
            emails: data.emails,
            socials: data.socials,
            footerText: data.footerText,
          };
        } else {
          const browserError = !nav.ok
            ? (nav.timedOut ? "browser open/goto timed out" : `browser exit ${String(nav.exitCode)}`)
            : (extracted?.error ?? "browser eval failed");
          await writeFile(txtPath, "", "utf8");
          record = {
            url: item.url,
            finalUrl: curl.finalUrl,
            httpStatus: curl.httpStatus,
            fetchedAt,
            blocked: null,
            title: "",
            metaDescription: null,
            viewport: null,
            generator: null,
            h1: [],
            h2: [],
            links: [],
            images: [],
            forms: [],
            telLinks: [],
            mailtoLinks: [],
            emails: [],
            socials: [],
            footerText: "",
            browserError,
          };
        }

        await writeFile(jsonPath, JSON.stringify(record, null, 2), "utf8");
        const statusLabel = record.blocked
          ? `blocked:${record.blocked}`
          : record.browserError
            ? `error:${record.browserError}`
            : String(record.httpStatus ?? "ok");
        await appendIndex({
          time: fetchedAt,
          kind: "page",
          url: item.url,
          files: [`pages/${item.key}.html`, `pages/${item.key}.txt`, `pages/${item.key}.json`],
          status: statusLabel,
        });
        summaries[item.index] = summarizeRecord(record, item.key, false);
      }
    } finally {
      await closeBrowser();
    }
  }

  printResult(summaries.filter(Boolean).join("\n\n"));
}

await main();
