// One outreach message: writer, deterministic checks, independent reviewer, at most a few rounds.
import { defineWorkflow } from "../../../src/index.ts";
import { TWENTY, WRITE_MAX_ROUNDS } from "../config.ts";
import { DraftSchema, ReviewSchema, WriteInput, type Draft, type Review } from "../schemas.ts";
import type { JsonObject } from "../twenty/json.ts";
import { draftSignals, readWrite, writeTouch, type WriteTask } from "./write-data.ts";

function normalise(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** Deterministic checks. A draft that fails these never costs a reviewer call. */
function mechanical(task: WriteTask, draft: Draft): string[] {
  const issues: string[] = [];
  if (!draft.body.trim()) issues.push("The message has no body.");
  if (task.channel.channelType === "EMAIL" && !draft.subject.trim()) issues.push("The message has no subject.");
  if (!draft.angle.trim()) issues.push("The message has no angle.");
  const codes = draftSignals(draft);
  if (!codes.length) issues.push("The message uses no confirmed signal.");
  if (!draft.evidenceRefs.length) issues.push("The message cites no evidence.");
  const confirmed = new Set(task.signals.map((signal) => signal.code));
  for (const code of codes) if (!confirmed.has(code)) issues.push(`Signal ${code} is not confirmed on this lead.`);
  const evidence = new Set(task.evidenceNames);
  for (const ref of draft.evidenceRefs) if (!evidence.has(ref)) issues.push(`Evidence ${ref} is not listed on a research row.`);
  const usedAngles = new Set(task.history.map((entry) => normalise(entry.angle)).filter(Boolean));
  if (usedAngles.has(normalise(draft.angle))) issues.push(`Angle "${draft.angle}" was already used on this lead.`);
  return issues;
}

function revisionPrompt(issues: readonly string[], round: number, maxRounds: number): string {
  return [
    `This draft was rejected by an independent review (round ${round} of ${maxRounds}).`,
    "Fix every item below and return the corrected draft. Do not drop a requirement to satisfy a reviewer.",
    ...issues.map((issue, index) => `${index + 1}. ${issue}`),
  ].join("\n");
}

export const outreachWrite = defineWorkflow({
  name: "outreach-write",
  version: 1,
  input: WriteInput,
  async run(ctx, input): Promise<JsonObject> {
    const selector = {
      companyId: input.companyId,
      kind: input.kind,
      personId: input.personId ?? null,
      messageNumber: input.messageNumber,
      life: input.life,
    } as const;
    let task: WriteTask | undefined;
    try {
      task = await ctx.step("read-write", () => readWrite(TWENTY, selector));
      if (task.existingId !== undefined) return { skipped: true, touchId: task.existingId, reason: "a message for this person and number already exists" };
      if (task.notReady === true) return { skipped: true, reason: "the lead is not activated, not researched, or has signals to confirm" };
      if (task.missingChannel === true || task.channel.id === "") {
        const review: Review = {
          verdict: "BLOCK",
          summary: "No usable channel for this contact",
          issues: ["This contact has no usable channel for this message number."],
        };
        const written = await ctx.step("write-touch", () =>
          writeTouch(TWENTY, { ...selector, status: "BLOCKED", draft: null, review, rounds: 0, channelId: null }),
        );
        return { touchId: written["id"] ?? null, status: "BLOCKED", rounds: 0, issues: review.issues };
      }

      let draft: Draft | undefined;
      let review: Review | undefined;
      let rounds = 0;
      for (let round = 1; round <= WRITE_MAX_ROUNDS; round++) {
        rounds = round;
        draft = await ctx.agent(`writer-${round}`, {
          agent: "outreach-writer",
          session: "writer",
          prompt: JSON.stringify({
            task,
            round,
            maxRounds: WRITE_MAX_ROUNDS,
            ...(round > 1 && review !== undefined
              ? { previousReview: review, revisionRequest: revisionPrompt(review.issues, round, WRITE_MAX_ROUNDS) }
              : {}),
          }),
          schema: DraftSchema,
          tags: { company: task.company.id, type: "outreach-write" },
        });

        if (draft.refuseReason.trim()) {
          review = { verdict: "BLOCK", summary: `Writer declined: ${draft.refuseReason}`.slice(0, 300), issues: [draft.refuseReason] };
          break;
        }
        const problems = mechanical(task, draft);
        if (problems.length > 0) {
          review = { verdict: "BLOCK", summary: "Deterministic checks failed before review.", issues: problems };
          continue;
        }
        review = await ctx.agent(`reviewer-${round}`, {
          agent: "outreach-reviewer",
          session: "reviewer",
          prompt: JSON.stringify({ task, draft, round, maxRounds: WRITE_MAX_ROUNDS }),
          schema: ReviewSchema,
          tags: { company: task.company.id, type: "outreach-write" },
        });
        if (review.verdict === "PASS" && review.issues.length > 0) {
          review = { verdict: "BLOCK", summary: `${review.summary}\n\nPASS requires no issues.`.slice(0, 300), issues: review.issues };
        }
        if (review.verdict === "PASS") break;
      }
      if (draft === undefined || review === undefined) throw new Error("The write loop produced no draft");
      const passed = review.verdict === "PASS";
      const written = await ctx.step("write-touch", () =>
        writeTouch(TWENTY, {
          ...selector,
          status: passed ? "DRAFT" : "BLOCKED",
          draft,
          review,
          rounds,
          channelId: task?.channel.id ?? null,
        }),
      );
      return {
        touchId: written["id"] ?? null,
        status: passed ? "DRAFT" : "BLOCKED",
        rounds,
        angle: draft.angle,
        signalCodes: draftSignals(draft),
        issues: passed ? [] : review.issues,
      };
    } catch (error) {
      if (task !== undefined) {
        const reason = error instanceof Error ? error.message : String(error);
        try {
          await ctx.step("cancel-touch", () =>
            writeTouch(TWENTY, {
              ...selector,
              status: "CANCELLED",
              draft: null,
              review: { verdict: "BLOCK", summary: "Writing failed", issues: [reason.slice(0, 280)] },
              rounds: 0,
              channelId: task?.channel.id ?? null,
            }),
          );
        } catch {
          // The original failure is the one worth reporting.
        }
      }
      throw error;
    }
  },
});
