// Code mode: one QuickJS sandbox for the whole host, the Durable extension that runs scripts, and the close that ends it.
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { CODEMODE_TOOL_NAME, createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";

/** The host's code mode configuration; its presence turns code mode on. */
export type CodemodeOptions = {
  /** Heap cap of each script's VM. Default 256 MiB: a run of twenty scripts must not take the machine down. */
  memoryLimitBytes?: number;
  /** Estimated tokens the tool declarations in the `codemode` section may use. Durable's default is 3000. */
  inlineBudget?: number;
};

export type CodemodeRuntime = {
  /** The extension every agent step of this host selects. */
  readonly extension: Extension;
  /**
   * Every tool of the extension, which a step plan must enable together: the `codemode` tool, and the internal
   * `pi.codemode.models.*` tools that `models.classify()` and `models.generateImages()` call from a script.
   */
  readonly tools: readonly ToolRegistration[];
  close(): Promise<void>;
};

/** Durable's own default, made explicit so the cap does not change with the package. */
const DEFAULT_MEMORY_LIMIT_BYTES = 256 * 1024 * 1024;
/** wasm32's address space is the ceiling of any higher value. */
const MAX_MEMORY_LIMIT_BYTES = 4 * 1024 * 1024 * 1024;
const MIN_MEMORY_LIMIT_BYTES = 1024 * 1024;
const OPTION_KEYS: readonly string[] = ["memoryLimitBytes", "inlineBudget"];

/** Why the host's code mode options cannot be used, or undefined when they can. */
export function codemodeProblem(options: unknown): string | undefined {
  // The type says object, but the value can come from a plain JavaScript caller or a loaded app file.
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    return "codemode must be an object, such as { memoryLimitBytes: 268435456 }";
  }
  for (const key of Object.keys(options)) {
    if (!OPTION_KEYS.includes(key)) {
      return `codemode.${key} is not an option; the options are ${OPTION_KEYS.join(" and ")}`;
    }
  }
  const { memoryLimitBytes: memory, inlineBudget: budget } = options as CodemodeOptions; // the keys are checked above
  if (memory !== undefined && typeof memory !== "number") return "codemode.memoryLimitBytes must be a number";
  if (budget !== undefined && typeof budget !== "number") return "codemode.inlineBudget must be a number";
  return numberProblem(memory, budget);
}

/** The range checks of the two fields, once both are known to be numbers or absent. */
function numberProblem(memory: number | undefined, budget: number | undefined): string | undefined {
  if (memory !== undefined &&
      (!Number.isInteger(memory) || memory < MIN_MEMORY_LIMIT_BYTES || memory > MAX_MEMORY_LIMIT_BYTES)) {
    return `codemode.memoryLimitBytes must be an integer from ${MIN_MEMORY_LIMIT_BYTES} to ${MAX_MEMORY_LIMIT_BYTES}`;
  }
  if (budget !== undefined && (!Number.isInteger(budget) || budget <= 0)) {
    return "codemode.inlineBudget must be an integer above 0";
  }
  return undefined;
}

/** Opens the host's sandbox and builds the `codemode` extension over it. */
export async function openCodemode(options: CodemodeOptions): Promise<CodemodeRuntime> {
  const problem = codemodeProblem(options);
  if (problem !== undefined) throw new Error(problem);
  const sandbox = new CodemodeSandbox({ memoryLimitBytes: options.memoryLimitBytes ?? DEFAULT_MEMORY_LIMIT_BYTES });
  const extension = createCodemodeExtension({
    sandbox,
    ...(options.inlineBudget === undefined ? {} : { inlineBudget: options.inlineBudget }),
  });
  const tools = extension.tools ?? [];
  if (!tools.some((tool) => tool.name === CODEMODE_TOOL_NAME)) {
    await sandbox.close();
    throw new Error("The codemode extension came without its tool");
  }
  let closed = false;
  return {
    extension,
    tools,
    async close() {
      if (closed) return;
      closed = true;
      await sandbox.close();
    },
  };
}
