// What a message changes in the CRM: which lead wrote it, pausing its outreach, and do not contact.
import type { TwentyClient } from "../twenty/client.ts";
import type { JsonObject } from "../twenty/json.ts";
import { COMPANY_FIELDS, companyOf, loadCompany } from "../twenty/load.ts";
import type { Company } from "../twenty/types.ts";
import type { Mail } from "./nightmail.ts";

export type MailLead = { readonly id: string; readonly name: string };
/** `paused`: by this message. `still`: outreach was not running before it either. */
export type Pause = "paused" | "still";

/** Twenty reads `%` and `_` in a pattern as wildcards. */
export const literal = (text: string): string => text.replace(/[\\%_]/g, "\\$&");

/** Only leads we have written to: nobody else can answer us. */
async function contacted(client: TwentyClient, filter: JsonObject): Promise<Company[]> {
  const rows = await client.listAll("companies", "Company", COMPANY_FIELDS, filter);
  return rows.map(companyOf).filter((company) => company.firstSentAt !== null);
}

/** Two leads that fit are as good as none. */
function only(companies: readonly Company[]): MailLead | null {
  const [company, another] = companies;
  return company === undefined || another !== undefined ? null : { id: company.id, name: company.name?.trim() || "Unnamed company" };
}

function hostOf(website: string | null): string | null {
  if (website === null || website.trim() === "") return null;
  try {
    return new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * The lead a message comes from: the sender's address is one of its contact channels, or the sender's domain is its website.
 * Names are not trusted (owner, 2027-01-02).
 */
export async function findLead(client: TwentyClient, mail: Mail): Promise<MailLead | null> {
  const channels = await client.listAll("contactChannels", "ContactChannel", "id companyId", {
    channelType: { eq: "EMAIL" }, value: { ilike: literal(mail.fromAddress) },
  });
  const ids = [...new Set(channels.flatMap((channel) => (typeof channel["companyId"] === "string" ? [channel["companyId"]] : [])))];
  const byAddress = ids.length === 0 ? [] : await contacted(client, { id: { in: ids } });
  if (byAddress.length > 0) return only(byAddress);

  const domain = mail.fromAddress.slice(mail.fromAddress.lastIndexOf("@") + 1);
  // A mail host can be a part of the website's domain, as in mail.example.com, so the search is for the last two labels.
  const similar = await contacted(client, { website: { ilike: `%${literal(domain.split(".").slice(-2).join("."))}%` } });
  return only(similar.filter((company) => {
    const host = hostOf(company.website);
    return host !== null && (domain === host || domain.endsWith(`.${host}`));
  }));
}

/** A lead the agent found, or null when we never wrote to it. */
export async function namedLead(client: TwentyClient, id: string): Promise<MailLead | null> {
  return only(await contacted(client, { id: { eq: id } }));
}

/** Stops all messages to a lead until a person switches it on again. */
export async function pauseLead(client: TwentyClient, lead: MailLead): Promise<Pause> {
  // OFF after a message, PARKED, FROZEN and DONE stop outreach already, and say more than PAUSED does.
  if ((await loadCompany(client, lead.id)).outreach !== "ACTIVE") return "still";
  await client.update("Company", lead.id, { outreach: "PAUSED" });
  return "paused";
}

/** Takes back a pause of this message, unless a person changed the lead since. */
export async function resumeLead(client: TwentyClient, lead: MailLead): Promise<void> {
  if ((await loadCompany(client, lead.id)).outreach === "PAUSED") await client.update("Company", lead.id, { outreach: "ACTIVE" });
}

/** Nobody writes to this lead again. */
export async function blockLead(client: TwentyClient, lead: MailLead): Promise<void> {
  await client.update("Company", lead.id, { doNotContact: true });
}
