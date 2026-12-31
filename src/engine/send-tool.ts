// The send_message tool: an agent writes to a person, and a reply comes back into the agent's session.
import { defineTool, type TaskId } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { errorText } from "./bounds.ts";
import { RunDoc } from "./run-doc.ts";
import { recordSent, type Messenger } from "./sent-messages.ts";
import { sessionOf } from "./session-doc.ts";

/** The tool of one connection. An interrupted call is not repeated by itself: the message may have been posted. */
export function sendMessageTool(messenger: Messenger, where: string) {
  return defineTool({
    name: "send_message",
    description:
      `Send a message to the person this work is for, on ${where}, and go on without waiting. Write plain text, no Markdown. ` +
      "When the person replies, you get the reply as a new message.",
    parameters: obj({ text: str({ minLength: 1 }) }),
    async execute({ text }, api, context) {
      const session = await sessionOf(api, context);
      const run = session === undefined ? undefined : await api.getTask(session.runId as TaskId, context); // a stored run ID
      if (session === undefined || run === undefined) return said("This session belongs to no run; nothing was sent.", true);
      const doc = await api.snapshot(RunDoc, run.conversationId, String(run.id), context);
      let keys: readonly string[];
      try {
        keys = await messenger.post({ text }, doc?.tags ?? {}, context.abortSignal);
      } catch (error) {
        return said(`The message was not sent: ${errorText(error)}`, true);
      }
      await api.commit((tx) => recordSent(tx, keys, run.id, api.conversationId), context);
      return said("The message was sent.");
    },
  });
}

function said(text: string, isError = false) {
  return { output: [{ type: "text" as const, text }], ...(isError ? { isError } : {}) };
}
