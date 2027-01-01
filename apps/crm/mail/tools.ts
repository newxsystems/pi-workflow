// The mail agent's search by what we wrote: a reply often quotes our message, and every message is different.
import { obj, str } from "@earendil-works/pi-schema";
import { defineTool } from "../../../src/index.ts";
import { TWENTY } from "../config.ts";
import { literal } from "./leads.ts";

const SHOWN = 5;

export const findSentMessage = defineTool({
  name: "find_sent_message",
  description: "Find the leads we sent a message with exactly these words. Give one phrase from our own message as the mail quotes it, without line breaks.",
  parameters: obj({ words: str({ minLength: 15, maxLength: 200 }) }),
  replay: "safe",
  async execute({ words }) {
    const data = await TWENTY.gql(
      `query($filter: TouchFilterInput) {
        touches(filter: $filter, first: ${SHOWN}) { totalCount edges { node { companyId status transport sentAt } } } }`,
      { filter: { and: [{ direction: { eq: "OUTBOUND" } }, { body: { ilike: `%${literal(words)}%` } }] } },
    );
    return { output: [{ type: "text" as const, text: JSON.stringify(data["touches"] ?? null) }] };
  },
});
