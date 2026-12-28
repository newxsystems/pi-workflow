// What the TECHNICAL run measures in code: PageSpeed, the platform, and facts about the home page.
import type { JsonValue } from "@earendil-works/chord/json";
import { pinnedPageSpeed } from "../bench/inputs.ts";
import type { TwentyClient } from "./client.ts";
import { asArray, asObject, stringField, type JsonObject } from "./json.ts";
import type { Company } from "./types.ts";

// The Chrome major version that image/Dockerfile installs; a UA that does not match the browser is its own signal.
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
const THIS_YEAR = new Date().getFullYear();

// Markers of a challenge or block page rather than the site itself.
const BOT_WALL_MARKERS = /cf-mitigated|challenge-platform|cf-chl|just a moment|attention required|enable javascript and cookies/i;

type Fetched = { finalUrl: string; status: number; headers: Record<string, string>; html: string };

async function fetchPage(url: string, limit = 1_500_000): Promise<Fetched> {
  const response = await fetch(url, { headers: { "User-Agent": UA, "Accept": "text/html,*/*" }, signal: AbortSignal.timeout(30_000), redirect: "follow" });
  const body = await response.text();
  return { finalUrl: response.url || url, status: response.status, headers: Object.fromEntries(response.headers.entries()), html: body.slice(0, limit) };
}

function errorText(error: unknown): string {
  return (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, 200);
}

async function tryFetch(url: string): Promise<{ page?: Fetched; error?: string; blocked?: boolean }> {
  try {
    const page = await fetchPage(url);
    if (page.status < 400) return { page };
    const wall = botWall(page);
    return wall === null ? { error: `HTTP ${page.status}` } : { error: wall, blocked: true };
  } catch (error) {
    return { error: errorText(error) };
  }
}

/** A bot wall answered a fetch: the site is up, it refused a client with no browser. Never a fact about the page. */
function botWall(page: Fetched): string | null {
  if (page.status !== 403 && page.status !== 429 && page.status !== 503) return null;
  const server = (page.headers["server"] ?? "").toLowerCase();
  const cloudflare = server.includes("cloudflare") || "cf-mitigated" in page.headers;
  if (!cloudflare && !BOT_WALL_MARKERS.test(page.html)) return null;
  const who = cloudflare ? "Cloudflare" : "the site's bot protection";
  return `HTTP ${page.status}: ${who} refused a fetch without a browser; the site itself is probably fine, so look at it with playwright-cli`;
}

export type PageSpeedResult = {
  scores: Record<string, number | null>;
  metrics: Record<string, string | null>;
  finalUrl?: string | null;
  fetchTime?: string | null;
  /** The same Lighthouse run, for a person: the API returns numbers, not a shareable report. */
  reportUrl: string;
  error?: string;
  note?: string;
};

function missingScores(): Record<string, number | null> {
  return { performance: null, seo: null };
}

/** The public PageSpeed page for this address, which re-runs the same analysis for whoever opens it. */
function psiLink(url: string, strategy: "mobile" | "desktop"): string {
  return `https://pagespeed.web.dev/analysis?url=${encodeURIComponent(url)}&form_factor=${strategy}`;
}

/** Google PageSpeed Insights through the official API (never pagespeed.web.dev). */
export async function pagespeed(url: string, strategy: "mobile" | "desktop"): Promise<PageSpeedResult> {
  const reportUrl = psiLink(url, strategy);
  const key = (process.env["PSI_API_KEY"] ?? "").trim();
  if (!key) return { scores: missingScores(), metrics: {}, reportUrl, note: "PSI_API_KEY is not set; PageSpeed is unavailable" };
  const params = new URLSearchParams({ url, strategy, key });
  for (const category of ["performance", "accessibility", "best-practices", "seo"]) params.append("category", category);
  try {
    const response = await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${params}`, { signal: AbortSignal.timeout(180_000) });
    // JSON.parse-shaped response; every field read below is checked.
    const payload = asObject((await response.json()) as JsonValue) ?? {};
    if (!response.ok) {
      const error = asObject(payload["error"]);
      return { scores: missingScores(), metrics: {}, reportUrl, error: `HTTP ${response.status}: ${String(error?.["message"] ?? "").slice(0, 300)}` };
    }
    const lighthouse = asObject(payload["lighthouseResult"]) ?? {};
    const categories = asObject(lighthouse["categories"]) ?? {};
    const scores: Record<string, number | null> = missingScores();
    for (const [name, value] of Object.entries(categories)) {
      const score = asObject(value)?.["score"];
      scores[name] = typeof score === "number" ? Math.round(score * 100) : null;
    }
    const audits = asObject(lighthouse["audits"]) ?? {};
    const metrics: Record<string, string | null> = {};
    for (const [name, audit] of [
      ["First Contentful Paint", "first-contentful-paint"],
      ["Largest Contentful Paint", "largest-contentful-paint"],
      ["Total Blocking Time", "total-blocking-time"],
      ["Cumulative Layout Shift", "cumulative-layout-shift"],
      ["Speed Index", "speed-index"],
    ] as const) {
      const value = asObject(audits[audit])?.["displayValue"];
      metrics[name] = typeof value === "string" ? value : null;
    }
    const result: PageSpeedResult = {
      scores,
      metrics,
      reportUrl,
      finalUrl: stringField(lighthouse, "finalDisplayedUrl") ?? stringField(lighthouse, "finalUrl"),
      fetchTime: stringField(lighthouse, "fetchTime"),
    };
    const runtimeError = asObject(lighthouse["runtimeError"]);
    if (runtimeError !== undefined) result.error = String(runtimeError["message"] ?? runtimeError).slice(0, 300);
    return result;
  } catch (error) {
    return { scores: missingScores(), metrics: {}, reportUrl, error: errorText(error) };
  }
}

type Signature = { platform: string; group: string; base: number; patterns: string[] };
type PlatformMatch = { platform: string; group: string; baseDifficulty: number; matched: string[] };

const SIGNATURES: Signature[] = [
  { platform: "Wix", group: "hosted builder", base: 0, patterns: ["static\\.wixstatic\\.com", "Wix\\.com Website Builder", "x-wix-request-id"] },
  { platform: "Squarespace", group: "hosted builder", base: 0, patterns: ["static1\\.squarespace\\.com", "squarespace-cdn\\.com", "This is Squarespace"] },
  { platform: "Shopify", group: "hosted builder", base: 0, patterns: ["cdn\\.shopify\\.com", "Shopify\\.theme", "x-shopid"] },
  { platform: "Webflow", group: "hosted builder", base: 1, patterns: ["data-wf-site", "website-files\\.com", "content=\"Webflow"] },
  { platform: "GoDaddy Websites + Marketing", group: "hosted builder", base: 1, patterns: ["img1\\.wsimg\\.com.*data-ux=|data-ux=.*img1\\.wsimg\\.com"] },
  { platform: "GoDaddy Website Builder (legacy)", group: "legacy builder", base: 2, patterns: ["Go Daddy Website Builder", "Starfield Technologies", "websitebuilder\\.prod\\.website-services"] },
  { platform: "Weebly", group: "hosted builder", base: 1, patterns: ["editmysite\\.com", "weebly\\.com"] },
  { platform: "Duda", group: "hosted builder", base: 1, patterns: ["cdn-website\\.com", "dmAlbum|dmBody"] },
  { platform: "Jimdo", group: "hosted builder", base: 1, patterns: ["jimcdn\\.com", "jimdo"] },
  { platform: "Strikingly", group: "hosted builder", base: 1, patterns: ["strikinglycdn\\.com"] },
  { platform: "Homestead SiteBuilder", group: "legacy builder", base: 3, patterns: ["Homestead", "homestead\\.com"] },
  { platform: "Microsoft FrontPage", group: "legacy tool", base: 3, patterns: ["Microsoft FrontPage"] },
  { platform: "Apple iWeb", group: "legacy tool", base: 3, patterns: ["content=\"iWeb"] },
  { platform: "Dreamweaver template", group: "hand-built", base: 3, patterns: ["InstanceBegin template="] },
  { platform: "Adobe Flash", group: "legacy tool", base: 3, patterns: ["\\.swf[\"'?]"] },
  { platform: "WordPress", group: "WordPress", base: 1, patterns: ["/wp-content/", "/wp-includes/", "wp-json"] },
  { platform: "Joomla", group: "other CMS", base: 2, patterns: ["content=\"Joomla", "/media/jui/", "option=com_"] },
  { platform: "Drupal", group: "other CMS", base: 2, patterns: ["content=\"Drupal", "x-generator: Drupal", "/sites/default/files/"] },
  { platform: "Next.js", group: "custom framework", base: 2, patterns: ["/_next/static/", "__NEXT_DATA__"] },
  { platform: "Gatsby", group: "custom framework", base: 2, patterns: ["___gatsby"] },
  { platform: "Nuxt", group: "custom framework", base: 2, patterns: ["/_nuxt/", "__NUXT__"] },
  { platform: "Astro", group: "custom framework", base: 2, patterns: ["/_astro/", "astro-island"] },
];

const HEADLESS_CMS: ReadonlyArray<readonly [string, string]> = [
  ["Contentful", "ctfassets\\.net"], ["Sanity", "cdn\\.sanity\\.io"], ["Storyblok", "a\\.storyblok\\.com"],
  ["Prismic", "images\\.prismic\\.io"], ["DatoCMS", "datocms-assets\\.com"], ["Hygraph", "graphassets\\.com"],
  ["Strapi", "/uploads/.*strapi|strapi"], ["Payload", "/api/media/file/"],
];

const PAGE_BUILDERS: ReadonlyArray<readonly [string, string]> = [
  ["Divi", "et_pb_|/themes/Divi"], ["WPBakery", "vc_row|js_composer"], ["Avada/Fusion", "fusion-builder|/themes/Avada"],
  ["Beaver Builder", "fl-builder"], ["Elementor", "/plugins/elementor|elementor-section|elementor-element"],
  ["Oxygen", "/plugins/oxygen"], ["Block editor (Gutenberg)", "wp-block-"],
];

const HEAVY_BUILDERS = new Set(["Divi", "WPBakery", "Avada/Fusion", "Beaver Builder", "Oxygen"]);

function matches(patterns: readonly string[], hay: string): string[] {
  return patterns.filter((pattern) => new RegExp(pattern, "is").test(hay));
}

function namedMatches(patterns: ReadonlyArray<readonly [string, string]>, hay: string): string[] {
  return patterns.filter(([, pattern]) => new RegExp(pattern, "is").test(hay)).map(([name]) => name);
}

function releaseIndex(version: string | null | undefined): number | null {
  const match = /^(\d+)\.(\d+)/.exec(version ?? "");
  return match ? Number(match[1]) * 10 + Number(match[2]) : null;
}

async function wordpressLatest(): Promise<string | null> {
  try {
    const page = await fetchPage("https://api.wordpress.org/core/version-check/1.7/");
    const offers = asArray(asObject(JSON.parse(page.html) as JsonValue)?.["offers"]);
    const current = asObject(offers?.[0])?.["current"];
    return typeof current === "string" ? current : null;
  } catch {
    return null;
  }
}

/** Passive platform check: how hard is this site for its owner to edit? */
async function detectPlatform(input: string): Promise<JsonObject> {
  const url = /^https?:\/\//.test(input) ? input : `http://${input}`;
  const host = url.replace(/^https?:\/\//, "").split("/")[0] ?? "";
  const out: JsonObject = { inputUrl: url, checkedOn: new Date().toISOString().slice(0, 10) };

  let fetched = await tryFetch(url);
  if (fetched.page === undefined) {
    const firstError = fetched.error;
    const alternative = url.startsWith("http://") ? url.replace("http://", "https://") : url.replace("https://", "http://");
    const second = await tryFetch(alternative);
    if (second.page !== undefined) {
      fetched = second;
      out["note"] = `first address failed (${firstError}); used ${alternative}`;
    } else {
      out["error"] = firstError ?? second.error ?? "unreachable";
      return out;
    }
  }
  const page = fetched.page;
  if (page === undefined) return out;
  const { finalUrl, status, headers, html } = page;
  out["finalUrl"] = finalUrl;
  out["httpStatus"] = status;
  out["server"] = headers["server"] ?? null;
  out["xPoweredBy"] = headers["x-powered-by"] ?? null;

  const httpsPage = await tryFetch(`https://${host}/`);
  out["https"] = {
    finalUrlIsHttps: finalUrl.startsWith("https://"),
    // A bot wall is not a broken certificate, so the answer is unknown rather than false.
    httpsWorksWithValidCertificate: httpsPage.page !== undefined ? true : httpsPage.blocked === true ? null : false,
    httpsError: httpsPage.page !== undefined ? null : (httpsPage.error ?? null),
  };
  const hay = `${html}\n${Object.entries(headers).map(([name, value]) => `${name}: ${value}`).join("\n")}`;
  const generatorMeta = [...html.matchAll(/<meta[^>]+name=["']generator["'][^>]+content=["']([^"']+)/gi)]
    .flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
  out["generatorMeta"] = generatorMeta;
  out["hasMobileViewportMeta"] = /<meta[^>]+name=["']viewport["']/i.test(html);

  const platforms: PlatformMatch[] = SIGNATURES
    .map((signature) => ({ platform: signature.platform, group: signature.group, baseDifficulty: signature.base, matched: matches(signature.patterns, hay) }))
    .filter((platform) => platform.matched.length > 0);
  out["platformsDetected"] = platforms;
  const headlessCms = namedMatches(HEADLESS_CMS, html);
  out["headlessCmsAssets"] = headlessCms;
  const wordpress = platforms.find((platform) => platform.platform === "WordPress");
  const builders = wordpress === undefined ? [] : namedMatches(PAGE_BUILDERS, html);
  out["wordpressPageBuilders"] = builders;
  const oldMarkupSigns = namedMatches([
    ["<font> tags", "<font\\b"], ["bgcolor attributes", "bgcolor="],
    ["table layout", "<table[^>]+(width|cellpadding)="], ["links to .htm/.html pages", "href=[\"'][^\"':]+\\.html?[\"'#?]"],
  ], html);
  out["oldMarkupSigns"] = oldMarkupSigns;
  const modernBuildSigns = namedMatches([
    ["ES modules", "type=[\"']module[\"']"], ["hashed asset files", "/[\\w.-]+[-.][0-9a-zA-Z_-]{8,}\\.(?:js|css)[\"'?]"],
    ["CSS custom properties", "--[a-z][\\w-]*\\s*:"],
  ], html);
  out["modernBuildSigns"] = modernBuildSigns;

  let wordpressReleasesBehind: number | null = null;
  if (wordpress !== undefined) {
    let version: string | null = null;
    let source: string | null = null;
    const generator = /content=["']WordPress ([\d.]+)/.exec(html);
    if (generator !== null) {
      version = generator[1] ?? null;
      source = "generator meta";
    }
    if (version === null) {
      const versions = [...html.matchAll(/\/wp-includes\/[^"'?]+\?ver=([\d.]+)/g)].flatMap((match) => (match[1] === undefined ? [] : [match[1]])).filter(Boolean);
      if (versions.length > 0) {
        const counts = new Map<string, number>();
        for (const value of versions) counts.set(value, (counts.get(value) ?? 0) + 1);
        version = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
        source = "wp-includes asset version";
      }
    }
    if (version === null) {
      const feed = await tryFetch(`${finalUrl.replace(/\/+$/, "")}/feed/`);
      const match = feed.page === undefined ? null : /wordpress\.org\/\?v=([\d.]+)/.exec(feed.page.html);
      if (match !== null) {
        version = match[1] ?? null;
        source = "RSS feed generator";
      }
    }
    const latest = await wordpressLatest();
    wordpressReleasesBehind = releaseIndex(version) !== null && releaseIndex(latest) !== null ? releaseIndex(latest)! - releaseIndex(version)! : null;
    out["wordpress"] = { version, versionSource: source, latestVersion: latest, releasesBehind: wordpressReleasesBehind };
  }

  out["jqueryVersions"] = [...new Set([...html.matchAll(/jquery[.-](\d\.\d+(?:\.\d+)?)(?:\.min)?\.js/gi)].map((match) => match[1] ?? ""))].sort();
  const text = html.replace(/<[^>]+>/g, " ");
  const years = [...`${html}\n${text}`.matchAll(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?((?:19|20)\d{2})/gi)].map((match) => Number(match[1]));
  const copyrightYear = years.length > 0 ? Math.max(...years) : null;
  out["copyrightYearLatest"] = copyrightYear;
  const credits = [...new Set([...text.matchAll(/((?:website|site|web design|designed|powered|built|created)\s+(?:by|with)\s*:?\s*[A-Z][\w&.\- ]{2,40})/g)].map((match) => (match[1] ?? "").trim()))].slice(0, 5);
  out["credits"] = credits;

  // Suggested editing difficulty (0 easy ... 3 very hard). The agent confirms it with what it sees.
  const reasons: string[] = [];
  let level: number;
  let confidence: string;
  if (platforms.length > 0) {
    const rank = (platform: PlatformMatch): [number, number] => [
      platform.platform !== "WordPress" && ["legacy builder", "legacy tool", "hand-built"].includes(platform.group) ? 1 : 0,
      platform.baseDifficulty,
    ];
    let main = platforms[0]!;
    for (const platform of platforms) {
      const [a, b] = rank(platform);
      const [c, d] = rank(main);
      if (a > c || (a === c && b > d)) main = platform;
    }
    if (wordpress !== undefined) main = wordpress;
    level = main.baseDifficulty;
    reasons.push(`${main.platform} (${main.group}): base ${level}`);
    if (wordpress !== undefined) {
      const heavy = builders.filter((builder) => HEAVY_BUILDERS.has(builder));
      if (heavy.length > 0) {
        level += 1;
        reasons.push(`heavy page builder ${heavy.join(", ")}: +1`);
      }
      if (wordpressReleasesBehind !== null && wordpressReleasesBehind >= 4) {
        level += 1;
        reasons.push(`WordPress ${wordpressReleasesBehind} releases behind: +1`);
      }
      if (wordpressReleasesBehind !== null && wordpressReleasesBehind >= 10) {
        level += 1;
        reasons.push("WordPress very old (10+ releases behind): +1");
      }
    }
    if (main.group === "custom framework" && headlessCms.length > 0) {
      level = 1;
      reasons.push(`headless CMS assets found (${headlessCms.join(", ")}): editor exists, set to 1`);
    }
    confidence = main.matched.length > 1 || generatorMeta.length > 0 ? "high" : "medium";
  } else if (modernBuildSigns.length >= 2 && oldMarkupSigns.length === 0) {
    level = 2;
    confidence = "low";
    reasons.push("no known CMS or builder, but a modern custom build: likely developer-maintained; it may or may not have a CMS behind it. Confirm with the owner");
  } else {
    level = 3;
    confidence = oldMarkupSigns.length > 0 ? "medium" : "low";
    reasons.push("no known CMS or builder detected: probably hand-built (every change needs a developer)" +
      (oldMarkupSigns.length > 0 ? `; old markup: ${oldMarkupSigns.join(", ")}` : "") + ". Confirm by looking at the pages");
  }
  if (copyrightYear !== null && copyrightYear <= THIS_YEAR - 3) {
    level += 1;
    reasons.push(`footer copyright year ${copyrightYear} (3+ years old): +1 staleness`);
  }
  if (out["hasMobileViewportMeta"] === false) reasons.push("no mobile viewport tag: the site is probably not built for phones (counts under Problem, not Editing)");
  if (credits.length > 0) reasons.push("footer credit found: the owner may depend on an outside agency for changes; ask who edits the site");
  out["suggestedEditingDifficulty"] = { level: Math.min(level, 3), confidence, reasons };
  return out;
}

/** The resources the page loads over http: a link a visitor can click is not one of them. */
function countInsecureSubresources(html: string): number {
  let count = 0;
  for (const match of html.matchAll(/<(img|script|iframe|source|video|audio|link)\b[^>]*>/gi)) {
    const tag = match[0];
    const name = (match[1] ?? "").toLowerCase();
    if (name === "link" && !/\srel\s*=\s*["'][^"']*stylesheet/i.test(tag)) continue;
    if (/\s(?:src|href)\s*=\s*["']http:\/\//i.test(tag)) count++;
  }
  return count;
}

async function homeFacts(url: string): Promise<JsonObject> {
  try {
    const page = await fetchPage(url);
    // A challenge page has no viewport tag and no tel link: those facts would describe the wall, not the site.
    const refused = page.status >= 400 ? (botWall(page) ?? `HTTP ${page.status}`) : null;
    if (refused !== null) return { finalUrl: page.finalUrl || url, status: page.status, error: refused };
    const secure = page.finalUrl.startsWith("https://");
    return {
      finalUrl: page.finalUrl,
      status: page.status,
      httpsLoads: secure,
      viewportMeta: /<meta[^>]+name=["']viewport["']/i.test(page.html),
      telLink: /href=["']tel:/i.test(page.html),
      insecureSubresources: secure ? countInsecureSubresources(page.html) : 0,
    };
  } catch (error) {
    return { finalUrl: url, status: null, httpsLoads: false, error: errorText(error) };
  }
}

export type TechnicalMeasurement = {
  available: boolean;
  url?: string;
  home?: JsonObject;
  pagespeed?: { mobile: PageSpeedResult; desktop: PageSpeedResult };
  platform?: JsonObject;
};

/** Google's own line for a poor mobile page: main content later than this many seconds. */
export const SLOW_LCP_SECONDS = 4;
/** Google's "good" band for the mobile PageSpeed score. */
export const FAST_MOBILE_SCORE = 90;

export type MobileMeasurement = { readonly score: number | null; readonly lcpSeconds: number | null };

/** A Lighthouse display value such as "18.2 s" or "650 ms", in seconds. */
export function displaySeconds(value: string | null | undefined): number | null {
  const match = String(value ?? "").replace(/\u00a0/g, " ").match(/([\d.,]+)\s*(ms|s)\b/);
  if (match === null) return null;
  const number = Number(match[1]!.replace(/,/g, ""));
  if (!Number.isFinite(number)) return null;
  return match[2] === "ms" ? number / 1000 : number;
}

// The mobile score and load time each run measured, so the tool never accepts SLOW_MOBILE or FAST_MOBILE from an
// older run's numbers. Bounded, and deliberately empty after a host restart.
const measuredMobile = new Map<number, MobileMeasurement>();
const MEASURED_LIMIT = 500;

export function measuredMobileFor(runId: number): MobileMeasurement | undefined {
  return measuredMobile.get(runId);
}

function rememberMobile(runId: number, measured: MobileMeasurement): void {
  measuredMobile.delete(runId);
  measuredMobile.set(runId, measured);
  while (measuredMobile.size > MEASURED_LIMIT) {
    const oldest = measuredMobile.keys().next().value;
    if (oldest === undefined) break;
    measuredMobile.delete(oldest);
  }
}

/** Everything the technical research type measures in code, never by the agent. */
export async function measureTechnical(client: TwentyClient, company: Company, runId: number): Promise<TechnicalMeasurement> {
  const website = (company.website ?? "").trim();
  if (website === "") return { available: false };
  const url = `https://${website.replace(/^https?:\/\//i, "").replace(/\/+$/, "")}`;
  const [home, platform] = await Promise.all([homeFacts(url), detectPlatform(url)]);
  const mobile = await pinnedPageSpeed(url, "mobile", pagespeed);
  const desktop = await pinnedPageSpeed(url, "desktop", pagespeed);
  const update: JsonObject = {};
  const mobileScore = mobile.scores["performance"] ?? null;
  const desktopScore = desktop.scores["performance"] ?? null;
  if (typeof mobileScore === "number") update["mobilePagespeed"] = mobileScore;
  rememberMobile(runId, {
    score: typeof mobileScore === "number" ? mobileScore : null,
    lcpSeconds: displaySeconds(mobile.metrics["Largest Contentful Paint"]),
  });
  if (typeof desktopScore === "number") update["desktopPagespeed"] = desktopScore;
  if (Object.keys(update).length > 0) await client.update("Company", company.id, update);
  return { available: true, url, home, pagespeed: { mobile, desktop }, platform };
}
