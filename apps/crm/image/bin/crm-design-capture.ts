// Captures phone (390x844) and desktop (1366x900) screenshots, view copies and layout metrics to /workspace/shared/design.json.
import { writeFile } from "node:fs/promises";
import {
  appendIndex,
  closeBrowser,
  detectBlocked,
  ensureSharedDirs,
  isoNow,
  makeViewCopy,
  MOBILE_CONFIG,
  normalizeUrl,
  printResult,
  pw,
  pwEval,
  SHARED_DIR,
  SHOTS_DIR,
  startDeadline,
} from "./shared.ts";

type ContactPosition = {
  readonly text: string;
  readonly href: string | null;
  readonly top: number;
  readonly screens: number;
};

type OverflowElement = {
  readonly tag: string;
  readonly idOrClass: string;
  readonly width: number;
};

type PhoneMetrics = {
  readonly finalUrl: string;
  readonly title: string;
  readonly textSample: string;
  readonly textLength: number;
  readonly innerWidth: number;
  readonly scrollWidth: number;
  readonly viewport: string | null;
  readonly bodyFontSizePx: number | null;
  readonly effectiveBodyFontSizePx: number | null;
  readonly h1FontSizePx: number | null;
  readonly contacts: readonly ContactPosition[];
  readonly overflowElements: readonly OverflowElement[];
  readonly firstTwoScreensControls: readonly string[];
};

type DesktopImage = {
  readonly src: string;
  readonly alt: string;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly displayedWidth: number;
  readonly displayedHeight: number;
};

type DesktopMetrics = {
  readonly finalUrl: string;
  readonly title: string;
  readonly textSample: string;
  readonly textLength: number;
  readonly innerWidth: number;
  readonly mainContentWidth: number | null;
  readonly mainContentSelector: string | null;
  readonly largestImages: readonly DesktopImage[];
};

const PHONE_EVAL_JS = `
  const clean = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const iw = window.innerWidth;
  const sw = document.documentElement.scrollWidth;
  const vpEl = document.querySelector("meta[name=viewport]");
  const viewport = vpEl ? vpEl.getAttribute("content") : null;

  const parsePx = (el) => {
    if (!el) return null;
    const n = parseFloat(getComputedStyle(el).fontSize);
    return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
  };
  const bodySample = [...document.querySelectorAll("p")].find((p) => {
    const r = p.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && clean(p.innerText).length >= 20;
  }) || document.body;
  const bodyFontSizePx = parsePx(bodySample);
  const effectiveBodyFontSizePx = bodyFontSizePx !== null && iw > 0
    ? Math.round((bodyFontSizePx * 390 / iw) * 10) / 10
    : null;
  const h1FontSizePx = parsePx(document.querySelector("h1"));

  const contacts = [...document.querySelectorAll("a[href^=tel], a[href*=contact], button, a")]
    .filter((e) => /call|phone|contact|quote|book|\\(\\d{3}\\)|\\d{3}[-. ]\\d{3}[-. ]\\d{4}/i.test((e.textContent || "") + (e.getAttribute("href") || "")))
    .slice(0, 5)
    .map((e) => {
      const top = Math.round(e.getBoundingClientRect().top + window.scrollY);
      return {
        text: clean(e.textContent).slice(0, 40),
        href: e.getAttribute("href"),
        top,
        screens: Math.round((top / 844) * 10) / 10,
      };
    });

  const overflow = [];
  for (const el of document.querySelectorAll("body *")) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (r.width > iw + 1 || r.right > iw + 1) {
      const id = el.id ? "#" + el.id : "";
      const cls = typeof el.className === "string" && el.className.trim()
        ? "." + el.className.trim().split(/\\s+/).slice(0, 2).join(".")
        : "";
      overflow.push({
        tag: el.tagName.toLowerCase(),
        idOrClass: (id || cls || "-").slice(0, 60),
        width: Math.round(Math.max(r.width, r.right)),
      });
    }
  }
  overflow.sort((a, b) => b.width - a.width);

  const controls = [];
  for (const el of document.querySelectorAll("button, a")) {
    if (controls.length >= 15) break;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (r.top + window.scrollY >= 844 * 2) continue;
    const t = clean(el.innerText || el.getAttribute("aria-label") || "");
    if (t) controls.push(t.slice(0, 60));
  }

  return {
    finalUrl: location.href,
    title: clean(document.title),
    textSample: (document.body ? document.body.innerText : "").slice(0, 1500),
    textLength: (document.body ? document.body.innerText : "").length,
    innerWidth: iw,
    scrollWidth: sw,
    viewport,
    bodyFontSizePx,
    effectiveBodyFontSizePx,
    h1FontSizePx,
    contacts,
    overflowElements: overflow.slice(0, 5),
    firstTwoScreensControls: controls,
  };
`;

const DESKTOP_EVAL_JS = `
  const clean = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const mainEl = document.querySelector("main");
  let mainContentWidth = null;
  let mainContentSelector = null;
  if (mainEl) {
    const r = mainEl.getBoundingClientRect();
    if (r.width > 0) {
      mainContentWidth = Math.round(r.width);
      mainContentSelector = "main";
    }
  }
  if (mainContentWidth === null && document.body) {
    let bestWidth = 0;
    let bestSel = null;
    for (const child of document.body.children) {
      const tag = child.tagName.toLowerCase();
      if (tag === "script" || tag === "style" || tag === "noscript" || tag === "link") continue;
      const r = child.getBoundingClientRect();
      if (r.height <= 0 || r.width <= 0) continue;
      if (r.width > bestWidth) {
        bestWidth = Math.round(r.width);
        const id = child.id ? "#" + child.id : "";
        const cls = typeof child.className === "string" && child.className.trim()
          ? "." + child.className.trim().split(/\\s+/)[0]
          : "";
        bestSel = (tag + id + cls).slice(0, 60);
      }
    }
    if (bestWidth > 0) {
      mainContentWidth = bestWidth;
      mainContentSelector = bestSel;
    }
  }

  const imgs = [...document.querySelectorAll("img")]
    .map((img) => {
      const r = img.getBoundingClientRect();
      const dw = Math.round(r.width);
      const dh = Math.round(r.height);
      return {
        src: img.currentSrc || img.getAttribute("src") || "",
        alt: clean(img.getAttribute("alt") || "").slice(0, 100),
        naturalWidth: img.naturalWidth || 0,
        naturalHeight: img.naturalHeight || 0,
        displayedWidth: dw,
        displayedHeight: dh,
        area: dw * dh,
      };
    })
    .filter((i) => i.area > 0)
    .sort((a, b) => b.area - a.area)
    .slice(0, 10)
    .map(({ area: _area, ...rest }) => rest);

  return {
    finalUrl: location.href,
    title: clean(document.title),
    textSample: (document.body ? document.body.innerText : "").slice(0, 1500),
    textLength: (document.body ? document.body.innerText : "").length,
    innerWidth: window.innerWidth,
    mainContentWidth,
    mainContentSelector,
    largestImages: imgs,
  };
`;

async function main(): Promise<void> {
  startDeadline();
  const rawUrl = process.argv[2];
  if (rawUrl === undefined || rawUrl.trim() === "") {
    process.stderr.write("usage: crm-design-capture <url>\n");
    process.exit(1);
  }
  let url: string;
  try {
    url = normalizeUrl(rawUrl);
  } catch {
    process.stderr.write(`invalid URL: ${rawUrl}\n`);
    process.exit(1);
  }
  await ensureSharedDirs();

  const capturedAt = isoNow();
  const phonePng = `${SHOTS_DIR}/phone-390x844.png`;
  const desktopPng = `${SHOTS_DIR}/desktop-1366x900.png`;

  let phoneView = "";
  let desktopView = "";
  let phoneShotOk = false;
  let desktopShotOk = false;
  let phoneBlocked: string | null = null;
  let desktopBlocked: string | null = null;
  let phoneError: string | null = null;
  let desktopError: string | null = null;
  let phoneData: Omit<PhoneMetrics, "textSample" | "textLength"> | null = null;
  let desktopData: Omit<DesktopMetrics, "textSample" | "textLength"> | null = null;

  await closeBrowser();
  try {
    const phoneOpen = await pw(["open", url, `--config=${MOBILE_CONFIG}`]);
    if (!phoneOpen.ok) {
      phoneError = phoneOpen.timedOut ? "phone open timed out" : `phone open exit ${String(phoneOpen.exitCode)}`;
    } else {
      const shot = await pw(["screenshot", `--filename=${phonePng}`]);
      if (shot.ok) {
        phoneShotOk = true;
        const view = await makeViewCopy(phonePng);
        if (view.ok) phoneView = "shots/phone-390x844.view.jpg";
      }
      const ev = await pwEval<PhoneMetrics>(PHONE_EVAL_JS);
      if (ev.ok) {
        const { textSample, textLength, ...rest } = ev.value;
        phoneBlocked = detectBlocked(textSample, rest.title, rest.finalUrl, textLength);
        phoneData = rest;
      } else {
        phoneError = ev.error;
      }
    }
  } finally {
    await closeBrowser();
  }

  try {
    const deskOpen = await pw(["open", url]);
    if (!deskOpen.ok) {
      desktopError = deskOpen.timedOut ? "desktop open timed out" : `desktop open exit ${String(deskOpen.exitCode)}`;
    } else {
      await pw(["resize", "1366", "900"]);
      const shot = await pw(["screenshot", `--filename=${desktopPng}`]);
      if (shot.ok) {
        desktopShotOk = true;
        const view = await makeViewCopy(desktopPng);
        if (view.ok) desktopView = "shots/desktop-1366x900.view.jpg";
      }
      const ev = await pwEval<DesktopMetrics>(DESKTOP_EVAL_JS);
      if (ev.ok) {
        const { textSample, textLength, ...rest } = ev.value;
        desktopBlocked = detectBlocked(textSample, rest.title, rest.finalUrl, textLength);
        desktopData = rest;
      } else {
        desktopError = ev.error;
      }
    }
  } finally {
    await closeBrowser();
  }

  const design = {
    url,
    capturedAt,
    files: {
      phonePng: phoneShotOk ? "shots/phone-390x844.png" : null,
      phoneView: phoneView || null,
      desktopPng: desktopShotOk ? "shots/desktop-1366x900.png" : null,
      desktopView: desktopView || null,
    },
    phone: phoneData === null
      ? { error: phoneError ?? "failed" }
      : { ...phoneData, blocked: phoneBlocked },
    desktop: desktopData === null
      ? { error: desktopError ?? "failed" }
      : { ...desktopData, blocked: desktopBlocked },
  };

  await writeFile(`${SHARED_DIR}/design.json`, JSON.stringify(design, null, 2), "utf8");

  const indexedFiles = [
    "design.json",
    ...(phoneShotOk ? ["shots/phone-390x844.png"] : []),
    ...(phoneView ? [phoneView] : []),
    ...(desktopShotOk ? ["shots/desktop-1366x900.png"] : []),
    ...(desktopView ? [desktopView] : []),
  ];
  const status = phoneBlocked ?? desktopBlocked
    ? `blocked:${phoneBlocked ?? desktopBlocked ?? ""}`
    : phoneError ?? desktopError
      ? `error:${phoneError ?? desktopError ?? ""}`
      : "ok";
  await appendIndex({ time: capturedAt, kind: "design", url, files: indexedFiles, status });

  const compact = JSON.stringify(design);
  if (compact.length <= 1_500) {
    printResult(compact);
    return;
  }
  // Keep stdout under 1,500 chars by shortening image URLs and control lists; full data is in design.json.
  const brief = {
    url,
    files: design.files,
    phone: phoneData === null
      ? { error: phoneError }
      : {
          innerWidth: phoneData.innerWidth,
          scrollWidth: phoneData.scrollWidth,
          viewport: phoneData.viewport,
          bodyPx: phoneData.bodyFontSizePx,
          effPx: phoneData.effectiveBodyFontSizePx,
          h1Px: phoneData.h1FontSizePx,
          contacts: phoneData.contacts.map((c) => ({ text: c.text.slice(0, 24), screens: c.screens })),
          overflow: phoneData.overflowElements.slice(0, 3),
          controls: phoneData.firstTwoScreensControls.slice(0, 8),
          ...(phoneBlocked ? { blocked: phoneBlocked } : {}),
        },
    desktop: desktopData === null
      ? { error: desktopError }
      : {
          mainWidth: desktopData.mainContentWidth,
          mainSel: desktopData.mainContentSelector,
          topImages: desktopData.largestImages.slice(0, 5).map((i) => ({
            src: i.src.slice(-45),
            nat: `${String(i.naturalWidth)}x${String(i.naturalHeight)}`,
            disp: `${String(i.displayedWidth)}x${String(i.displayedHeight)}`,
          })),
          ...(desktopBlocked ? { blocked: desktopBlocked } : {}),
        },
    full: `${SHARED_DIR}/design.json`,
  };
  printResult(JSON.stringify(brief));
}

await main();
