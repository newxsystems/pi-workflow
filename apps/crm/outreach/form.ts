// One contact form: read the approved Touch, let one agent fill it, then record exactly what it saw.
import { defineWorkflow } from "../../../src/index.ts";
import { FORM_ENV, TWENTY } from "../config.ts";
import { FormInput, FormResultSchema, type FormResult } from "../schemas.ts";
import { copyFormScreenshot, readForm, writeForm, type FormTask } from "./form-data.ts";

export const outreachForm = defineWorkflow({
  name: "outreach-form",
  version: 1,
  input: FormInput,
  async run(ctx, input) {
    const task = await ctx.step("read-form", () => readForm(TWENTY, input.touchId));
    if (task.kind === "skip") return { skipped: true, reason: task.reason };

    const result = await ctx.agent("form", {
      agent: "form-filler",
      prompt: promptFor(task),
      schema: FormResultSchema,
      tags: { company: task.companyId, touch: task.touchId },
      environment: FORM_ENV,
      timeoutMs: 30 * 60_000,
    });
    // A confirmation page is not evidence of a submission: the form itself has to have been filled.
    const outcome: FormResult = result.outcome === "submitted" && !result.formFound
      ? { ...result, outcome: "not_submitted", reason: result.reason || "no contact form was found on the page" }
      : result;

    return await ctx.step("write-form", async (info) => {
      let evidence: string[] = [];
      if (outcome.screenshot !== "") {
        try {
          evidence = await copyFormScreenshot(await info.workspace(FORM_ENV), outcome.screenshot, task.touchId);
        } catch {
          evidence = [];
        }
      }
      return writeForm(TWENTY, task, outcome, evidence);
    });
  },
});

function promptFor(task: Extract<FormTask, { kind: "ready" }>): string {
  return JSON.stringify(
    { url: task.url, body: task.body, company: task.company, replyTo: task.replyTo, today: task.today },
    null,
    2,
  );
}
