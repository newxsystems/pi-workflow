// A call's inline detail: what went in and what came out, with the framework's own finish and give_up answers made
// readable. No plugin contributes a card, so every other tool shows its arguments and output.
import type { ReactNode } from "react";
import { CodeBlock } from "../Code.tsx";
import type { ShownImage } from "../runtime/entry-images.ts";
import type { NestedView } from "../transcript.ts";
import { Markdown } from "../Markdown.tsx";
import { ReminderTrigger } from "../Reminders.tsx";
import type { Step } from "./model.ts";

/** A quiet line: what a section lacks, how a call ended. */
export const DetailNote = ({ children }: { children: ReactNode }) => <p className="detail-note">{children}</p>;

/** A labelled part of a detail ("Input", "Output"). */
export const DetailSection = ({ label, children }: { label: string; children: ReactNode }) => (
  <section className="detail-section">
    <h4 className="detail-label">{label}</h4>
    {children}
  </section>
);

/** A call's detail: what went in, then what came out. */
export const InputOutput = ({ input, output }: { input: ReactNode; output?: ReactNode }) => (
  <>
    <DetailSection label="Input">{input}</DetailSection>
    {output ? <DetailSection label="Output">{output}</DetailSection> : null}
  </>
);

/** A command in a terminal block: the prompt and the command. */
export const CommandBlock = ({ command }: { command: string }) => (
  <div className="detail-terminal">
    <pre className="detail-command">
      <span className="detail-prompt" aria-hidden="true">
        ${" "}
      </span>
      {command}
    </pre>
  </div>
);

/** Output in a terminal block, whole; a failure is red, no louder than that. */
export function OutputBlock({ output, failed }: { output: string; failed?: boolean }) {
  const text = output.trimEnd();
  if (!text) return <DetailNote>No output</DetailNote>;
  return (
    <div className="detail-terminal" data-failed={failed || undefined}>
      <pre className="detail-output">{text}</pre>
    </div>
  );
}

/** Images a tool returned, each at the panel's width. */
export const DetailImages = ({ images }: { images: readonly ShownImage[] }) => (
  <div className="detail-images">
    {images.map((image, index) => (
      <img key={index} className="detail-image" src={image.src} alt="" />
    ))}
  </div>
);

/** Markdown in a detail: a message, an answer. */
export const DetailProse = ({ text }: { text: string }) => (
  <div className="detail-prose">
    <Markdown text={text} />
  </div>
);

/** Says when a restart cut a call short: it was not run again. */
export const Interrupted = ({ step }: { step: Step }) =>
  step.tool.status === "interrupted" ? <DetailNote>Interrupted by a restart, not run again.</DetailNote> : null;

/** The answer a finish call carried: its prose or its JSON, never its schema plumbing. */
function FinishDetail({ step }: { step: Step }) {
  const value = step.tool.args.value;
  const answer =
    typeof value === "string"
      ? value.trim()
        ? <Markdown text={value} />
        : <DetailNote>The answer is empty.</DetailNote>
      : <CodeBlock code={JSON.stringify(value ?? null, null, 2)} language="json" />;
  return (
    <>
      <DetailSection label="Answer">{answer}</DetailSection>
      {/* A refused finish keeps the value it tried and the Harness's or tool's reason it was refused. */}
      {step.status === "error" && <OutputBlock output={step.tool.output} failed />}
    </>
  );
}

/** Why an agent gave up: its reason, what it attempted and its evidence, each on its own. */
function GiveUpDetail({ step }: { step: Step }) {
  const reason = typeof step.tool.args.reason === "string" ? step.tool.args.reason : "";
  const attempted = typeof step.tool.args.attempted === "string" ? step.tool.args.attempted : "";
  const evidence = typeof step.tool.args.evidence === "string" ? step.tool.args.evidence : "";
  return (
    <>
      <DetailSection label="Reason">{reason ? <Markdown text={reason} /> : <DetailNote>No reason</DetailNote>}</DetailSection>
      <DetailSection label="Attempted">
        {attempted ? <Markdown text={attempted} /> : <DetailNote>Nothing recorded</DetailNote>}
      </DetailSection>
      <DetailSection label="Evidence">
        {evidence ? <Markdown text={evidence} /> : <DetailNote>Nothing recorded</DetailNote>}
      </DetailSection>
      {step.tool.output.trim() && <OutputBlock output={step.tool.output} failed={step.status === "error"} />}
    </>
  );
}

/** The generic detail: the input as JSON, then the output, the calls it made itself, and images. */
function GenericDetail({ step }: { step: Step }) {
  const { tool } = step;
  return (
    <>
      <ReminderTrigger name={tool.name} output={tool.output} failed={step.status !== "done"} />
      <InputOutput
        input={<CodeBlock code={JSON.stringify(tool.args, null, 2)} language="json" />}
        output={
          <>
            {tool.images.length > 0 && <DetailImages images={tool.images} />}
            {(tool.output.trim() || !tool.images.length) && (
              <OutputBlock output={tool.output} failed={step.status === "error"} />
            )}
          </>
        }
      />
      <NestedCalls step={step} />
      <Interrupted step={step} />
    </>
  );
}

const NESTED_SHOWN_WHILE_RUNNING = 5;
const NESTED_OUTPUT_CHARS = 120;

/** The last line of a live output, cut to one short line: the newest text is the part still changing. */
function oneLine(output: string): string {
  const line = output.trim().split("\n").at(-1) ?? "";
  return line.length > NESTED_OUTPUT_CHARS ? `${line.slice(0, NESTED_OUTPUT_CHARS - 1)}…` : line;
}

/** Running calls in the order they started, then the finished ones newest first. */
function runningFirst(nested: readonly NestedView[]): NestedView[] {
  const running = nested.filter((call) => call.status === "running" || call.status === "pending");
  const finished = nested.filter((call) => call.status !== "running" && call.status !== "pending").reverse();
  return [...running, ...finished];
}

/** The calls a tool made itself, such as a code mode script's, while Durable still lists them. */
function NestedCalls({ step }: { step: Step }) {
  const nested = step.tool.nested ?? [];
  if (nested.length === 0) return null;
  // A script can make hundreds of calls. While it runs, the calls still running come first and then the newest
  // finished ones, cut to a few; once it is done every call is listed in the order it was made.
  const shown = step.status === "running" ? runningFirst(nested).slice(0, NESTED_SHOWN_WHILE_RUNNING) : nested;
  const hidden = nested.length - shown.length;
  return (
    <DetailSection label={`Calls it made (${nested.length})`}>
      <ul className="step-list nested-calls">
        {shown.map((call) => (
          <li key={call.id} data-state={call.status === "error" ? "error" : call.status}>
            <span className="step-icon" aria-hidden="true" />
            <span className="step-words">
              <span className="step-name">{call.name}</span>
              {call.output.trim() !== "" && <span className="step-argument">{oneLine(call.output)}</span>}
              {call.error !== undefined && <span className="step-argument">{call.error}</span>}
            </span>
            <span className="step-end">
              <span className="step-state" data-state={call.status === "error" ? "error" : call.status}>
                {call.status === "error"
                  ? "✗ failed"
                  : call.status === "done"
                    ? call.durationMs === undefined
                      ? "✓"
                      : `✓ ${call.durationMs < 1000 ? `${Math.round(call.durationMs)}ms` : `${(call.durationMs / 1000).toFixed(1)}s`}`
                    : "● running"}
              </span>
            </span>
          </li>
        ))}
        {hidden > 0 && <li className="step-argument">+{hidden} more</li>}
      </ul>
    </DetailSection>
  );
}

/** A call's detail: finish and give_up read as what they answered; everything else generically. */
export function StepDetail({ step }: { step: Step }) {
  if (step.tool.name === "finish") return <FinishDetail step={step} />;
  if (step.tool.name === "give_up") return <GiveUpDetail step={step} />;
  return <GenericDetail step={step} />;
}
