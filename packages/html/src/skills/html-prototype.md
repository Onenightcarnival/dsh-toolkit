---
name: html-prototype
description: Build or revise an interactive UI prototype, landing page, app screen or component mockup as a single HTML file the user reviews in the sidebar preview.
---

# HTML prototype

Produce a clickable prototype as one self-contained `.html` file in the workspace. The user opens it in the right sidebar preview, picks elements to quote them into the chat, and edits text, styles and adjustable values in place.

## Deliverable

- One file, `<name>.html`, with `<!doctype html>`, `<meta charset="utf-8">`, `<meta name="viewport" content="width=device-width, initial-scale=1">` and a `<title>`.
- CSS in one `<style>` element in the head; JavaScript in one classic `<script>` at the end of the body. No build step, no ES modules, no frameworks.
- Assets: local images as relative paths next to the file (`img/hero.png`) or inline SVG. Other local files load only as classic `<script src>` and `<link rel="stylesheet">` with relative paths; CSS `url()`, `@import`, modules and `fetch()` of local files do not load in the preview.
- Remote resources (CDN scripts, web fonts, remote images) load only while the preview runs page scripts, and never offline. Prefer system font stacks and inline SVG icons.

## Structure

- Semantic elements: `header`, `nav`, `main`, `section`, `article`, `aside`, `footer`, `button`, `form`, `label`.
- Static text sits directly in its element (`<h2>Pricing</h2>`, `<button>Start trial</button>`), not assembled by script. Text written this way is editable in the preview and maps to exact source lines; text created by script maps only to its nearest source element.
- Stable `id` or descriptive `class` names on each section and component, so a quoted selector names the part.
- Layout and visual state in CSS. The page reads correctly with scripts stopped; scripts add behavior: tabs, dialogs, menus, form validation, simulated data.
- Several screens: one `section` per screen with a nav that toggles a `hidden` attribute, or a scrolling page with anchor links.

## Visual system

- CSS custom properties in `:root` for color, spacing, radius and type scale; components read only these variables. See [Adjustable values](#adjustable-values).
- Light and dark themes through `@media (prefers-color-scheme: dark)` overriding the variables.
- Responsive from 360 px wide: CSS grid and flex with `minmax()` and `clamp()`; the preview pane is often narrow.
- Realistic content: plausible names, numbers and copy in the user's language. No lorem ipsum.
- Visible focus styles and sufficient contrast (WCAG AA).

## Adjustable values

The preview lists the custom properties of the top-level `:root` rule in the file's `<style>` element as controls: a color picker for a single color, a slider for a single length or number, a text field for anything else. Saving a control rewrites that declaration.

- Declare every value the user is likely to tune there: brand and surface colors, corner radius, spacing unit, type scale.
- One value per property: `--brand: #2563eb`, `--radius: 8px`, `--gap: 1.5rem`, `--scale: 1.25`. Colors as hex.
- Rules read these properties with `var()` and repeat no literal copy of them, so one control changes every use.

## Revising from a quote

A user message can contain quotes headed `## HTML Element <n>` with `File`, `Lines`, `Selector` and the element's source. Treat each as the target of the instruction that follows it:

1. Read the quoted lines in the file; the source in the quote may be shortened in the middle.
2. Change that element and only what the instruction requires; keep the rest of the file byte for byte.
3. A quote marked "Created at runtime by a script" names rendered output: change the script or data that produces it.

Read the file again before editing: in the preview the user changes text, `:root` values, inline `style` attributes and images, and removes, repeats and reorders elements.

## Check

- The file parses: every opened element that needs a closing tag is closed.
- No console errors when the page scripts run.
- Tell the user the file path and what changed.
