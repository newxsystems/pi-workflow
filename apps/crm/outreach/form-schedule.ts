// One scheduled poll for contact forms: approves reviewer-passed drafts within the form pace, then starts the queued ones.
import { defineSchedule } from "../../../src/index.ts";
import { FORM_REPLY_TO, TWENTY } from "../config.ts";
import { formActive, formEveryMs, outreachOn } from "../settings.ts";
import { approveDrafts, listOpenForms } from "./form-data.ts";
import { formPace } from "./form-pace.ts";
import { outreachForm } from "./form.ts";

/** The settings `form.active`, `form.per-hour` and `form.quiet-hours` set the pace; nothing starts while `outreach.on` is off. */
export const formIntake = defineSchedule({
  name: "outreach-form",
  // A person who paused it wants no messages sent: no agent lifts that.
  peopleOnly: true,
  everyMs: formEveryMs,
  timeoutMs: 120_000,
  maxActive: formActive,
  groupLimit: 1,
  poll: async ({ signal, now }) => {
    if (!outreachOn.get() || FORM_REPLY_TO === "") return [];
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
