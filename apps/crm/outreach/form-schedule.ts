// One scheduled poll for contact forms: approves reviewer-passed drafts within the form pace, then starts the queued ones.
import { defineSchedule } from "../../../src/index.ts";
import { FORM_REPLY_TO, MAX_FORMS_ACTIVE, TWENTY } from "../config.ts";
import { approveDrafts, listOpenForms } from "./form-data.ts";
import { formPace } from "./form-pace.ts";
import { outreachForm } from "./form.ts";

/** FORM_MAX_ACTIVE forms at once, at most FORM_PER_HOUR started in an hour, none in the quiet hours. */
export const formIntake = defineSchedule({
  name: "outreach-form",
  everyMs: 60_000,
  timeoutMs: 120_000,
  maxActive: MAX_FORMS_ACTIVE,
  groupLimit: 1,
  poll: async ({ signal, now }) => {
    if (FORM_REPLY_TO === "") return [];
    const pace = formPace(now);
    if (pace.kind !== "open") return [];
    const queue = await listOpenForms(TWENTY, signal);
    // Approve only what fits in this hour after the approvals already waiting, so a big backlog is never all queued.
    const waiting = queue.approved.filter((touchId) => !pace.started.has(touchId)).length;
    await approveDrafts(TWENTY, queue.drafts.slice(0, Math.max(0, pace.room - waiting)), signal);
    // A touch whose run is still going is left out, so it does not take the place of one that could start.
    return queue.forms.filter((form) => !pace.started.has(form.touchId)).slice(0, pace.room).map((form) => ({
      workflow: outreachForm,
      key: `form:${form.touchId}`,
      input: { touchId: form.touchId },
      group: form.companyId,
      tags: { company: form.companyId, lead: form.companyName },
    }));
  },
});
