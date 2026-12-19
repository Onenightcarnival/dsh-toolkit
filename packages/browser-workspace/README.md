# DSH browser workspace

Right-sidebar plugin for DSH Web and the official desktop client. The host launches headless Chromium on demand with a separate temporary browser context per session. CDP captures the viewport. The DSH connection service selects the host and streams frames over an authenticated WebSocket. The package includes Playwright Core and client assets.

## Installation

Supports DSH 0.3.x from 0.3.0-rc.1. The official desktop client uses the `desktop` profile. The launcher accepts local plugin archives. For Web, run the following commands in the package directory. Select **Browser workspace** in the session’s right sidebar. The Toolkit bundle already includes this feature.

```sh
dsh plugin --profile web add file:./onenightcarnival-dsh-browser-workspace-0.10.4.tgz
dsh web
```

The configured executable takes priority, followed by local Chrome, Edge or Chromium and the Playwright cache. On first use a missing browser is downloaded to the Playwright cache. For offline installations, preinstall the browser and set `DSH_BROWSER_EXECUTABLE`. Linux hosts need Chromium system libraries, fonts, a non-root account and operating system support for the Chromium sandbox.

## Usage

- The address bar supports HTTP(S) addresses and search terms. Ctrl+L focuses it. Localhost refers to the DSH host.
- **Annotate page** supports clicking an element and dragging a rectangle. The cropped PNG, URL, coordinates and comment are added to the active chat draft. Escape exits annotation.
- **More** includes Find, Print to PDF, Zoom, device sizes, PNG capture, downloads, session history, workspace settings, tabs and clipboard actions. Save downloaded files to the local computer from Downloads. Device dimensions use CSS pixels.
- Grant agent control per session. Tools use the prefix `workspace_browser_` with `read`, `navigate`, `activate`, `fill` and `screenshot`. Image delivery requires a model that supports image input.
- Collapsing the sidebar retains the page. Closing the workspace, idle expiration, plugin disposal or host shutdown releases temporary data. Context isolation covers cookies, site data and session permissions. Browser connections use the host network.

## Configuration

The top-level array in the Web profile's `cordis.patch.yml` accepts the following entry. Idle timeout is in seconds.

```yaml
- id: browser-workspace
  config:
    autoInstall: true
    maxSessions: 4
    idleTimeout: 3600
    # executablePath: /usr/bin/chromium
```

## Build

Install workspace dependencies at the repository root, then run `pnpm pack --pack-destination dist` in this directory. The prepack step builds the plugin and collects licenses and notices for bundled dependencies and the copied Playwright Core package in `THIRD_PARTY_LICENSES.txt`. The original Playwright license and third-party notices ship in `lib/driver/`.
