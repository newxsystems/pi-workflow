// The supervisor's two lookups in Twenty. They only read.
import { obj, opt, str } from "@earendil-works/pi-schema";
import { defineTool } from "../../src/index.ts";
import { TWENTY } from "./config.ts";
import { asArray, asObject, type JsonObject } from "./twenty/json.ts";
import { companyOf, loadLead, loadTouches } from "./twenty/load.ts";

const SHOWN = 20;
const MAX_TEXT = 300;

function answer(value: unknown) {
  return { output: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

function short(text: string | null): string | null {
  return text === null || text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT)}…`;
}

export const findLeads = defineTool({
  name: "find_leads",
  description: `Find leads in the CRM by a part of their name, by stage, or both. Gives how many there are and the ${SHOWN} changed last.`,
  parameters: obj({ name: opt(str({ minLength: 2, maxLength: 100 })), stage: opt(str({ pattern: "^[A-Z_]{2,40}$", description: "Such as NEW, CHECKED, SCORED, NEEDS_CHANNEL, CONTACTED or NOT_A_FIT" })) }),
  replay: "safe",
  async execute({ name, stage }) {
    const filter: JsonObject = {
      and: [
        ...(name === undefined ? [] : [{ name: { ilike: `%${name.replace(/[\\%_]/g, "\\$&")}%` } }]),
        ...(stage === undefined ? [] : [{ stage: { eq: stage } }]),
      ],
    };
    const data = await TWENTY.gql(
      `query($filter: CompanyFilterInput) {
        companies(filter: $filter, first: ${SHOWN}, orderBy: [{ updatedAt: DescNullsLast }]) {
          totalCount edges { node { id name stage website metro researchOn researchComplete outreach doNotContact tier scoreTotal updatedAt } }
        } }`,
      { filter },
    );
    const page = asObject(data["companies"]);
    const leads = (asArray(page?.["edges"]) ?? []).flatMap((edge) => {
      const node = asObject(asObject(edge)?.["node"]);
      if (node === undefined) return [];
      const { id, name: called, stage: at, website, metro, researchOn, researchComplete, outreach, doNotContact, tier, scoreTotal, updatedAt } = companyOf(node);
      return [{ id, name: called, stage: at, website, metro, researchOn, researchComplete, outreach, doNotContact, tier, scoreTotal, updatedAt }];
    });
    return answer({ total: page?.["totalCount"] ?? null, leads });
  },
});

export const readLead = defineTool({
  name: "read_lead",
  description: "Read one lead of the CRM: the company, how to reach it, what research found and what it still plans, and the messages.",
  parameters: obj({ id: str({ format: "uuid", description: "The id, as find_leads gives it" }) }),
  replay: "safe",
  async execute({ id }) {
    const [lead, touches] = await Promise.all([loadLead(TWENTY, id), loadTouches(TWENTY, id)]);
    return answer({
      company: lead.company,
      people: lead.people.map(({ firstName, lastName, jobTitle }) => ({ firstName, lastName, jobTitle })),
      channels: lead.channels.map(({ channelType, value, usable, note }) => ({ channelType, value, usable, note: short(note) })),
      research: lead.research.map(({ aspect, status, summary, checkedAt }) => ({ aspect, status, summary: short(summary), checkedAt })),
      plan: lead.plan,
      signals: lead.signals.map(({ code, status, evidence }) => ({ code, status, evidence: short(evidence) })),
      messages: touches.map((touch) => ({
        status: touch.status,
        transport: touch.transport,
        number: touch.messageNumber,
        subject: touch.subject,
        body: short(touch.body),
        sentAt: touch.sentAt,
        dueAt: touch.dueAt,
        blockedReason: short(touch.blockedReason),
      })),
    });
  },
});
