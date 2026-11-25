# Adopted from p2

The transcript renderer in `ui/` is copied and cut down from p2, the private Earendil app at
`/Users/ammi1378/Documents/OS/pi/apps/p2`, source commit `d4760131e`. p2 is not a dependency of this repository; its files
are copied, not imported.

The copied source files are `src/web/Chat.tsx`, `src/web/transcript.ts`, `src/web/activity/{ActivityRow,ActivitySheet,Detail,Label,ThoughtSlot,icons,model,activity.css}`, `src/web/Markdown.tsx`,
`src/web/Code.tsx`, `src/web/icons.tsx`, `src/web/Time.tsx`, `src/web/{virtual-list,use-chat-scroll,row-estimate}.ts`,
`src/web/scroll-gesture.ts`, `src/web/style.css` and the `src/runtime/*` helpers it still uses (`entry-images`, `conversation-stats`, `input`, `references`, `sender`, `shell`, `image-size`). The host,
RPC and plugin code around them is not copied.

p2 is MIT licensed:

MIT License

Copyright (c) 2025 Mario Zechner

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
