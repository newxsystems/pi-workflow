# ME4: agents send files, and the supervisor gets a workspace and a browser

Asked for by the owner on 2027-01-01. Built on M6 (Docker), ME1, MC1 and ME3.

1. **The final answer lists files.** `files: "<field>"` on `ctx.agent` names a field of the answer that holds paths in the step's environment.
   `finish` looks at each: a regular file inside the workspace, not empty, at most 50 MB, at most 20 files. Otherwise the agent is told what is
   wrong and can finish again; that counts as an unusable answer.
2. **`ctx.send` takes files**: `files: { from: <environment>, paths }`. They are copied out of the environment and posted after the text, in a
   step of their own (`<key>:files`), so a retry does not post the text again. Replies to them go to the same session.
3. **Telegram**: images and mp4 videos as an album, everything else as documents, at most 10 in one message. An image that Telegram refuses, for
   example a very long screenshot, goes as a document. A connection without `postFiles` cannot send files.
4. **An idle run's containers stop** after five quiet minutes, or at the next start of the host (`rest` of an environment kind), and start again with the next command. Files in `/workspace` stay; `/tmp` and
   running programs do not.
5. **The supervisor** (version 3) has the tools read, write, edit and bash in its own Docker workspace, with the image of the researchers, so also
   their browser `playwright-cli`. The container starts with its first use, and with
   `onUse: true` in the reference Docker is not asked before that, so a plain question is answered without Docker. When the files cannot be sent it says so.
6. An answer needs a text: Telegram refuses an empty message.

Not part of this: files that people send to the bot.

Known limits: a file that a later reply asks for is gone when that reply starts a new run, whose workspace is empty. When a step that posts more than
one album stops in the middle, its next try posts the first album again; when it fails for
good, a reply to an album that did arrive begins a new conversation. The check for "inside the workspace" is against mistakes: an agent with `bash` can
copy any file it can read into the workspace.
