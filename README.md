# dsh-toolkit

**English** | [中文](README.zh.md)

Plugins for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`): databases, object storage, HTTP APIs, observability, browser control, AI subscriptions, a configuration center, HTML design, voice mode and a voice assistant. All packages share a version and release workflow.

| Package | What it adds | Where it appears |
|---|---|---|
| [`@onenightcarnival/dsh-rdb`](packages/rdb/README.md) | Relational database workbench: SQLite / PostgreSQL / MySQL / GaussDB, data grid, structure, SQL editor, `db_*` tools | Sidebar "Database" |
| [`@onenightcarnival/dsh-s3`](packages/s3/README.md) | S3-compatible object storage browser: MinIO / OSS / COS / R2, `s3_*` tools | Sidebar "S3" |
| [`@onenightcarnival/dsh-http`](packages/http/README.md) | HTTP API client: targets with host-side credentials, request builder, response viewer, shared history, `http_*` tools | Sidebar "HTTP" |
| [`@onenightcarnival/dsh-otel`](packages/otel/README.md) | OpenTelemetry GenAI export to Langfuse and other OTLP backends | Settings → Observability |
| [`@onenightcarnival/dsh-bridge-browser`](packages/browser-bridge/README.md) | Browser bridge: `browser_*` tools driving the user's tabs through the Chrome / Firefox extension | Settings → General → Browser bridge address |
| [`@onenightcarnival/dsh-browser-workspace`](packages/browser-workspace/README.md) | Browser workspace with isolated Chromium contexts, annotations and agent tools | Right sidebar → Browser workspace |
| [`@onenightcarnival/dsh-subscriptions`](packages/subscriptions/README.md) | ChatGPT subscription models through Sign in with ChatGPT | Sidebar "AI subscriptions" |
| [`@onenightcarnival/dsh-config-center`](packages/config-center/README.md) | MCP and skill management, dedicated uv / Python environment, common settings of built-in plugins | Sidebar → MCP / Skills; Settings → Common settings / Environment dependencies / Local logs |
| [`@onenightcarnival/dsh-memory`](packages/memory/README.md) | Layered career records, lessons, human corrections, version history and `memory_*` tools | Sidebar "Memory" |
| [`@onenightcarnival/dsh-gateway`](packages/gateway/README.md) | Local API gateway: OpenAI Chat Completions / Responses and Anthropic Messages endpoints over the configured models, API keys, usage accounting | Sidebar "API gateway" |
| [`@onenightcarnival/dsh-html`](packages/html/README.md) | HTML preview that quotes a picked element into the chat input, edits text, styles and `:root` variables in place with undo, and exports standalone HTML, ZIP and PDF; `html-*` skills for prototypes, slides and reports | Right sidebar, `.html` files |
| [`@onenightcarnival/dsh-voice`](packages/voice/README.md) | Voice mode: speech becomes the next message of the session, the reply is spoken sentence by sentence, and speaking interrupts it; speech recognition and synthesis on OpenRouter | Voice button in the conversation input |
| [`@onenightcarnival/dsh-livechat`](packages/livechat/README.md) | Voice assistant: a full-duplex voice call with Doubao SeedRealtime, Gemini Live, Gemini Live Duplex, Qwen-Omni-Realtime, Qwen-Audio-Live, OpenAI GPT Realtime or OpenAI GPT-Live in the right sidebar of any session. Doubao, GPT-Live and Gemini Live Duplex support screen sharing. Speak to interrupt a reply; tasks said in the call go to the session's agent | "Voice assistant" button of the session input |
| [`@onenightcarnival/dsh-evolve`](packages/evolve/README.md) | Evolve: the agent creates and changes its own skills and plugins. Every change enters a version store and takes effect after the gate, with differences, approval, rejection and rollback | "Evolve" button in the conversation input |
| [`@onenightcarnival/dsh-toolkit`](packages/toolkit/README.md) | Integrated package with all fourteen plugins | Each module's entry point |
| [`dsh-browser-extension`](extensions/dsh-browser/README.md) | Chrome / Firefox MV3 extension paired with the bridge | Browser side panel |

## Runtime compatibility

| Toolkit version | dsh runtime |
|---|---|
| 0.11.0+ | `>=0.4.0-rc.1 <0.5.0-0` (built and tested with `0.4.0-rc.1`) |
| 0.10.2 – 0.10.4 | `>=0.3.0-rc.1 <0.4.0-0` (built and tested with `0.3.0-rc.3`) |
| 0.10.1 | `0.3.0-rc.2` |
| 0.10.0 | `0.3.0-rc.1` |
| 0.9.8 – 0.9.15 | `0.2.2-rc.5` |
| 0.9.7 | `0.2.2-rc.4` |
| 0.9.6 | `0.2.2-rc.3` |
| 0.9.2 – 0.9.5 | `0.2.2-rc.2` |
| 0.9.0 – 0.9.1 | `0.2.2-rc.1` |
| 0.8.2 | `0.2.1-rc.5` |
| 0.8.1 | `0.2.1-rc.3` |
| 0.8.0 | `0.2.1-rc.2` |
| 0.7.x | `0.2.0-rc.2` |
| 0.6.x | `0.1.7-rc.2` |
| 0.5.x | `0.1.5-rc.2` |

The bundle and all standalone plugins share one `engines.dsh` range. It includes 0.4.x from rc.1 onward, including prereleases of later patches, and excludes the 0.4.0 alphas, the 0.3.x line and all 0.5.0 prereleases.

## Installation

Every [release](https://github.com/Onenightcarnival/dsh-toolkit/releases) carries:

| File | Purpose |
|---|---|
| `onenightcarnival-dsh-toolkit-<version>.tgz` | All fourteen plugins in one install |
| `onenightcarnival-dsh-rdb-<version>.tgz` and the other thirteen | One plugin on its own |
| `dsh-browser-extension-chrome-<version>.zip` | Chrome extension, loaded unpacked |
| `SHA256SUMS.txt` | Checksums |

Installation modes: the integrated toolkit or standalone plugins. The two modes are mutually exclusive.

The integrated toolkit is also published on npm as [`@onenightcarnival/dsh-toolkit`](https://www.npmjs.com/package/@onenightcarnival/dsh-toolkit), with the same versions as the releases; standalone plugins are distributed as release files only. Install the version that matches the dsh runtime: [runtime compatibility](#runtime-compatibility).

**Desktop app**: Plugins → Config center… → Plugins, install the npm package `@onenightcarnival/dsh-toolkit@<version>`, or Install from .tgz and pick the file; restart when prompted.

**dsh CLI**:

```sh
# npm
dsh plugin --profile web add @onenightcarnival/dsh-toolkit@<version>
# or the release file
dsh plugin --profile web add file:./onenightcarnival-dsh-toolkit-<version>.tgz
dsh web
```

**Chrome extension**: extract to a permanent directory → `chrome://extensions` → Developer mode → Load unpacked. Local Chrome connections discover the bridge automatically and require no token entry. Firefox requires a source build and token configuration; see [browser control](docs/browser.md).

### Module configuration

Module keys, defaults and override examples: [integrated package configuration](packages/toolkit/README.md#module-configuration).

### Migrating from the standalone packages

Packages use the `@onenightcarnival/` scope from 0.5.0. Migration order: remove the old `dsh-rdb`, `dsh-s3` and `dsh-otel` packages → install their replacements. Connections, credentials and settings remain under `~/.dsh`.

## Layout

| Path | Responsibility |
|---|---|
| `packages/{rdb,s3,http,otel,browser-bridge,browser-workspace,subscriptions,config-center,memory,gateway,html,voice,livechat,evolve}` | Fourteen standalone plugins |
| `packages/toolkit` | Module configuration, host and UI mounting, typert registration |
| `extensions/dsh-browser` | Chrome / Firefox MV3 extension |
| `benchmark` | Playwright comparison benchmark |
| `featured.json` | Catalog of the DeepSeek Harness desktop featured page: package name, release file stem, Chinese and English title and description per package; read from the release tag |
| `docs/browser.md` | Browser installation, capabilities, troubleshooting and security boundaries |
| `scripts/build-plugin.mjs` | Shared esbuild configuration for host and client bundles |
| `scripts/version.mjs` | Package, extension manifest and OTel version synchronization |
| `scripts/package.mjs` | Release artifacts and checksums; fails when `featured.json` does not list exactly the packed plugins and the extension zip |
| `scripts/check-runtime.mjs` | Runtime version validation |
| `scripts/smoke-runtime.mjs` | Real host validation in an isolated data directory |

## Development

Node.js `^24.22.3 || >=26.13.1`, pnpm 11. Every command runs at the repository root.

```sh
pnpm install
pnpm run build        # all packages, in dependency order
pnpm run typecheck
pnpm run test
pnpm run lint         # rule check, format rules included
pnpm run format       # rewrite to the format rules
pnpm run format:check # format check without rewriting
pnpm run build:native # compile the screen capture helper of this platform and run its self-test
pnpm run package      # dist/: every tarball, the extension zip, SHA256SUMS.txt
pnpm run package:local # dist/local/: the integrated package for a test on this machine

pnpm --filter @onenightcarnival/dsh-rdb run build      # one package
pnpm --filter dsh-browser-extension run build:firefox
```

### Lint and format

The tool is oxlint; the rule set comes from [`.oxlintrc.json` of deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness/blob/master/.oxlintrc.json).

| Item | Contract |
|---|---|
| `.oxlintrc.format.json` | Format rules with an automatic fix: 2-space indent, no semicolons, single quotes, multiline trailing commas, arrow parameter parentheses, type member delimiters |
| `.oxlintrc.json` | Extends the format rules; TypeScript uses type-aware rules, JavaScript uses syntax rules; the rule groups whose comment starts with `Official … not enforced` list the official rules this repository leaves off |
| Scope | `.ts`, `.tsx`, `.js`, `.mjs`, `.cjs` under `packages`, `extensions`, `benchmark`, `scripts` |
| Ignored | `lib/`, `dist/`, `dist-firefox/`, `coverage/`, `node_modules/`, `*.config.ts` |
| Runtime | Type-aware rules in `lint` read each package's `tsconfig.json` and the installed dependencies; `format` and `format:check` run without type analysis |
| `lint:fix` | Applies the safe automatic fixes of every rule |
| `.git-blame-ignore-revs` | Format-only commits; `git blame --ignore-revs-file .git-blame-ignore-revs` skips them |

### Build contract

| Item | Contract |
|---|---|
| Host dependencies | dsh provides `@deepseek-ai/*`; package build configurations select other dependencies for inlining |
| Inlined client libraries | `@deepseek-ai/dsh-util-crypto` and `@deepseek-ai/dsh-util-workspace-path` compile into client bundles; each importing package lists them in devDependencies |
| Bundled skill files | `markdownText` in `scripts/build-plugin.mjs` loads `.md` imports of a host build as text |
| Integrated package | Bundles the fourteen packages' sources directly; typechecking covers the same sources |
| Typecheck scope | Each package's `typecheck` covers its TypeScript sources and TypeScript tests; browser-bridge tests use `tests/tsconfig.json` |
| Indexed access | Each package's `tsconfig.json` enables `noUncheckedIndexedAccess`; index and index-signature reads include `undefined` |
| Runtime versions | Pinned through `pnpm-workspace.yaml` overrides |

### Test packages

| | Local test package | Preview |
|---|---|---|
| Purpose | Check a change on this device | Install the same file on Windows and macOS for the validation before a release |
| Command | `pnpm run package:local` | GitHub → Actions → Preview → Run workflow, with a branch |
| Content | The integrated package with the screen capture helper of this platform | Every file of a release, each a download of its own, kept for 14 days |
| Version | `<next patch>-local.<time>` | `<next patch>-dev.<run number>` |

Neither creates a tag, a Release or an npm version. Downloading a preview requires a GitHub login.

Each screen capture helper compiles on its own platform only. `pnpm run package` requires both and stops when one is missing; `--partial` skips the check. Sources, requirements and locations are in the [voice assistant's development notes](packages/livechat/README.md#development).

### Installation validation

1. Set `DSH_HOME` to a temporary directory and run `dsh plugin --profile web add file:<tgz>`.
2. Start `dsh web --no-open --port 0` and exchange the ready log's token URL for a cookie. Each token permits one exchange.
3. Use the cookie to check `/api/dsh-toolkit/modules`, `/api/dsh-rdb/profiles`, `/api/dsh-s3/profiles`, `/api/dsh-http/targets`, `/api/dsh-config-center/mcp` and `/ext/bridge-config`.

Same-version `file:` packages install from the pnpm store cache; repeat validation requires `plugin remove` before reinstallation.

## Release

The release version comes from the `v<version>` tag:

```sh
git tag v<version>
git push origin v<version>
```

| Stage | Result |
|---|---|
| Screen capture helpers | Compiled and self-tested on Windows and macOS |
| Version synchronization | `scripts/version.mjs set` writes the tag version into packages, extension manifests and OTel `PLUGIN_VERSION` |
| Validation and build | Typecheck → build → test → package, then a check of the artifact list |
| Release | All files attached to the matching GitHub Release |
| npm | The integrated package of the Release; versions with a prerelease suffix take the dist-tag `next` |

Workflows: [build.yml](.github/workflows/build.yml), shared by [release.yml](.github/workflows/release.yml) and [preview.yml](.github/workflows/preview.yml). Artifact versions follow the tag; `pnpm version:set <version>` synchronizes repository versions. Tags with prerelease suffixes create prereleases; browser manifests retain only the numeric version.

Publishing to npm is off by default. To enable it:

1. On npm, open `@onenightcarnival/dsh-toolkit` → Settings → Trusted publishing and add GitHub Actions with the repository `Onenightcarnival/dsh-toolkit`, the workflow filename `release.yml` and `npm publish` allowed. npm requires the first publish within 2 days of adding it.
2. In the GitHub repository, open Settings → Secrets and variables → Actions → Variables and add `NPM_PUBLISH` with the value `true`.

## License

MIT. `THIRD_PARTY_LICENSES.txt` in each artifact is generated by the build from the bundled modules and lists the licenses of the third-party packages it contains. Notices for source derived from other projects: [subscription backend](packages/subscriptions/SOURCE_NOTICES.txt), [browser bridge](packages/browser-bridge/SOURCE_NOTICES.txt), [browser extension](extensions/dsh-browser/SOURCE_NOTICES.txt), [HTML preview](packages/html/SOURCE_NOTICES.txt); they are also written into `THIRD_PARTY_LICENSES.txt` of the matching artifacts.
