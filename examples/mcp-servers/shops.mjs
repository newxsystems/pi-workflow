// A local MCP stdio server for example 22: eight made-up shops whose price and shipping lookups take a few seconds each,
// so a code mode script that fans them out shows its nested calls live. No network, no dependencies, made-up data.
import { createInterface } from "node:readline";

const SHOPS = ["alder", "birch", "cedar", "dogwood", "elm", "fir", "ginkgo", "hazel"];
const ITEMS = ["usb-c cable", "hdmi cable", "power bank", "keyboard"];

const tools = [
  {
    name: "list_shops",
    description: "List the IDs of every shop.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_items",
    description: "List the item names every shop sells.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_price",
    description: "The price of one item at one shop, in US dollars. Slow: about two seconds.",
    inputSchema: {
      type: "object",
      properties: { shop: { type: "string" }, item: { type: "string" } },
      required: ["shop", "item"],
      additionalProperties: false,
    },
  },
  {
    name: "get_shipping",
    description: "The shipping cost from one shop to a US ZIP code, in US dollars. Slow: about three seconds.",
    inputSchema: {
      type: "object",
      properties: { shop: { type: "string" }, zip: { type: "string" } },
      required: ["shop", "zip"],
      additionalProperties: false,
    },
  },
  {
    name: "get_rating",
    description: "A shop's customer rating from 1 to 5.",
    inputSchema: {
      type: "object",
      properties: { shop: { type: "string" } },
      required: ["shop"],
      additionalProperties: false,
    },
  },
];

/** A stable number from text, so every run sees the same made-up data. */
function hash(text) {
  let value = 7;
  for (const char of text) value = (value * 31 + char.charCodeAt(0)) % 100_003;
  return value;
}

const cents = (value) => Math.round(value * 100) / 100;

/** The answer of one call, or an error message; the delay is how long the made-up lookup takes. */
function answer(name, args) {
  if (name === "list_shops") return { delay: 300, text: JSON.stringify(SHOPS) };
  if (name === "list_items") return { delay: 300, text: JSON.stringify(ITEMS) };
  if (!SHOPS.includes(args.shop)) return { delay: 200, error: `unknown shop ${String(args.shop)}` };
  if (name === "get_rating") return { delay: 800, text: String(1 + (hash(args.shop) % 40) / 10) };
  if (name === "get_price") {
    if (!ITEMS.includes(args.item)) return { delay: 400, error: `${args.shop} does not sell ${String(args.item)}` };
    return { delay: 1500 + (hash(args.shop) % 1000), text: String(cents(5 + (hash(`${args.shop}/${args.item}`) % 2500) / 100)) };
  }
  if (name === "get_shipping") {
    if (typeof args.zip !== "string" || !/^\d{5}$/.test(args.zip)) return { delay: 200, error: "zip must be 5 digits" };
    return { delay: 2500 + (hash(args.zip) % 1000), text: String(cents((hash(`${args.shop}:${args.zip}`) % 1200) / 100)) };
  }
  return { delay: 0, error: `unknown tool ${String(name)}` };
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (line.trim() === "") return;
  const message = JSON.parse(line);
  if (message.id === undefined || message.id === null) return;
  if (message.method === "initialize") {
    reply(message.id, {
      protocolVersion: message.params?.protocolVersion ?? "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "shops-mcp", version: "1.0.0" },
    });
  } else if (message.method === "ping") {
    reply(message.id, {});
  } else if (message.method === "tools/list") {
    reply(message.id, { tools });
  } else if (message.method === "tools/call") {
    // Calls answer out of order after their delay, so parallel calls from one script really run side by side.
    const result = answer(message.params?.name, message.params?.arguments ?? {});
    setTimeout(() => {
      reply(message.id, {
        content: [{ type: "text", text: result.error ?? result.text }],
        isError: result.error !== undefined,
      });
    }, result.delay);
  } else {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `unknown method ${String(message.method)}` } })}\n`);
  }
});

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}
