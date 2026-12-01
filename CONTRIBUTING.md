# Contributing to Manual Design

Thanks for helping. Bug reports, sites that capture badly, gesture tuning, new input devices, docs
and code are all welcome.

## Before you start

- **Small fixes** (typos, clear bugs, docs): open a pull request directly.
- **Bigger changes** (new features, new dependencies, changes to the capture format or the HTTP/MCP API):
  open an issue first so we can agree on the approach before you spend time on it.
- **Security problems:** don't open a public issue. See [SECURITY.md](SECURITY.md).

## Setup

Requires Node 20+. Local captures use your installed Chrome or Edge.

```bash
git clone https://github.com/sosayessicaSE/manual-design.git
cd manual-design
npm install          # also copies the MediaPipe WASM files into public/
npm run dev          # home page + editor at http://localhost:5173
```

Other entry points:

| Command | What it does |
| --- | --- |
| `npm test` | Unit and integration tests (Vitest) |
| `npm run build` | Type check and production build |
| `npm run build:extension` | Builds the browser extension into `dist-extension/` |
| `npm run test:extension` | Builds the extension and runs its checks in a real Chromium |
| `npm run mcp` | Starts the MCP server on stdio |
| `npm run bench` | Gesture precision benchmark with simulated hands |
| `npm start` | Cloud capture server on port 8080 (run `npm run build` first) |

## Making a change

1. Fork the repository and create a branch from `main`.
2. Keep the change focused: one fix or feature per pull request.
3. Add or update tests for behaviour you change. Gesture changes should keep `npm run bench` at least as
   good as before; paste the before and after numbers in the pull request.
4. Run `npm test` and `npm run build` before pushing. If you touched `src/extension` or `src/capture`,
   also run `npm run test:extension`.
5. Update the README or `docs/` when you change how something is used.
6. Open a pull request and fill in the template.

## Code style

- TypeScript, ES modules, no framework in the editor.
- Match the style of the file you're editing. Prefer small, well-named functions over comments that
  explain what code does; use comments for why.
- Don't add runtime dependencies without discussing it in an issue first.

## Test data and privacy

- **Never commit real captures** (`snapshots/`), browser profiles (`.capture-profile/`) or screenshots
  of private pages. They can contain personal data, session content or other people's copyrighted work.
  Use the small fixtures in `tests/fixtures/` or `example.com`-style hosts instead.
- Hand recordings in `tests/recordings/` contain landmark coordinates only (no video). Only commit your
  own recordings, and only if you're happy for them to be public.
- Never commit API keys, tokens or `.env` files.

## Reporting a site that captures badly

Open a "Capture problem" issue with the URL (if it's public), the capture width, whether you used the
paste-a-URL page or the extension, and a screenshot of the original next to the captured copy.

## Contributor License Agreement

Before your first pull request can be merged, you need to sign the [Contributor License Agreement](CLA.md).
A bot comments on your pull request with instructions: reply with

> I have read the CLA Document and I hereby sign the CLA

and you're done for all future contributions. You keep the copyright to your work. The CLA lets the
maintainer offer Manual Design under other terms as well as the AGPL (for example a commercial license or a
hosted version), which helps keep the project funded. Every version that includes your work stays available
as open source.
