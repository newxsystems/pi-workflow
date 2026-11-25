// A tiny MCP stdio server for example 11: one echo tool, no dependencies, one JSON-RPC message per line.
import { createInterface } from "node:readline";

const label = process.argv[2] ?? "server";
const tools = [
  {
    name: "echo",
    description: `Echo text from the ${label} MCP server and name its working directory.`,
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
  },
];

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (line.trim() === "") return;
  const message = JSON.parse(line);
  if (message.id === undefined || message.id === null) return;
  if (message.method === "initialize") {
    reply(message.id, {
      protocolVersion: message.params?.protocolVersion ?? "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: `${label}-mcp`, version: "1.0.0" },
    });
    return;
  }
  if (message.method === "ping") {
    reply(message.id, {});
    return;
  }
  if (message.method === "tools/list") {
    reply(message.id, { tools });
    return;
  }
  if (message.method === "tools/call") {
    const text = message.params?.arguments?.text;
    if (message.params?.name !== "echo" || typeof text !== "string") {
      reply(message.id, {
        content: [{ type: "text", text: `unknown call ${String(message.params?.name)}` }],
        isError: true,
      });
      return;
    }
    reply(message.id, {
      content: [{ type: "text", text: `${label}:${text}:cwd=${process.cwd()}` }],
      isError: false,
    });
    return;
  }
  fail(message.id, -32601, `unknown method ${String(message.method)}`);
});

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function fail(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}
