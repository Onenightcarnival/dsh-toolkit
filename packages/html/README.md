# dsh-html

**English** | [中文](README.zh.md)

HTML design plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`). Entry: open an `.html` / `.htm` file in the right sidebar; the preview shows as **HTML editor**. With [dsh-better-sidebar](#with-dsh-better-sidebar) the preview opens in its editor tabs.

## Features

| Action | Behavior |
|---|---|
| Preview | `.html` / `.htm` open in **HTML editor** by default; a change to the file or its local dependencies re-renders the preview and restores the scroll position. The toolbar's viewer menu keeps the built-in **HTML** and **Text** viewers |
| Pick element | Toolbar **Pick element**. The element under the pointer shows a blue frame and a label; a click inserts it as a quote into the Session's chat input and focuses the input; picks can follow one another. While picking, the page's own clicks, submits and context menus do nothing |
| Edit text | Toolbar **Edit text**. Text blocks that can be changed in place show a green frame, other elements a gray one; a click into green-framed text starts editing. `Enter` saves, `Esc` cancels, a click elsewhere saves; `Shift` + `Enter` breaks the line only in elements that keep line breaks (such as `<pre>`). See [Text editing](#text-editing) |
| Adjust style | Toolbar **Adjust style**. A click selects an element (violet frame) and the panel shows its text color, font size, weight, alignment, background, padding, margin, radius, width and height; a change shows at once and is written to the element's `style` attribute on release or `Enter`. See [Style and elements](#style-and-elements) |
| Tweaks | Toolbar **Tweaks**. Lists the CSS variables the document declares in `:root`: a color picker for colors, a slider for lengths and numbers, a text field for the rest; saving rewrites the declaration. See [Tweaks](#tweaks) |
| Undo / redo | Toolbar buttons, or `Cmd/Ctrl` + `Z` and `Cmd/Ctrl` + `Shift` + `Z` while the preview has focus. Steps back through the changes this preview wrote. See [Undo and redo](#undo-and-redo) |
| Viewport and zoom | Toolbar menu. Viewport: Auto, Desktop 1280, Tablet 768, Mobile 375; zoom: Fit width, 50% – 150%. A device viewport wider than the preview area shrinks under **Fit width** |
| Export | Toolbar menu: Standalone HTML, ZIP with local dependencies, Print / PDF. See [Export](#export) |
| Page scripts | Toolbar menu **Run page scripts**, per tab; the default follows **Settings → Developer tools**, like the built-in HTML preview's interactive preview. The two documents are described in [Preview documents](#preview-documents) |
| Skills | `html-prototype` (UI prototypes, landing pages, component mockups), `html-slides` (slide decks), `html-report` (data reports, dashboards): how to write one self-contained HTML file, how to declare adjustable variables and how to revise from quotes |

Pick, edit and style modes exclude one another; `Esc` or the button again exits. Hints and results show inside the preview and disappear after about 3 seconds. The panel sits below the preview when the preview area is narrower than 720px, otherwise to its right.

## With dsh-better-sidebar

dsh-better-sidebar opens files in its own editor tabs. dsh-html registers there as the HTML viewer, above the sidebar's built-in HTML viewer.

| Item | Behavior |
|---|---|
| Toolbar | A row above the preview; the editor header keeps the path box and the refresh button |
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

A file on an execution host and its local dependencies are read from that host; such a file is previewed and quoted, not written.

Local dependencies are read by path relative to the source file's directory, and their changes are watched. Only classic scripts (`.js`), stylesheets (`.css`) and images (png, jpg, gif, webp, avif, svg, ico, bmp) declared directly in the markup are handled; ES modules, CSS `url()` / `@import`, runtime `fetch` and dependencies of documents with `<base href>` are not. Limits: 64 dependencies, 4 MiB each, 32 MiB in total; a failed script or stylesheet read fails the preview, a failed image read skips the image.

## Source mapping

Before rendering, the source is parsed with parse5 for source positions; every element carries a `data-dsh-node` index that maps quotes and every edit to the source file. Each write replaces only the source span the change touches: the byte order mark, line endings, file mode and every byte outside the span are unchanged; a temporary file in the same directory replaces the file by rename.

| Case | Behavior |
|---|---|
| Conflict | When the source span no longer holds the previewed text, the write is refused and the preview re-renders from the current file |
| No reload | After a text, style, image or variable change is written, the preview keeps its page and scroll position; removing, duplicating and moving elements, undo and redo re-render it |
| Document limit | Documents above 8 MiB carry no source positions: quotes have no lines and no edit is available |

## Text editing

| Item | Rule |
|---|---|
| Text block | An element with an explicit end tag, text of its own that is not only whitespace, and only closed phrasing descendants (`a`, `b`, `strong`, `em`, `i`, `span`, `code`, `br` and the like); the outermost one when nested |
| Not editable | Elements with block-level children (text blocks inside them are editable), elements with an omitted end tag (such as an unclosed `<li>`), elements with a comment between text or `<` in the source text, `script` / `style` / `textarea` / `title` / `template` / `option` / `select` and `html` / `head` / `body`, text created or changed by a script |
| Phrasing elements | Stay as they are while editing: their tags and attributes are not written, only the text runs are; when phrasing elements were added or removed during editing, the write is refused and the preview re-renders |
| Written range | Each text run replaces only its smallest changed character range; untouched character references (such as `&amp;`, `&nbsp;`) keep their spelling. `&`, `<` and `>` in new text are written as character references |
| Text differs from source | Text a page script changed is not written back; a hint shows and the preview re-renders |

## Style and elements

The element selected under **Adjust style** shows in the panel, titled with its tag, `id` and first two classes.

| Control | Writes |
|---|---|
| Text color, Background | `color`, `background-color` as `#rrggbb`; **Clear** removes the declaration |
| Font size, Padding, Margin, Radius | `font-size`, `padding-*`, `margin-*`, `border-radius` in `px`; an empty field removes the declaration |
| Weight, Align | `font-weight`, `text-align` |
| Width, Height | `width`, `height`, any CSS length (such as `240px`, `50%`, `auto`); an empty field removes the declaration |
| Clear inline style | Removes the whole `style` attribute |
| Replace image (`<img>`) | Stores the chosen image in the directory of the current image (in the HTML file's directory when the current `src` is not a relative path inside it) and sets `src` to its relative path; an existing name gets a number. png, jpg, gif, webp, avif, svg, ico and bmp, at most 4 MiB |
| Alt text (`<img>`) | The `alt` attribute |
| Move up / Move down | Exchanges the element with the neighboring sibling element; the source between the two stays as it is |
| Duplicate element | Repeats the element's source after it; an element alone on its line gets its copy on a new line with the same indentation |
| Remove element | Removes the element's source; an element alone on its line takes the line's indentation and line break with it |

The panel's initial values come from the element's computed style; only changed properties are written. Untouched declarations of the `style` attribute keep their order and spelling. Move, duplicate and remove do not apply to `html`, `head`, `body` and elements with an omitted end tag; move also requires the neighboring sibling element to have an explicit end tag.

## Tweaks

The panel lists the CSS custom properties declared in top-level `:root` or `html` rules of the document's `<style>` elements; the last declaration of a name applies. Declarations inside at-rules such as `@media` and declarations in external stylesheets are not listed.

| Value | Control |
|---|---|
| One color: `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()` | Color picker, written as `#rrggbb` |
| One length: a number with `px`, `rem`, `em`, `%`, `vh`, `vw`, `pt`, `ch`, `s`, `ms`, `deg` and the like | Slider and number field, the unit kept |
| One number | Slider and number field |
| Anything else | Text field; a value with `;`, `{`, `}`, `<`, `>` or a line break is not written |

A slider runs from 0 (three times the value when negative) to three times the current value, and at least to the unit's usual ceiling (64 for `px`, 100 for `%`).

## Undo and redo

| Item | Rule |
|---|---|
| Scope | Each change this preview wrote is one step, at most 100 steps; a step restores the exact text before or after that change |
| Storage | Steps are journaled in the host process's memory and cleared on restart; at most 200 entries and 16 M characters, the oldest dropped first |
| External changes | When the file content inside a step's span changed, the undo is refused and the history is cleared; external changes outside the span do not affect it |
| New changes | Writing a new change clears the steps that could be redone |

## Export

| Target | Content |
|---|---|
| Standalone HTML | `<name>.standalone.html`: local images as `data:` URLs, local stylesheets as `<style>`, local classic scripts as inline scripts; the document is serialized again by the browser |
| ZIP | `<name>.zip`: the source file as written and each local dependency at its relative path; dependencies outside the file's directory are left out and counted in the notice |
| Print / PDF | Opens the print dialog, which saves a PDF or prints; rendered with the current **Run page scripts** setting. Page breaks and paper size come from the document's own `@media print` and `@page` |

Dependencies are recognized as in [Preview documents](#preview-documents). Standalone HTML and ZIP are saved through the browser's download.

## Install

```sh
dsh plugin --profile web add file:./onenightcarnival-dsh-html-<version>.tgz
```

Artifacts are on [Releases](https://github.com/Onenightcarnival/dsh-toolkit/releases). The standalone package and the integrated package are mutually exclusive.

## Configuration

| Key | Default | Effect |
|---|---|---|
| `enabled` | `true` | `false` registers neither the endpoints nor the skills |
| `skills` | `true` | `false` leaves out the `html-*` skills |

The client preview loads with the plugin; without the endpoints, saving fails with a hint.

## Endpoints

| Request | Response |
|---|---|
| `POST /api/dsh-html/edit`, body `{ path, kind, … }` | `200` `{ ok: true, id, start, end, replacement }`: `[start, end)` of the previous text became `replacement`; `id` serves undo and redo |
| `POST /api/dsh-html/asset`, body `{ path, directory, name, data }` | `200` `{ ok: true, reference }`: the image's path relative to the HTML file's directory |

Failures are `{ ok: false, code, error }`: `invalid` (`400`, or `401` / `403` / `405`), `conflict` (`409`), `unreadable` (`404`), `unwritable` (`500`).

| Boundary | Contract |
|---|---|
| Access | Loopback, same-origin browser markers and the GUI session cookie only; a missing cookie returns `401`; `POST` only; body at most 8 MiB |
| File | `path` is absolute, ends in `.html` / `.htm`, UTF-8, at most 8 MiB; edits of one file run one after another |
| Indexes | UTF-16 indexes into the decoded text without its byte order mark; every operation's `expected` must equal the current text of its span |
| New markup | The endpoint accepts no tags from the request: new text consists of the file's own text, a whitelisted attribute name and an escaped attribute value |

| `kind` | Fields | Result |
|---|---|---|
| `text` | `changes`: 1 – 64 of `{ start, end, expected, replacement }`, ascending without overlap | Replaces character data; neither `expected` nor `replacement` contains `<`, each at most 65,536 code units |
| `attribute` | `start`, `end`, `expected`, `name`, `value` | Sets or removes (`value: null`) one attribute; `name` is one of `style`, `src`, `alt`, `width`, `height`; `expected` is the attribute's source, or empty to insert at that position; `src` must be a relative path |
| `remove` | `start`, `end`, `expected` | Removes the span |
| `duplicate` | `start`, `end`, `expected`, `separator` | Repeats the span's source after it; `separator` is whitespace only |
| `swap` | `start`, `firstEnd`, `secondStart`, `end`, `expected` | Exchanges `[start, firstEnd)` and `[secondStart, end)`; the text between them stays |
| `undo` / `redo` | `id` | Reverts or reapplies that edit; a changed span returns `conflict` |

Spans of `remove`, `duplicate` and `swap` are at most 1,048,576 code units. For `asset`, `directory` is a relative path without `.` or `..` that must not leave the HTML file's directory once resolved; `name` must have an image suffix and has path characters replaced by `-`; `data` is base64 of at most 4 MiB decoded; no existing file is replaced.

## Development

```sh
pnpm install
pnpm --filter @onenightcarnival/dsh-html run build        # lib/index.js (host), lib/client.js (client)
pnpm --filter @onenightcarnival/dsh-html run typecheck
pnpm --filter @onenightcarnival/dsh-html run test         # source positions, text blocks, edit operations, CSS variables, ZIP, endpoints, undo journal, image storage, skill files
pnpm --filter @onenightcarnival/dsh-html pack
```

| File | Responsibility |
|---|---|
| `src/protocol.ts` | Endpoint paths, edit operation and response types, limits, editable attributes and image suffixes |
| `src/edit.ts` | Edit request validation, span comparison, composition of the new text, undo journal, atomic write |
| `src/asset.ts` | Image request validation, file name cleaning, non-replacing write |
| `src/index.ts` | Host plugin: both endpoints and skill registration |
| `src/skills.ts` / `src/skill-format.ts` / `src/skills/*.md` | Skill files, frontmatter parsing and the registered list |
| `src/client/index.tsx` | Client plugin: preview definition, document body and toolbar registration, better-sidebar viewer registration, quote insertion, endpoint requests |
| `src/client/HtmlEditorBody.tsx` | Preview core: document building, iframe messages, starting and landing edits, undo steps, viewport and zoom, export; kernel document body |
| `src/client/HtmlEditorAction.tsx` | Toolbar: modes, tweaks, undo and redo, and the menu; kernel toolbar slot |
| `src/client/HtmlPanel.tsx` | Panel: element style inspector and the tweak list |
| `src/client/SidebarViewer.tsx` / `viewer-path.ts` / `file-watch.ts` | better-sidebar file viewer, its path forms and change watching through the kernel's `file` resources |
| `src/client/bridge.ts` | Preview bridge inside the iframe: highlight, pick, selection, text editing, immediate display of style and variable values, key and scroll reports |
| `src/client/source-map.ts` | parse5 source positions, `data-dsh-node` annotation, text blocks, attribute positions and sibling links |
| `src/client/operations.ts` / `text-edit.ts` | Edit operations computed from the node table: text blocks, attributes, `style` declaration merging, removal, duplication and moves |
| `src/client/css-vars.ts` | Parsing of `:root` custom properties and classification of their values |
| `src/client/quote.ts` | Quote text and chat input summary |
| `src/client/document.ts` / `pack.ts` / `read-relative.ts` / `bytes.ts` | The two iframe documents, local dependency packing and reads, the standalone document, encoding |
| `src/client/export.ts` / `zip.ts` | Standalone HTML, ZIP archive, download and print |
| `src/client/state.ts` | Per-tab mode, panel, viewport, zoom, selected element, undo steps and scroll position |

Preview packing and the document bootstrap derive from `@deepseek-ai/dsh-client-ui-sidebar-documentpreview`; see [SOURCE_NOTICES.txt](SOURCE_NOTICES.txt).

## License

MIT
