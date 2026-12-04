---
name: html-report
description: Write or revise a data report, dashboard or illustrated document as a single HTML file with inline SVG charts and tables, reviewed in the sidebar preview.
---

# HTML report

Produce a report or dashboard as one self-contained `.html` file in the workspace. The user reviews it in the right sidebar preview, quotes sections, figures or numbers into the chat, and edits text, styles and adjustable values in place.

## Deliverable

- One file, `<name>.html`: `<!doctype html>`, `<meta charset="utf-8">`, viewport meta and `<title>`.
- CSS in one `<style>` element. Scripts only for interaction (sorting, filters, tooltips); the report reads completely with scripts stopped.
- Charts are inline `<svg>` written into the source with computed coordinates, not drawn by a script or a charting library. Tables are `<table>` with `<thead>`, `<tbody>` and numeric columns right-aligned.
- Data that drives the figures is computed before writing (a script in the workspace or the agent's own calculation); the HTML holds the results.

## Structure

- `<header>`: title, one-sentence summary, date and data source.
- Key figures first: a row of `<div class="metric">` cards, each with a label, value, unit and change.
- One `<section id="...">` per topic, each with an `<h2>` that states the finding, the figure or table, and a short paragraph of interpretation.
- `<footer>`: method, data sources, caveats.

## Charts

- One message per chart; the title states it.
- Bar charts for comparisons, line charts for time series, no pie charts with more than four parts, no 3D.
- Axes start at zero for bars; labeled axes with units; direct labels instead of legends where possible.
- Colors from CSS custom properties, readable in light and dark themes; at most one highlight color per chart. See [Adjustable values](#adjustable-values).
- `<title>` and `aria-label` on each `<svg>` describing the data.

## Writing

- Numbers with units, periods and sources; consistent precision.
- Text sits directly in its element, so it is editable in the preview and maps to exact source lines.
- Content in the user's language.

## Print

`@media print` hides controls that only work on screen, keeps each figure and table on one page with `break-inside: avoid`, and sets `@page { margin: 16mm }`. The preview's **Print / PDF** export and a browser's print both produce a PDF of the report.

## Adjustable values

The preview lists the custom properties of the top-level `:root` rule in the file's `<style>` element as controls: a color picker for a single color, a slider for a single length or number, a text field for anything else. Saving a control rewrites that declaration.

- Declare every value the user is likely to tune there: palette, highlight color, spacing unit, base font size.
- One value per property: `--brand: #2563eb`, `--radius: 8px`, `--gap: 1.5rem`, `--scale: 1.25`. Colors as hex.
- Rules read these properties with `var()` and repeat no literal copy of them, so one control changes every use.

## Revising from a quote

Quotes headed `## HTML Element <n>` give `File`, `Lines`, `Selector` and source. Change the quoted section, figure or number and anything that must stay consistent with it (totals, summary, metric cards); keep everything else byte for byte. Read the file again before editing: in the preview the user changes text, `:root` values, inline `style` attributes and images, and removes, repeats and reorders elements.

## Check

- Every number in text matches its table or chart.
- Layout holds from 360 px to wide screens; tables scroll horizontally inside their own container.
- Tell the user the file path and what changed.
