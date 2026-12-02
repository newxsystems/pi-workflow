// Code mode: one QuickJS sandbox for the whole host, the Durable extension that runs scripts, and the close that ends it.
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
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
  /** The `codemode` tool registration, which a step plan enables like any other tool. */
  readonly tool: ToolRegistration;
  close(): Promise<void>;
};

/** Durable's own default, made explicit so the cap does not change with the package. */
const DEFAULT_MEMORY_LIMIT_BYTES = 256 * 1024 * 1024;
/** wasm32's address space is the ceiling of any higher value. */
const MAX_MEMORY_LIMIT_BYTES = 4 * 1024 * 1024 * 1024;
const MIN_MEMORY_LIMIT_BYTES = 1024 * 1024;

/** Why the host's code mode options cannot be used, or undefined when they can. */
export function codemodeProblem(options: CodemodeOptions): string | undefined {
  const memory = options.memoryLimitBytes;
  if (memory !== undefined &&
      (!Number.isInteger(memory) || memory < MIN_MEMORY_LIMIT_BYTES || memory > MAX_MEMORY_LIMIT_BYTES)) {
    return `codemode.memoryLimitBytes must be an integer from ${MIN_MEMORY_LIMIT_BYTES} to ${MAX_MEMORY_LIMIT_BYTES}`;
  }
  const budget = options.inlineBudget;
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
  const tool = extension.tools?.[0];
  if (tool === undefined) {
    await sandbox.close();
    throw new Error("The codemode extension came without its tool");
  }
  let closed = false;
  return {
    extension,
    tool,
    async close() {
      if (closed) return;
      closed = true;
      await sandbox.close();
    },
  };
}
