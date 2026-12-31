// One contact form: read the approved Touch, let one agent fill it, then record exactly what it saw.
import { defineWorkflow, StepFailed } from "../../../src/index.ts";
import { FORM_ENV, FORM_FIELDS_FILE, FORM_FIELDS_SCRIPT, TWENTY } from "../config.ts";
import { formMinutes } from "../settings.ts";
import { FormInput, FormResultSchema, type FormResult } from "../schemas.ts";
import { copyFormScreenshot, readForm, writeForm, type FormTask } from "./form-data.ts";
import { recordFormStart } from "./form-pace.ts";

type ReadyForm = Extract<FormTask, { kind: "ready" }>;

/** Twenty may refuse a request for a while; a run with this key never starts again, so its Touch would stay queued. */
const TWENTY_RETRY = { attempts: 5, backoffMs: 5_000 } as const;

export const outreachForm = defineWorkflow({
  name: "outreach-form",
  // It leads to real businesses: no agent starts it, retries it or makes it go on.
  peopleOnly: true,
  version: 1,
  input: FormInput,
  async run(ctx, input) {
    const task = await ctx.step("read-form", () => readForm(TWENTY, input.touchId), TWENTY_RETRY);
    if (task.kind === "skip") return { skipped: true, reason: task.reason };

    await ctx.step("put-files", async (info) => {
      const workspace = await info.workspace(FORM_ENV);
      await workspace.writeFile(task.messageFile, task.body);
      await workspace.writeFile(FORM_FIELDS_FILE, FORM_FIELDS_SCRIPT);
      // In this step, so a replayed run counts its start once; the hourly limit counts from here.
      await recordFormStart(task.touchId, Date.now());
      return { written: true };
    });

    const timeoutMs = await ctx.step("time-limit", () => formMinutes.get() * 60_000);
    let outcome: FormResult;
    let failure: StepFailed | undefined;
    try {
      const result = await ctx.agent("form", {
        agent: "form-filler",
        prompt: promptFor(task),
        schema: FormResultSchema,
        tags: { company: task.companyId, touch: task.touchId },
        environment: FORM_ENV,
        timeoutMs,
      });
      outcome = checked(result);
    } catch (error) {
      if (!(error instanceof StepFailed)) throw error;
      failure = error;
      // The agent may have pressed send before it stopped, so a person looks at the site before anything else goes out.
      outcome = {
        formFound: false,
        outcome: "unknown",
        confirmation: "",
        screenshot: "",
        reason: `the form agent did not finish: ${error.message}`.slice(0, 600),
        fields: {},
      };
    }

    const written = await ctx.step("write-form", async (info) => {
      let evidence: string[] = [];
      if (outcome.screenshot !== "") {
        try {
          evidence = await copyFormScreenshot(await info.workspace(FORM_ENV), outcome.screenshot, task.touchId);
        } catch {
          evidence = [];
        }
      }
      return writeForm(TWENTY, task, outcome, evidence);
    }, TWENTY_RETRY);
    ctx.tag({ outcome: outcome.outcome });
    // The Touch is recorded; the run still fails, so the agent's failure shows in the run list.
    if (failure !== undefined) throw failure;
    // A form that did not go through fails the run too, with the agent's reason, so it is red in the run list.
    if (outcome.outcome !== "submitted") {
      throw new Error(`form ${outcome.outcome.replace("_", " ")}: ${outcome.reason || "no reason given"}`);
    }
    return written;
  },
});

/** A confirmation page is not evidence of a submission: the form itself has to have been filled. */
function checked(result: FormResult): FormResult {
  if (result.outcome !== "submitted" || result.formFound) return result;
  return { ...result, outcome: "not_submitted", reason: result.reason || "no contact form was found on the page" };
}

function promptFor(task: ReadyForm): string {
  return JSON.stringify(
    {
      url: task.url,
      company: task.company,
      fullName: task.fullName,
      firstName: task.firstName,
      lastName: task.lastName,
      replyTo: task.replyTo,
      senderCompany: task.senderCompany,
      website: task.website,
      postalAddress: task.postalAddress,
      phone: task.phone,
      subject: task.subject,
      messageFile: task.messageFile,
      body: task.body,
      today: task.today,
    },
    null,
    2,
  );
}
