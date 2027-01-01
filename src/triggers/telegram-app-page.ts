// The two fixed pages around a mini app: the shell that Telegram opens and trusts, and the frame that what an agent wrote runs in.
import { createHash } from "node:crypto";

const TELEGRAM_WEB = "https://web.telegram.org";

/**
 * Runs at the start of the agent's page and gives it `window.app`. It can only ask the shell, by messages. It is sent as text, so it
 * uses nothing from outside itself.
 */
const BRIDGE = `function (init) {
  // The rules for the frame do not cover these connections, which would reach the internet.
  // A frame inside the page would have them again, so none stays.
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) delete window[name];
  new MutationObserver(() => {
    for (const frame of document.querySelectorAll("iframe, frame")) frame.remove();
  }).observe(document, { childList: true, subtree: true });
  const calls = new Map();
  let last = 0;
  const ask = (what) => new Promise((ok, no) => {
    const id = ++last;
    parent.postMessage({ id, ...what }, "*");
    calls.set(id, { ok, no });
  });
  addEventListener("message", (event) => {
    const call = event.source === parent ? calls.get(event.data?.id) : undefined;
    if (call === undefined) return;
    calls.delete(event.data.id);
    if ("error" in event.data) call.no(new Error(event.data.error));
    else call.ok(event.data.value);
  });
  const style = document.documentElement.style;
  style.colorScheme = init.theme.dark ? "dark" : "light";
  for (const [name, color] of Object.entries(init.theme.colors)) style.setProperty("--tg-" + name.replaceAll("_", "-"), color);
  window.app = Object.freeze({
    user: init.user,
    theme: init.theme,
    send: (data) => ask({ do: "send", data }),
    read: (tool, input = {}) => ask({ do: "read", tool, input }),
    close: () => ask({ do: "close" }),
  });
}`;

const SHELL_SCRIPT = `
const tg = window.Telegram?.WebApp;
const note = document.querySelector("p");
const bridge = ${BRIDGE};

async function post(body) {
  const response = await fetch(location.pathname, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ initData: tg.initData, ...body }),
  }).catch(() => { throw new Error("The server cannot be reached"); });
  const answer = await response.json().catch(() => ({}));
  if (response.status === 401) throw new Error("This page was open for too long. Open it again from the message.");
  if (!response.ok) throw new Error(answer.error ?? "The server did not answer");
  return answer;
}

// One request after the other: a page that asks in a loop must not keep the server busy.
let line = Promise.resolve();
function inLine(work) {
  const done = line.then(work);
  line = done.catch(() => {});
  return done;
}

async function serve({ do: what, data, tool, input }) {
  if (what === "close") return tg.close();
  if (what === "read") return (await inLine(() => post({ do: "read", tool, input }))).value;
  if (what !== "send") throw new Error("This request is not known");
  // A press in the frame counts for this page too. Without one the page would speak for a person who only looked at it.
  if (navigator.userActivation?.isActive === false) throw new Error("send works only right after the person pressed something");
  const call = crypto.randomUUID();
  await inLine(() => post({ do: "send", call, data }));
}

/** The agent's page, with the bridge as its first script. */
function withBridge(html) {
  const { first_name: first = "", last_name: lastName = "" } = tg.initDataUnsafe.user ?? {};
  const init = {
    user: { name: (first + " " + lastName).trim() },
    theme: { dark: tg.colorScheme === "dark", colors: { ...tg.themeParams } },
  };
  const script = "<script>(" + bridge + ")(" + JSON.stringify(init).replaceAll("<", "\\\\u003c") + ")</" + "script>";
  return "<!doctype html>" + script + html.replace(/^\\s*<!doctype[^>]*>/i, "");
}

async function start() {
  if (!tg?.initData) throw new Error("Open this page in Telegram, with the button under a message of the bot.");
  tg.ready();
  tg.expand();
  if (tg.isVersionAtLeast("7.7")) tg.disableVerticalSwipes();
  const { html, title } = await post({ do: "open" });
  document.title = title;
  const frame = document.createElement("iframe");
  frame.title = title;
  frame.setAttribute("sandbox", "allow-scripts allow-forms");
  addEventListener("message", async (event) => {
    if (event.source !== frame.contentWindow) return;
    if (event.data?.frame === "ready") {
      note.remove();
      frame.contentWindow.postMessage({ html: withBridge(html) }, "*");
      return;
    }
    const id = event.data?.id;
    if (typeof id !== "number") return;
    const answer = await serve(event.data).then((value) => ({ value }), (error) => ({ error: error.message }));
    frame.contentWindow.postMessage({ id, ...answer }, "*");
  });
  frame.src = location.pathname + "/frame";
  document.body.append(frame);
}

start().catch((error) => { note.textContent = error.message; });
`;

export const SHELL_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Mini app</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<style>
  html, body { margin: 0; height: 100%; background: var(--tg-theme-bg-color, #fff); color: var(--tg-theme-text-color, #222); font: 16px system-ui, sans-serif; }
  p { padding: 24px; text-align: center; }
  iframe { position: fixed; inset: 0; width: 100%; height: 100%; border: 0; }
</style>
</head>
<body><p>Loading…</p><script>${SHELL_SCRIPT}</script></body>
</html>
`;

/** Writes the page it is given into itself, so that page runs under the rules of FRAME_HEADERS. */
export const FRAME_PAGE = `<!doctype html><script>
addEventListener("message", function take(event) {
  if (event.source !== parent || typeof event.data?.html !== "string") return;
  removeEventListener("message", take);
  document.open();
  document.write(event.data.html);
  document.close();
});
parent.postMessage({ frame: "ready" }, "*");
</script>
`;

const COMMON = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" };

/** Only Telegram's and its own script; its frame can go nowhere but to this server. */
export const SHELL_HEADERS = {
  ...COMMON,
  "content-security-policy":
    `default-src 'none'; script-src https://telegram.org 'sha256-${createHash("sha256").update(SHELL_SCRIPT).digest("base64")}'; ` +
    `style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors ${TELEGRAM_WEB}`,
};

/** What an agent wrote has no origin, so no cookies or storage of this server, and it can load nothing from anywhere. */
export const FRAME_HEADERS = {
  ...COMMON,
  "content-security-policy":
    "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; " +
    "img-src data: blob:; media-src data: blob:; font-src data:; worker-src blob:; connect-src data: blob:; " +
    `base-uri 'none'; form-action 'none'; frame-ancestors 'self' ${TELEGRAM_WEB}`,
};
