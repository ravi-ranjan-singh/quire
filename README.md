# Quire

A calm, native macOS reader for Markdown notes, built for reading an Obsidian vault rather than editing it.

The Swift/AppKit shell (`Sources/Quire`) provides the window, translucent sidebar, toolbar, menus, and file
watching, and serves the vault over a private `quire://` scheme. The reading UI (`web/`) is Preact plus
markdown-it, rendered in WebKit.

## Build & install

```sh
npm install
npm run build        # bundles the UI, compiles Swift, installs ~/Applications/Quire.app
```

Requires the Xcode Command Line Tools (no full Xcode needed) and Node 18+.

## Develop

```sh
npm run dev          # rebuilds the UI on change and serves it at http://localhost:4747
```

To run the native shell against the live `web/` folder: `swift build -c release && QUIRE_WEB_DIR=$PWD/web .build/release/Quire`.
`QUIRE_VAULT=/path` opens a different vault without changing the saved one.

## What it reads

Wikilinks (`[[note]]`, `[[note#heading|alias]]`), embeds (`![[image.png | 600]]`, `![[note#section]]`),
callouts (`> [!tip]`, foldable `[!note]-`), `==highlights==`, `%%comments%%`, `#tags`, frontmatter,
GFM tables and task lists, footnotes, and syntax highlighting (unlabelled code blocks are auto-detected).

Beyond Obsidian:
- **Drawings:** Excalidraw drawings render hand-drawn (Rough.js), from ```` ```excalidraw ```` JSON blocks in a note, from
  `![[name.excalidraw]]` embeds, and as pages of their own for every `.excalidraw.md` in the vault. Dark mode inverts
  them the way Excalidraw does.
- **Interactive visuals:** ```` ```visual ```` blocks (an HTML fragment) run inline in a sandboxed frame that takes the
  reader's theme, fonts and height.
- **Study mode:** notes marked `ai_generated: true` (or every note, in Settings) open with each `##` section blurred
  until clicked; `> [!answer]` callouts stay blurred until clicked. `reveal: false` in frontmatter opts a note out.
- **Folder pages** show the folder's `README.md` as an introduction; single-child folder chains are merged.
- **Due for revision** on Home: finished notes come back after 1, 3, 7, 14, then 30 days.

The authoring contract for drawings and visuals lives in career-copilot's `docs/note-visuals.md`.
`node scripts/shot.mjs --base <dev server> <note path>` screenshots notes (each drawing, each visual, the page) in
headless Chrome to check they render.

## Shortcuts

| | |
|---|---|
| ⌘K / ⌘P | Search notes and their contents |
| ⌘[ / ⌘] | Back / forward (or two-finger swipe) |
| ⌃⌘S or ⌘\ | Toggle library |
| ⌘. | Toggle contents |
| ⌘, | Settings (mode, theme, accent, background, fonts, reading options) |
| ⇧⌘A | Quick appearance panel |
| ⇧⌘L | Toggle light / dark |
| ⌘+ / ⌘− / ⌘0 | Text size |
| ⇧⌘H | Home |
| ⇧⌘O | Open a different vault |
| ⌘R | Reload vault |

The vault defaults to the one Obsidian last had open. Notes reload automatically when files change.
Reading progress is remembered per note and shown on Home and on folder pages.
