# Using Manual Design

A step-by-step guide to every way of using Manual Design: capturing a page, editing it with the mouse or
your hands, and turning your edits into real code with Claude.

- [Try it online, no install](#try-it-online-no-install)
- [1. Which path is for you?](#1-which-path-is-for-you)
- [2. Install](#2-install)
- [3. Get a page into the editor](#3-get-a-page-into-the-editor)
  - [A. Paste a URL](#a-paste-a-url)
  - [B. The "Design this page" browser extension](#b-the-design-this-page-browser-extension)
  - [C. Ask Claude to open it (MCP)](#c-ask-claude-to-open-it-mcp)
  - [D. From the terminal](#d-from-the-terminal)
- [4. Edit with the mouse and keyboard](#4-edit-with-the-mouse-and-keyboard)
- [5. Edit with your hands](#5-edit-with-your-hands)
- [6. Turn your edits into code](#6-turn-your-edits-into-code)
  - [Option 1: Claude Code with the MCP server (recommended)](#option-1-claude-code-with-the-mcp-server-recommended)
  - [Option 2: Claude Desktop with the MCP server](#option-2-claude-desktop-with-the-mcp-server)
  - [Option 3: Copy for Claude (no setup)](#option-3-copy-for-claude-no-setup)
  - [Option 4: Export HTML or the raw edits](#option-4-export-html-or-the-raw-edits)
- [7. Example workflows](#7-example-workflows)
- [8. Run your own capture server](#8-run-your-own-capture-server)
- [9. What stays on your computer](#9-what-stays-on-your-computer)
- [10. Troubleshooting](#10-troubleshooting)

---

## Try it online, no install

The website at **https://manual-design-steel.vercel.app** is free to use and has three things that work entirely in your browser:

- **The browser extension**, as a download: capture any page you're looking at and edit it, with no Node.js
  or command line. See [Install the extension without the command line](#install-the-extension-without-the-command-line).
- **The gesture playground** ([manual-design-steel.vercel.app/playground.html](https://manual-design-steel.vercel.app/playground.html)): try the hand
  gestures and precision tests with your webcam.
- **This guide** ([manual-design-steel.vercel.app/guide.html](https://manual-design-steel.vercel.app/guide.html)).

Pasting a URL to capture a page needs a real browser running on a server, which costs money to host, so the free
website doesn't do it. Use the extension instead, or [install Manual Design on your computer](#2-install) (free, and
everything stays local), or [run your own capture server](#8-run-your-own-capture-server).

## 1. Which path is for you?

| You want to… | Use |
| --- | --- |
| Try it on any website, with nothing to set up | [Browser extension](#install-the-extension-without-the-command-line) |
| Paste any URL and open it in the editor | [Paste a URL](#a-paste-a-url) (after [installing](#2-install)) |
| Edit a page behind a login, your `localhost` dev server, or a page exactly as you see it right now | [Browser extension](#b-the-design-this-page-browser-extension) |
| Change your own site and have the code updated for you | [Claude Code + MCP](#option-1-claude-code-with-the-mcp-server-recommended) |
| Hand a redesign to a developer or another AI tool | [Copy for Claude](#option-3-copy-for-claude-no-setup) or [Export edits](#option-4-export-html-or-the-raw-edits) |
| Show a client a quick mock-up of their own site | Paste a URL, edit, then [Export HTML](#option-4-export-html-or-the-raw-edits) |

The mouse works everywhere. Hand gestures are optional and need only a webcam.

## 2. Install

You need [Node.js](https://nodejs.org) 20 or newer and Chrome or Microsoft Edge.

```bash
git clone https://github.com/sosayessicaSE/manual-design.git
cd manual-design
npm install
npm run dev
```

Leave `npm run dev` running and open **http://localhost:5173**.

> On Windows, run these in PowerShell or the VS Code terminal. Paths with spaces are fine.

## 3. Get a page into the editor

Every path ends in the same editor. A capture is a real, editable HTML copy of the page (not a screenshot),
with its scripts removed so nothing moves on its own while you edit.

### A. Paste a URL

1. Open http://localhost:5173.
2. Type an address, with or without `https://` (for example `example.com` or `example.com/pricing`).
3. Pick the page width to capture: Desktop 1440, Laptop 1280, Tablet 768 or Phone 390.
4. Press **Open in editor**. The page loads in your Chrome or Edge in the background, is scrolled once so
   lazy-loaded images appear, and then opens full size in the editor.

Your recent pages are listed under the box, and each capture has its own link
(`editor.html?capture=<id>`) so you can come back to it later. You can also capture from the editor's
top bar, or reopen one from **Saved snapshots…**.

**Pages behind a login (local only):** in the editor press **Sign in first…**. A visible browser window
opens with its own profile (kept in `.capture-profile/`, separate from your normal browser). Sign in,
go to the page you want, then press **Capture that window**.

### B. The "Design this page" browser extension

The extension captures the tab you're looking at, exactly as you see it: signed-in pages, `localhost`,
dev builds, text you typed into forms and canvas drawings.

#### Install the extension without the command line

1. Download **[manual-design-extension.zip](https://manual-design-steel.vercel.app/manual-design-extension.zip)** from the website.
2. Unzip it. You get a `manual-design-extension` folder. Keep it somewhere it won't be deleted: the browser
   loads the extension from that folder every time it starts.
3. Open `chrome://extensions` (or `edge://extensions`).
4. Turn on **Developer mode** (top right in Chrome, left side in Edge).
5. Click **Load unpacked** and choose the `manual-design-extension` folder (the one that contains `manifest.json`).
6. Optional: pin the Manual Design icon to the toolbar.

To update, download the zip again, replace the folder's contents, and press the reload arrow on the extension's
card in `chrome://extensions`.

#### Or build it yourself

1. In your Manual Design folder ([section 2](#2-install)), run `npm run build:extension`. This creates a `dist-extension` folder.
2. Open `chrome://extensions` (or `edge://extensions`).
3. Turn on **Developer mode** (top right in Chrome, left side in Edge).
4. Click **Load unpacked** and choose the `dist-extension` folder.
5. Optional: pin the Manual Design icon to the toolbar.

**Use it:**

1. Go to any page.
2. Click the Manual Design toolbar button, or right-click and choose **Design this page**, or press **Alt+Shift+D**.
3. The page opens in a new tab in the editor, which is built into the extension. Your original tab is not
   changed or reloaded.
4. Edit it (see [section 4](#4-edit-with-the-mouse-and-keyboard)).
5. **Export HTML** and **Export edits** work offline, straight from the extension.
6. To use it with Claude, press **Save to Manual Design**. That uploads the page and your edits to your
   running Manual Design app (`http://localhost:5173` by default; change it in the extension's options).
   Chrome asks once for permission to reach that address. Until you press it, the capture never leaves your browser.
   This needs Manual Design running on your computer ([section 2](#2-install)) or your own server; the free website
   can't receive pages. Without it, use **Export HTML**, **Export edits**, or **Copy for Claude**.

**If the copy doesn't match the original** (often on sites that keep their styles on another domain), the
editor shows **Copy site styles**. Click it, allow access, and capture again.

Limits: browser pages (`chrome://`, the Web Store) can't be captured, WebGL/3D canvases usually come out
blank, and for `file://` pages you need to turn on "Allow access to file URLs" for the extension.

### C. Ask Claude to open it (MCP)

Once the MCP server is set up ([section 6](#6-turn-your-edits-into-code)), just tell Claude:

> Open example.com in Manual Design.

Claude captures the page and opens the editor in your browser. It starts `npm run dev` for you if it isn't running.

### D. From the terminal

```bash
npm run capture -- https://example.com --width 1440
```

The snapshot is saved in `snapshots/` and shows up under **Saved snapshots…** in the editor.

## 4. Edit with the mouse and keyboard

Edits are free-form: moving or resizing an element never pushes the rest of the page around. You decide
where everything goes; Claude later works out the real layout.

| To… | Do this |
| --- | --- |
| Select an element | Click it. Hovering shows what you'd select. |
| Select the element around it | `[`, Escape, double-click, or the **Parent** button |
| Select inside it | `]` |
| Move | Drag it |
| Nudge | Arrow keys: 1px, with Shift: 10px |
| Resize the box | Drag an edge handle. Shift keeps the proportions. |
| Make text bigger or smaller | Drag a **corner** handle of a text element. Its font size changes and is exported as a font size. |
| Resize a text box so the text rewraps | Drag an edge handle, or hold Ctrl while dragging a corner |
| Hide (remove) an element | `H` or **Hide** |
| Place without snapping | Hold Alt while dragging |
| Undo / redo | Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z) |
| Start over | **Reset** removes all edits on this page |

**Snapping** (on by default, **Snap** button): elements snap to other elements' edges and centres, the page
edges and centre, equal spacing between neighbours, and an 8px grid. Pink guides show what it snapped to,
with the gap sizes.

**Axis lock** (on by default, **Axis lock** button): a drag that starts clearly horizontal or vertical stays
on that line, so it can't drift out of alignment. Move about 28px sideways to break the lock.

Edits save automatically after every change.

## 5. Edit with your hands

All you need is a webcam. Tracking runs entirely in your browser; no video is uploaded or saved.

**Set up:**

1. Sit about an arm's length from the camera, with your hand and forearm in view and the room reasonably lit.
2. In the editor press **Start camera** and allow the webcam. A small preview appears in the corner.
3. Press **Calibrate** and follow the prompts: hold your hand open, then pinch. This learns your hand and
   how steady it is, and sets the thresholds for you. Re-calibrate if you change seat or lighting.

**Gestures:**

| Action | Gesture |
| --- | --- |
| Point | Move your hand (right hand by default) |
| Grab | Pinch your thumb and index finger together |
| Let go | Open your fingers |
| Fine adjust | Hold your other hand open (or hold Shift): movement becomes 5x slower |
| Scale | While grabbing with one hand, pinch with the other and spread or close your hands |
| Press a toolbar button | Point at it and pinch |

The ring around the pointer fills as you close a pinch, turns orange while dragging, blue in fine-adjust mode,
and dashed when a drag is paused because your fingers started opening. Letting go puts the element back where
it was just before your fingers opened, so releasing never nudges it.

**Tips for precision:**

- Use big movements to get close and fine-adjust mode for the last pixels.
- Leave snapping on: it does most of the precise alignment for you.
- Mix freely: grab with your hand, nudge with the arrow keys.

**Practise first:** the gesture playground ([online](https://manual-design-steel.vercel.app/playground.html), or http://localhost:5173/playground.html when running locally) has a free-play mode and
two precision tests (tap a small dot, drag a box into an outline) that report your error in pixels for hand
and mouse side by side. **Tuning** there lets you change the pointer hand and the sensitivity.
**Record** saves your hand movements (landmark coordinates only, no video) so problems can be reproduced; see
the README's "Recording your real hand data".

## 6. Turn your edits into code

Manual Design doesn't just send pixel offsets. For each change it writes a design brief:

- **Where it is in the code:** a selector, the element's text, classes, opening tag and its ancestors.
- **What changed:** "moved 40px right", "resized 300×40 → 360×40", "font-size 16px → 20px", "removed".
- **Why:** what it now lines up with, the new spacing to its neighbours (and what it was), whether it now comes
  before or after a sibling, or whether it moved into another section.
- **Exact CSS** as a fallback that reproduces the edit literally.

Claude is told to implement the *intent* with real, responsive layout in your existing styling approach, not
with transforms. A brief looks like this:

```markdown
## 1. Move a “Start free” 140px right; its horizontal centre lines up with p “Smart irrigation for small farms”

- **Element:** `#hero a.btn.btn-primary` with text “Start free”
- **Inside:** `section#hero` › `div.container`
- **Box:** 120×40 at (100, 230) → 120×40 at (240, 230)
- **Spacing now:** 40px above (h1 “Grow more with less”, was 20px)
- **Exact CSS:** `translate: 140px 0px;`
```

### Option 1: Claude Code with the MCP server (recommended)

Best when you're changing your own site, because Claude can edit the code directly.

1. Add the server once (replace the path with where you cloned Manual Design):

   ```bash
   claude mcp add --scope user manual-design -- npx tsx /path/to/manual-design/src/mcp/server.ts
   ```

   On Windows use the full path, for example `C:\Users\you\manual-design\src\mcp\server.ts`.

2. Open Claude Code **in your website's project folder** (not in the Manual Design folder).
3. Say: *"Open http://localhost:3000 in Manual Design"* (your dev server) or your live URL.
4. Rearrange the page in the editor that opens.
5. Say: *"Apply my changes"*. Claude reads the brief with `get_design_changes`, finds each element in your code
   and implements it.
6. Check the result in your dev server, capture again if you want another round.

Useful things to ask:

- *"What did I change?"* — summarises your edits.
- *"Make the pricing cards the same width and line them up"* — Claude edits the open page itself with
  `apply_edits`; you see it move live and can undo with Ctrl+Z.
- *"Apply only changes 1 to 3."*

You can also use the built-in prompt **implement_design_changes** from Claude Code's `/` menu.

### Option 2: Claude Desktop with the MCP server

1. Open Claude Desktop → Settings → Developer → **Edit Config**, which opens `claude_desktop_config.json`.
2. Add:

   ```json
   { "mcpServers": { "manual-design": { "command": "npx", "args": ["tsx", "/path/to/manual-design/src/mcp/server.ts"] } } }
   ```

   On Windows:

   ```json
   { "mcpServers": { "manual-design": { "command": "cmd", "args": ["/c", "npx", "tsx", "C:\\path\\to\\manual-design\\src\\mcp\\server.ts"] } } }
   ```

3. Restart Claude Desktop. Then ask it to open a page, edit, and ask for the changes. Claude Desktop can't edit
   your code by itself, so it gives you the code changes to paste, unless you've given it a filesystem tool.

**MCP tools available to Claude:**

| Tool | What it does |
| --- | --- |
| `open_in_editor` | Captures a URL (or reopens a snapshot) and opens it in the editor |
| `get_design_changes` | Your edits as the brief above, in Markdown or JSON |
| `get_page_outline` | The page's element tree with ids and sizes; can search by text |
| `apply_edits` | Moves, resizes, scales or hides elements in the open editor |
| `list_snapshots` | Captured pages, newest first |

Settings: `MD_API_URL` points the server at another port or a hosted capture server, and `MD_NO_OPEN=1` stops
it opening the browser.

### Option 3: Copy for Claude (no setup)

1. In the editor press **Copy for Claude**.
2. Paste into any Claude chat (claude.ai, Claude Code, or another assistant) together with the relevant code,
   or in a project that already has your code.
3. Ask it to implement the changes.

### Option 4: Export HTML or the raw edits

- **Export HTML** downloads the edited page as a single HTML file. Good for showing a mock-up to a client or
  teammate: it opens in any browser.
- **Export edits** downloads the change list as JSON (before and after boxes for each element), for your own
  scripts or tools.

## 7. Example workflows

**Pitch a redesign to a client (freelancers, agencies)**

1. Paste the client's URL, capture at Desktop width.
2. Move the hero call-to-action up, enlarge the headline, hide the clutter.
3. **Export HTML** and send it, or screen-share the editor.
4. Once they agree, **Copy for Claude** gives you the implementation brief.

**Tweak your own site (founders, developers)**

1. Run your site locally and open Claude Code in its folder.
2. *"Open localhost:3000 in Manual Design."*
3. Drag things where you want them.
4. *"Apply my changes."* Review the diff, commit.

**Fix a page behind a login (dashboards, admin panels)**

1. Open the page in Chrome, press **Alt+Shift+D**.
2. Edit, then **Save to Manual Design**.
3. In Claude Code: *"Get my latest design changes and implement them."*

## 8. Run your own capture server

For a team or a public deployment, the cloud server captures pages in a headless Chromium on the server.

```bash
npm run build && npm start                       # http://localhost:8080
# or
docker build -t manual-design .
docker run -p 8080:8080 -v md-data:/data manual-design
```

In cloud mode, the browser goes through an egress proxy that refuses private and local addresses, captures are
rate-limited, and there's no shared list of captures (each capture id is an unguessable link). Point the
extension's options and `MD_API_URL` at your server to use it. All settings and the API are in
[capture-api.md](capture-api.md).

## 9. What stays on your computer

- **Local mode** (`npm run dev`): everything, captures and edits, stays in the `snapshots/` folder.
- **Extension:** captures stay in the browser until you press **Save to Manual Design**, and then go only to the
  address in its options. Password fields are never copied.
- **Hand tracking:** runs in the browser. No video is recorded or sent. The hand model is downloaded once from
  Google's MediaPipe storage.
- **Claude:** only sees what you ask it to read through MCP or what you paste.

## 10. Troubleshooting

| Problem | Fix |
| --- | --- |
| "Could not start Chrome or Edge for capture" | Install Chrome or Edge, or set `MD_CHROMIUM_PATH` to a Chromium binary |
| The capture looks different from the original | Try the extension, which copies the page exactly as rendered. With the extension, use **Copy site styles** if it appears. |
| Images are missing | Some images load only on scroll or need a sign-in; use the extension on the signed-in page |
| Claude says it can't reach the editor | Make sure Manual Design's folder path in the MCP config is right. The server starts its own editor on the next free port if 5173 is taken; see `.manual-design-dev.log`. |
| The camera doesn't start | Allow camera access for localhost in the browser's site settings, and close other apps using the webcam |
| The pointer jitters or pinches don't register | Re-run **Calibrate**, improve the lighting, keep your whole hand in view, and use fine-adjust mode |
| Wrong hand is the pointer | Change it under **Tuning** in the playground; the editor uses the same settings |
| The website says it can't open pages | That's expected on the free website. Use the extension, or run Manual Design on your computer ([section 2](#2-install)) |
| "Save to Manual Design" fails | Check that `npm run dev` is running and that the address in the extension's options is right, then allow access when Chrome asks |

Still stuck? [Open an issue](https://github.com/sosayessicaSE/manual-design/issues/new/choose).
