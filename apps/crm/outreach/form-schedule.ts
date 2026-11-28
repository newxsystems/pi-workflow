// One scheduled poll for approved contact forms; the write gate and the form channel decide what is due.
import { defineSchedule } from "../../../src/index.ts";
import { FORM_REPLY_TO, MAX_FORMS_ACTIVE, TWENTY } from "../config.ts";
import { listOpenForms } from "./form-data.ts";
import { outreachForm } from "./form.ts";

/** One form at a time, as the old form column did. */
export const formIntake = defineSchedule({
  name: "outreach-form",
  everyMs: 60_000,
  timeoutMs: 120_000,
  maxActive: MAX_FORMS_ACTIVE,
  groupLimit: 1,
  poll: async ({ signal }) => {
    if (FORM_REPLY_TO === "") return [];
    const forms = await listOpenForms(TWENTY, signal);
    return forms.map((form) => ({
      workflow: outreachForm,
      key: `form:${form.touchId}`,
      input: { touchId: form.touchId },
      group: "form",
      tags: { company: form.companyId, lead: form.companyName },
    }));
  },
});
