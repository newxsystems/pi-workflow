// A finished user shell command as a Durable entry: the command, its retained output and how it ended.
import { bool, compile, num, obj, opt, type Static, str } from "@earendil-works/pi-schema";
import { AuthorSchema } from "./input.ts";

/** Entry kind of a finished user shell command. */
export const SHELL_ENTRY = "p2.shell";

export const ShellDataSchema = obj(
  {
    author: AuthorSchema,
    command: str(),
    output: str(),
    /** Absent when the command did not end by itself (cancelled, failed to start, timed out). */
    exitCode: opt(num()),
    cancelled: bool(),
    truncated: bool(),
    fullOutputPath: opt(str()),
    includeInContext: bool(),
    error: opt(str()),
  },
  { open: true },
);
export type ShellData = Static<typeof ShellDataSchema>;

const isShellData = compile(ShellDataSchema).check;

export const shellData = (data: unknown): ShellData | undefined => (isShellData(data) ? data : undefined);
