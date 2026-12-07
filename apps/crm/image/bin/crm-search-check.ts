// Runs Google mobile search in Playwright, saves search-phone.png, its view copy, search.txt and search.md under /workspace/shared/.
import { writeFile } from "node:fs/promises";
import {
  appendIndex,
  closeBrowser,
  detectBlocked,
  ensureSharedDirs,
  isoNow,
  makeViewCopy,
  MOBILE_CONFIG,
  printResult,
  pw,
  pwEval,
  SHARED_DIR,
  SHOTS_DIR,
  sleep,
  startDeadline,
  todayUtc,
} from "./shared.ts";

type SearchPage = {
  readonly finalUrl: string;
  readonly title: string;
  readonly innerText: string;
};

const SEARCH_EXTRACT_JS = `
  return {
    finalUrl: location.href,
    title: (document.title || "").trim(),
    innerText: (document.body ? document.body.innerText : "").slice(0, 200000),
  };
`;

async function main(): Promise<void> {
  startDeadline();
  const query = process.argv.slice(2).join(" ").trim();
  if (query === "") {
    process.stderr.write('usage: crm-search-check "<query>"\n');
    process.exit(1);
  }
  await ensureSharedDirs();

  const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}&hl=en&gl=us`;
  const pngPath = `${SHOTS_DIR}/search-phone.png`;
  const txtPath = `${SHARED_DIR}/search.txt`;
  const mdPath = `${SHARED_DIR}/search.md`;
  const time = isoNow();
  const date = todayUtc();

  await closeBrowser();
  let status = "ok";
  let finalUrl = searchUrl;
  let blockReason: string | null = null;
  let innerText = "";
  let viewRel = "";
  let shotOk = false;

  try {
    const opened = await pw(["open", searchUrl, `--config=${MOBILE_CONFIG}`]);
    if (!opened.ok) {
      status = opened.timedOut ? "error:open timed out" : `error:open exit ${String(opened.exitCode)}`;
    } else {
      let page = await pwEval<SearchPage>(SEARCH_EXTRACT_JS);
      if (page.ok) {
        finalUrl = page.value.finalUrl;
        innerText = page.value.innerText;
        blockReason = detectBlocked(page.value.innerText, page.value.title, page.value.finalUrl);
        // Google from Finland occasionally serves sorry/consent on first hit; wait 10 s and reload once.
        if (blockReason !== null) {
          await sleep(10_000);
          const reloaded = await pw(["goto", searchUrl]);
          if (reloaded.ok) {
            const retry = await pwEval<SearchPage>(SEARCH_EXTRACT_JS);
            if (retry.ok) {
              page = retry;
              finalUrl = retry.value.finalUrl;
              innerText = retry.value.innerText;
              blockReason = detectBlocked(retry.value.innerText, retry.value.title, retry.value.finalUrl);
            }
          }
        }
        status = blockReason !== null ? "blocked" : "ok";
      } else {
        status = `error:${page.error}`;
      }

      const shot = await pw(["screenshot", `--filename=${pngPath}`]);
      if (shot.ok) {
        shotOk = true;
        const view = await makeViewCopy(pngPath);
        if (view.ok) viewRel = "shots/search-phone.view.jpg";
      }
    }
  } finally {
    await closeBrowser();
  }

  await writeFile(txtPath, innerText, "utf8");
  const files = ["search.md", "search.txt", ...(shotOk ? ["shots/search-phone.png"] : []), ...(viewRel ? [viewRel] : [])];
  const mdLines = [
    `query: ${query}`,
    `date: ${date}`,
    `status: ${status}`,
    ...(blockReason !== null ? [`blocked: ${blockReason}`] : []),
    `finalUrl: ${finalUrl}`,
    `files: ${files.join(", ")}`,
  ];
  await writeFile(mdPath, `${mdLines.join("\n")}\n`, "utf8");
  await appendIndex({
    time,
    kind: "search",
    url: searchUrl,
    files,
    status: blockReason !== null ? `blocked:${blockReason}` : status,
  });

  const out = [
    `status: ${status}${blockReason !== null ? ` (${blockReason})` : ""}`,
    `query: ${query}`,
    `date: ${date}`,
    `finalUrl: ${finalUrl}`,
    `textChars: ${String(innerText.length)}`,
    `files: ${files.map((file) => `${SHARED_DIR}/${file}`).join(", ")}`,
  ];
  printResult(out.join("\n"));
}

await main();
