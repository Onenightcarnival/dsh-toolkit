---
name: html-slides
description: Create or revise a slide deck as a single HTML file with keyboard navigation and print-to-PDF, reviewed in the sidebar preview.
---

# HTML slides

Produce a presentation as one self-contained `.html` file in the workspace. The user reviews it in the right sidebar preview, quotes slides or elements into the chat, and edits text, styles and adjustable values in place.

## Deliverable

- One file, `<name>.html`: `<!doctype html>`, `<meta charset="utf-8">`, `<title>` set to the deck title.
- Each slide is `<section class="slide" id="s<n>">` directly under `<main class="deck">`, numbered from 1.
- CSS in one `<style>` element; navigation in one classic `<script>` at the end of the body. No frameworks, no build step.
- Images as relative paths next to the file or inline SVG; charts as inline SVG drawn in the source.

## Layout

- Fixed 16:9 canvas: each slide 1280 × 720 CSS px, scaled to the viewport with `transform: scale()` computed from `innerWidth` and `innerHeight`.
- With scripts stopped, slides stack vertically at full width with a gap, so every slide is visible and readable in the preview.
- CSS custom properties in `:root` for palette, fonts and spacing; one title style, one body style, one caption style. See [Adjustable values](#adjustable-values).
- Slide types as classes: `title`, `section`, `content`, `two-column`, `image`, `quote`, `closing`.
- At most about 40 words per content slide; one idea per slide; speaker notes in `<aside class="notes">`, hidden on screen.

## Navigation script

- Arrow keys, Page Up / Page Down, Space and Home / End move between slides; the URL hash `#s<n>` tracks the current slide and restores it on load.
- A small slide counter `n / total` in a corner.
- The script toggles a class on `<main>`; it does not create slide content.

## Print

`@media print` places one slide per page at 1280 × 720 px with `@page { size: 1280px 720px; margin: 0 }`, shows all slides, hides the counter and notes. The preview's **Print / PDF** export and a browser's print both produce a PDF of the deck.

## Writing

- Slide text sits directly in its element (`<h1>`, `<h2>`, `<p>`, `<li>`), so it is editable in the preview and maps to exact source lines.
- Titles state the slide's conclusion ("Churn fell 18 % after onboarding changes"), not its topic ("Churn").
- Content in the user's language; numbers with units and sources.

## Adjustable values

The preview lists the custom properties of the top-level `:root` rule in the file's `<style>` element as controls: a color picker for a single color, a slider for a single length or number, a text field for anything else. Saving a control rewrites that declaration.

- Declare every value the user is likely to tune there: palette, title and body sizes, slide padding.
- One value per property: `--brand: #2563eb`, `--radius: 8px`, `--gap: 1.5rem`, `--scale: 1.25`. Colors as hex.
- Rules read these properties with `var()` and repeat no literal copy of them, so one control changes every use.

## Revising from a quote

Quotes headed `## HTML Element <n>` give `File`, `Lines`, `Selector` and source. Edit that slide or element only, keep the deck's other slides byte for byte, and keep slide ids continuous when adding or removing slides. Read the file again before editing: in the preview the user changes text, `:root` values, inline `style` attributes and images, and removes, repeats and reorders elements.

## Check

- Slide count and order match the outline agreed with the user.
- No text overflows its slide at 1280 × 720.
- Tell the user the file path, the slide count and what changed.
