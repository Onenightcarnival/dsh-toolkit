# dsh-html

**English** | [中文](README.zh.md)

HTML design plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`). Entry: open an `.html` / `.htm` file in the right sidebar; the preview shows as **HTML editor**. With [dsh-better-sidebar](#with-dsh-better-sidebar) the preview opens in its editor tabs.

## Features

| Action | Behavior |
|---|---|
| Preview | `.html` / `.htm` open in **HTML editor** by default; a change to the file or its local dependencies re-renders the preview and restores the scroll position. The toolbar's viewer menu keeps the built-in **HTML** and **Text** viewers |
| Pick element | Toolbar **Pick element**. The element under the pointer shows a blue frame and a label; a click inserts it as a quote into the Session's chat input and focuses the input; picks can follow one another. While picking, the page's own clicks, submits and context menus do nothing. `Esc` or the button again exits |
| Edit text | Toolbar **Edit text**. Text that can be changed in place shows a green frame, other elements a gray one; a click into green-framed text starts editing. `Enter` saves, `Shift` + `Enter` inserts a line break, `Esc` cancels, a click elsewhere saves. Saving writes the source file, see [Text editing](#text-editing) |
| Page scripts | Toolbar **Run page scripts** toggle, per tab; the default follows **Settings → Developer tools**, like the built-in HTML preview's interactive preview. The two documents are described in [Preview documents](#preview-documents) |
| Skills | `html-prototype` (UI prototypes, landing pages, component mockups), `html-slides` (slide decks), `html-report` (data reports, dashboards): how to write one self-contained HTML file and how to revise it from quotes |

Hints and results show inside the preview and disappear after about 3 seconds.

## With dsh-better-sidebar

dsh-better-sidebar opens files in its own editor tabs. dsh-html registers there as the HTML viewer, above the sidebar's built-in HTML viewer.

| Item | Behavior |
|---|---|
| Toolbar | Pick, edit and page script toggles in a row above the preview; the editor header keeps the path box and the refresh button |
| Changes | A change to the file or its local dependencies re-renders the preview |
| Built-in HTML viewer | Restored by turning off **HTML editor** in the sidebar's settings (Side card) |
| File size | Above the sidebar's editable size, the preview shows that the file is too large |

## Quote format

Each pick inserts one quote, numbered after the element quotes already in the input. The input shows the file name, line, label and element text; the sent message carries the following as a Markdown blockquote:

````text
## HTML Element 1
File: site/index.html
Lines: 20
Selector: body > main.hero > button.primary
Source:
```html
<button class="primary">Start now</button>
```
````

| Field | Content |
|---|---|
| `File` | File path in the Session's workspace |
| `Lines` | First and last source line of the element |
| `Selector` | CSS selector in the rendered document: up to a unique `id`, at most 5 levels, with the first two classes and a type index |
| `Source` | The element's source; above 2,000 characters, the head and tail with `…` in between |

Elements created by a page script at runtime have no source position of their own. Their quote states `Created at runtime by a script; rendered HTML:` with the rendered HTML (at most 2,000 characters), followed by the lines and start tag of the nearest ancestor with a source position.

## Preview documents

Both documents run in an opaque-origin iframe with `sandbox="allow-scripts"` and cannot reach the host page; the plugin's preview bridge is their first script.

| Item | Page scripts stopped | Page scripts running |
|---|---|---|
| Page scripts and inline handlers | Removed (DOMPurify) | Run |
| Network | Blocked by CSP; only `data:` images, fonts and media | Allowed |
| Local stylesheets `<link rel="stylesheet">` | Inlined as `<style>` | Loaded as blob URLs inside the sandbox |
| Local scripts `<script src>` | Not loaded | Loaded as blob URLs inside the sandbox |
| Local images `<img src>` | Inlined as `data:` URLs | Inlined as `data:` URLs |
| Link `href`, `<iframe>`, `<object>`, `<embed>` | Removed | Kept |

Local dependencies are read by path relative to the source file's directory, and their changes are watched. Only classic scripts (`.js`), stylesheets (`.css`) and images (png, jpg, gif, webp, avif, svg, ico, bmp) declared directly in the markup are handled; ES modules, CSS `url()` / `@import`, runtime `fetch` and dependencies of documents with `<base href>` are not. Limits: 64 dependencies, 4 MiB each, 32 MiB in total; a failed script or stylesheet read fails the preview, a failed image read skips the image.

## Text editing

Before rendering, the source is parsed with parse5 for source positions; every element carries a `data-dsh-node` index that maps quotes and edits to the source file.

| Item | Rule |
|---|---|
| Editable elements | An explicit end tag, a single non-empty text child, no `<` in the source text; not raw-text or form elements such as `script`, `style`, `textarea`, `title`, `template`, `option`, `select`, and not `html`, `head`, `body` |
| Not editable | Text mixed with child elements, elements with an omitted end tag (such as an unclosed `<li>`), text created or changed by a script, documents above 8 MiB (whose quotes also carry no lines) |
| Written range | Only the smallest changed character range is replaced; untouched character references (such as `&amp;`, `&nbsp;`) keep their spelling. `&`, `<` and `>` in new text are written as character references |
| File preservation | Byte order mark, line endings, file mode and every byte outside the range are unchanged; a temporary file in the same directory replaces the file by rename |
| Conflict | When the source range no longer holds the previewed text, the write is refused and the preview re-renders from the current file |
| Text differs from source | Text a page script changed is not written back; a hint shows and the preview re-renders |

## Install

```sh
dsh plugin --profile web add file:./onenightcarnival-dsh-html-<version>.tgz
```

Artifacts are on [Releases](https://github.com/Onenightcarnival/dsh-toolkit/releases). The standalone package and the integrated package are mutually exclusive.

## Configuration

| Key | Default | Effect |
|---|---|---|
| `enabled` | `true` | `false` registers neither the edit endpoint nor the skills |
| `skills` | `true` | `false` leaves out the `html-*` skills |

The client preview loads with the plugin; without the edit endpoint, saving fails with a hint.

## Endpoint

| Request | Response |
|---|---|
| `POST /api/dsh-html/edit`, body `{ path, start, end, expected, replacement }` | `200` `{ ok: true }`; failures are `{ ok: false, code, error }`: `invalid` (`400`, or `401` / `403` / `405`), `conflict` (`409`), `unreadable` (`404`), `unwritable` (`500`) |

| Boundary | Contract |
|---|---|
| Access | Loopback, same-origin browser markers and the GUI session cookie only; a missing cookie returns `401`; `POST` only |
| File | `path` is absolute, ends in `.html` / `.htm`, UTF-8, at most 8 MiB |
| Range | `start` and `end` are UTF-16 indexes into the decoded text without its byte order mark; `expected` must equal the range's current text |
| Text | Neither `expected` nor `replacement` contains `<`; each at most 65,536 UTF-16 code units. The endpoint rewrites character data only and cannot add or change tags |

## Development

```sh
pnpm install
pnpm --filter @onenightcarnival/dsh-html run build        # lib/index.js (host), lib/client.js (client)
pnpm --filter @onenightcarnival/dsh-html run typecheck
pnpm --filter @onenightcarnival/dsh-html run test         # source positions, text replacement, quote format, edit endpoint, skill files
pnpm --filter @onenightcarnival/dsh-html pack
```

| File | Responsibility |
|---|---|
| `src/protocol.ts` | Edit endpoint path, request and response types, limits, HTML suffix check |
| `src/edit.ts` | Edit request validation, range comparison, atomic write |
| `src/index.ts` | Host plugin: edit endpoint and skill registration |
| `src/skills.ts` / `src/skill-format.ts` / `src/skills/*.md` | Skill files, frontmatter parsing and the registered list |
| `src/client/index.tsx` | Client plugin: preview definition, document body and toolbar registration, better-sidebar viewer registration, quote insertion, edit requests |
| `src/client/HtmlEditorBody.tsx` | Preview core: document building, iframe messages, pick and edit handling, hints; kernel document body |
| `src/client/HtmlEditorAction.tsx` | Toolbar pick, edit and page script toggles; kernel toolbar slot |
| `src/client/SidebarViewer.tsx` / `viewer-path.ts` / `file-watch.ts` | better-sidebar file viewer, its path forms and change watching through the kernel's `file` resources |
| `src/client/bridge.ts` | Preview bridge inside the iframe: highlight, pick, text editing, scroll reports |
| `src/client/source-map.ts` | parse5 source positions and `data-dsh-node` annotation |
| `src/client/text-edit.ts` | Mapping of a text change to a source range |
| `src/client/quote.ts` | Quote text and chat input summary |
| `src/client/document.ts` / `pack.ts` / `read-relative.ts` / `bytes.ts` | The two iframe documents, local dependency packing and reads, encoding |
| `src/client/state.ts` | Per-tab mode, script toggle and scroll position |

Preview packing and the document bootstrap derive from `@deepseek-ai/dsh-client-ui-sidebar-documentpreview`; see [SOURCE_NOTICES.txt](SOURCE_NOTICES.txt).

## License

MIT
