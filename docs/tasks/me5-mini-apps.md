# ME5: agents build mini apps

Asked for by the owner on 2027-01-01: no ready-made forms or dashboards, the agent writes a page of its own when the conversation is better served by one.
Built on ME4.

1. **The answer names a page.** `miniApp: "<field>"` on `ctx.agent` names an answer field of the schema `MiniApp`: `{ path, title }`. `finish` checks the file:
   HTML inside the workspace, at most 1 MB, and nothing loaded from the internet, which the page cannot reach.
2. **`ctx.send` takes it**: `miniApp: { from, path, title }`. The page is stored in the database first (`<key>:app`), so it opens also when the workspace is gone.
   Then the message goes out with a button. What the page sends back is a reply to that message: the same rules, the same session.
3. **The page's `window.app`**: `user`, `theme`, `send(data)`, `read(tool, input)`, `close()`. `send` works only right after a press. `read` runs a tool of the agent that `miniAppTools` of its
   definition lists, and gives the text that the agent would get. The app's author lists only tools that read.
4. **Telegram**: the bot's main Mini App is `<webhook path>/app`. Its page checks with the server who the person is (Telegram's signature, the `allow`
   list, one day) and shows the agent's page in a frame without an origin: no cookies, no internet, no access to this server but through `window.app`. A bot without
   a main Mini App sends the text and says what is missing.
5. **When to build one**: the description of the field and the supervisor's prompt say that text is the normal answer, then `ask`, then a file.
6. The supervisor is version 4. Old conversations are not carried over (owner: this is still a trial).

Known limits: pages stay in the database for good. Browsers have no rule against WebRTC, so the page loses it by script, and nested frames are removed; a page made to get
around that could still send out what it reads. The agent that wrote it has `bash` with internet and the same tools, so this gives it nothing new. Two presses on a page are two messages, unless the page prevents it.
