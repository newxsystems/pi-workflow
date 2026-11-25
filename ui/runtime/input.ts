// A message written as Durable entry data: who wrote it, what, and its attachments, as p2 records it.
import { arr, compile, obj, type Static, str } from "@earendil-works/pi-schema";

/** Entry kind of an ordinary input. */
export const INPUT_ENTRY = "p2.input";

export const AuthorSchema = obj({ name: str() }, { open: true });

export const MessageDataSchema = obj(
  {
    author: AuthorSchema,
    text: str(),
    attachments: arr(obj({ id: str(), name: str() }, { open: true })),
  },
  { open: true },
);
export type MessageData = Static<typeof MessageDataSchema>;
const isMessageData = compile(MessageDataSchema).check;

/** The message data a server wrote for an input or display entry, if `data` is one. */
export const messageData = (data: unknown): MessageData | undefined => (isMessageData(data) ? data : undefined);
