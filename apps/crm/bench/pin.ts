// Fills the benchmark's shared inputs before the first run, so every run reads the same Maps and PageSpeed answers.
import { setTimeout as sleep } from "node:timers/promises";
import { PINNED_INPUTS_DIR, RESEARCH_STAGES, TWENTY } from "../config.ts";
import { loadEligibleCompanies, today } from "../twenty/load.ts";
import { pagespeed } from "../twenty/measure.ts";
import { mapsAnswered, pinnedMaps, pinnedPageSpeed } from "./inputs.ts";

if (PINNED_INPUTS_DIR === "") throw new Error("BENCH_INPUTS_DIR is required");
const companies = await loadEligibleCompanies(TWENTY, RESEARCH_STAGES);

async function pinSpeed(): Promise<void> {
  for (const company of companies) {
    const url = `https://${(company.website ?? "").trim()}`;
    for (const strategy of ["mobile", "desktop"] as const) {
      const result = await pinnedPageSpeed(url, strategy, pagespeed);
      console.log(`pagespeed ${strategy} ${company.name}: ${String(result.scores["performance"])} ${result.error ?? ""}`);
    }
  }
}

/** The research budget of Google pages an hour may run out before the last lead: wait and ask for the rest again. */
async function pinAllMaps(): Promise<void> {
  for (let pass = 1; pass <= 8; pass++) {
    let missing = 0;
    for (const company of companies) {
      const maps = await pinnedMaps(company, today(), true);
      const ok = mapsAnswered(maps);
      if (!ok) missing++;
      const detail = maps.status === "ok" ? `search ${maps.search?.status ?? "none"}` : maps.note;
      console.log(`maps pass ${pass} ${company.name}: ${maps.status}, ${detail}`);
    }
    if (missing === 0) return;
    await sleep(10 * 60_000);
  }
  throw new Error("Some Maps lookups never answered");
}

await Promise.all([pinSpeed(), pinAllMaps()]);
console.log(`pinned inputs for ${companies.length} leads`);
process.exit(0);
