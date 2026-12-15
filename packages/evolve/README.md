# Self-extension and self-evolution

[中文](README.zh.md)

`@onenightcarnival/dsh-evolve` lets the Agent maintain its own skills and plugins: every change is recorded as a version, passes a gate before it takes effect, and can be rolled back.

## Managed objects

| Kind | Content | Taking effect |
|---|---|---|
| `skill` | `SKILL.md` and its resources | Written to the skill directory; effective at once |
| `plugin` | One npm package. A package created through this plugin is named `@dsh-evolve/<id>`; a page created by the kernel's personalized page card keeps its name `@dsh-local/view-<uuid>`, with `view-<uuid>` as its `id` | Installed in place of the effective version when the submitting turn ends; the host does not restart |

An `id` consists of lowercase letters, digits and hyphens; a skill's `id` equals the skill name.

## Agent tools

| Tool | Purpose |
|---|---|
| `evolve_list` | Lists managed objects, effective versions, pending changes, the gate configuration, signal summaries and whether an object needs improvement; a plugin the kernel does not load carries the reason |
| `evolve_checkout` | Writes the effective version into an empty directory inside the session working directory; an unknown `id` yields the template of a new object |
| `evolve_submit` | Records the directory as one change and runs the gate; the whole directory becomes the new content; the directory is deleted once the change is in effect or scheduled |
| `evolve_history` | Reads the change records of one object, newest first |
| `evolve_signals` | Reads the signals of one object under its effective version: uses, turns the user stopped, and the latest strong signals with their details |
| `evolve_rollback` | Proposes making a historical version effective again; goes through the gate |

A working copy stays inside the session working directory, relative paths resolve against that directory, and it holds no symbolic links; limits are 1 MiB per file, 8 MiB and 400 files in total. `node_modules` and `.git` are not read.

## Gate

Checks run in order; a change takes effect after all of them pass.

| Check | Content | Skill default | Plugin default |
|---|---|---|---|
| `format` | Skill: the `name` of `SKILL.md` equals `id`, `description` is present and is not the template text. Plugin: package name, semantic version, version greater than the effective one, `engines.dsh`, the file named by `dsh.bundle.patch` exists | On, fixed | On, fixed |
| `packageCheck` | Runs `scripts.check` in a temporary copy of the content with a 60-second timeout; dependencies are not installed at that point. Skipped without that script | Not applicable | On |
| `cases` | Skills only. The `cases.json` of the effective version is the yardstick (the submitted one when there is none); the new version and the effective one each answer every case, graded by the default model; fewer passes than the effective version fails the check. Skipped for a skill without `cases.json` | Off | Not applicable |
| `approval` | The change becomes pending and takes effect after approval | Off | On |

- A plugin declaring a `preinstall`, `install` or `postinstall` script always requires approval.
- With `scheduledChanges` set to `approval`, changes submitted by a scheduled review always require approval.
- Changes and rollbacks made by the user skip approval.

## Record status

| Status | Meaning |
|---|---|
| `pending` | Waiting for approval |
| `scheduled` | Passed the gate; waits for the submitting turn to end |
| `effective` | In effect; keeps this status after a later version replaces it, shown as "Earlier version" in the interface |
| `rejected` | A check failed, or the user declined it |
| `failed` | Taking effect failed; the previous effective version is unchanged |
| `rolled-back` | Was effective until the user rolled back |

- Upgrades and rollbacks build the tarball and staged files from the same version. Removal of the installed package is tried up to three times at 400 ms intervals. A failed removal stops the change.
- Kernel-created pages keep their original `created-plugins/<uuid>/` directory in the active profile. The directory and package name are checked before removal. The staged directory takes its place before installation. The host manages the install location of ordinary plugins.
- After installation, HMR reconciles the entries. Evolve checks the installed version, activation, client bytes and published revision. Entries switched off in the profile are excluded from the activation check. A failure restores the original directory and reinstalls the previous version. A failed first installation removes the new package.
- “After restart” indicates a kernel restart request, pending modules or an unavailable HMR service. A restart or a successful live update clears the flag.
- For a plugin with a client half, the page compares the revision of the client half it runs with the one the kernel publishes; a difference that lasts more than 5 seconds shows "Page not updated" and "Reload the page".
- After a process restart or a reload of this plugin, changes left in `scheduled` take effect once plugin management is available.
- When this plugin reloads, the new instance reads the data after the transitions in progress finish.

## Data

Located at `$DSH_HOME/evolve/`; the `home` option overrides it.

| Path | Content |
|---|---|
| `repo/` | Bare git repository holding the complete content of every change; readable with standard git |
| `ledger.jsonl` | Change records and object state, append-only; the last line per identifier wins |
| `config.json` | Configuration of the gate, the scheduled review and the usage record |
| `signals.jsonl` | Signal record: uses, turns the user stopped and strong signals |
| `tools.json` | Tool names each managed plugin registered |
| `reviews.jsonl` | Each review: conversation id, time, the window it read and the number of uses |
| `review.json` | Id of the automation task this plugin created |
| `review/` | Working directory of review conversations |
| `live/skills/<id>/` | Effective skills |
| `artifacts/<id>/<version>-<commit>.tgz` | Plugin versions that were installed |

Refs: `refs/heads/<kind>/<id>` points at the effective version, `refs/evolve/<kind>/<id>/v<n>` at version n, `refs/evolve/<kind>/<id>/c/<record>` at the content of each record.

## Proposal cards

Where the kernel offers action cards, this plugin registers two card kinds and the skill `evolve-proposals`, which says when and how to offer a card. The kernel's recommendation setting controls that skill; when it is off the skill is not listed.

| Kind | Purpose | `details` |
|---|---|---|
| `evolve_create` | A new managed object | `kind`, `id` (not yet existing), `evidence` (optional basis) |
| `evolve_improve` | A larger change to an existing managed object | `kind`, `id` (existing), `evidence` (optional) |

- Actions on a card: "Create" or "Improve", and "Not now".
- "Create" or "Improve" records the card as started and sends a request into the conversation, and the Agent starts the work; a read-only conversation cannot start.
- When the request is not delivered the card is recorded as failed and can be started again.
- An existing object (create), a missing object (improve) or a paused object refuses the action, and the card shows the reason.

## Scheduled review

Available where the kernel offers automation tasks and Agent presets.

| Item | Content |
|---|---|
| Task | This plugin keeps one weekly task under Automation tasks, in the host's time zone; its title follows the interface language |
| Conversation | A new conversation each time, with `review/` as its working directory and the preset `evolve-review` |
| Tools of the preset | `read`, `write`, `edit`, `evolve_list`, `evolve_checkout`, `evolve_submit`, `evolve_history`, `evolve_signals`, `evolve_review_input`, `evolve_review_session` |
| Identity | Changes submitted from a conversation under that preset are recorded as the scheduled review and pass the gate according to `scheduledChanges` |
| Input | Uses, strong signals and change records since the last review |
| Result | The Evolve page lists each review with the number of uses it read and the changes it submitted |

| Tool | Purpose |
|---|---|
| `evolve_review_input` | Starts a review: for every managed object, the turns that used it in the window, how many of them the user stopped, and its change records |
| `evolve_review_session` | Reads a turn from the usage record and up to 3 turns after it: user messages, answers, tool calls and results, clipped |

- Turning the review off deletes the task; deleting the task under Automation tasks turns the review off; a paused task stays paused.
- "Review now" runs once at once; it is refused within the kernel's minimum spacing after the previous run.
- The task does not run while the app is closed.
- The preset `evolve-review` appears in the kernel's preset list.

## Adopting, releasing and deleting

Only the user can do these; the Agent has no tool for them.

| Action | Skill | Plugin |
|---|---|---|
| Manage | A skill of the user skill directory `$DSH_HOME/skills` whose name matches its place: its content becomes version 1 and the original is removed | Pages created by the kernel's personalized page card are taken automatically; see the next section |
| Stop managing | The effective content is written back to `$DSH_HOME/skills/<id>` and changes are no longer recorded; refused when that directory exists | Stays installed; changes are no longer recorded |
| Delete | Removed from the skill directory and no longer available | Uninstalled |

- Releasing or deleting rejects the object's pending changes; earlier versions stay in the version store.
- A later change submitted under the same `id` takes the object back under management and continues its version numbers.

## Kernel installations and personalized pages

The kernel's plugin manager offers no extension point. On mounting, this plugin wraps its installation and removal methods, and puts the originals back when it unmounts.

| Item | Behaviour |
|---|---|
| Effect on calls | Every call goes to the kernel unchanged, with the same arguments and result; nothing is refused, delayed or altered |
| Observed installations | With `pages` on, after a successful installation a page named `@dsh-local/view-<uuid>` becomes a managed plugin under that name: the installed content is recorded as a version in effect without being installed again; other packages are left alone |
| Observed removals | A managed plugin removed by another path is recorded as deleted |
| At start | Installed pages that are not managed yet are taken under management; a page the user released or deleted on the Evolve page is not taken again until it is reinstalled |
| Self-check | Without those two methods nothing is wrapped, the Evolve page shows a notice, and personalized pages are not taken automatically |
| Later changes | The Agent changes the page like any managed plugin: it keeps the package name, raises the version and submits through the gate; the user can roll back |

- Creating a page stays with the kernel's card and needs the user's click on "Create"; this plugin's gate applies to the changes that follow.
- "Undo" and "Restore" on the kernel's card keep working; their results are recorded as a removal or as a new version.

## Manual edits

When the user edits files under `live/skills/<id>/` directly, the edit is recorded as a version in effect, attributed to the user and without the gate, before the state is read or that skill is checked out or submitted. An edit that fails the format check is not recorded until it passes. Installed plugins are not checked.

## Plugin load state

| State | Meaning |
|---|---|
| Needs adapting | The running kernel is outside the range the plugin declares in `engines.dsh`, so the kernel refuses to load it |
| Not loaded | An entry of the plugin failed to start |

The state comes from the kernel's plugin management, read at most every 20 seconds; `evolve_list` hands the reason to the Agent.

## Signals

With `signals` on, signals are recorded on this device in `signals.jsonl`; each entry names the object and the version in effect.

| Signal | Source | Strength |
|---|---|---|
| One use | The Agent loads a managed skill, or calls a tool a managed plugin registered | Counted only |
| The user stopped the turn | The turn used the object | Weak |
| Failed tool call | A managed plugin's tool returned an error; the error code and message are recorded | Strong |
| Noted problem | One sentence the user writes on the object's page | Strong |
| Answer marked bad | The user rated an answer negatively and its turn used the object; the category and the user's note are recorded, once per answer | Strong |

- "Needs improvement": 3 strong signals since the tenth latest use of the effective version. A new version starts counting anew.
- "Worse than before": once a new version has 5 uses, the strong signals and stopped turns during those uses are compared with those of the last 5 uses of the version before it; more of them sets the mark and adds one to the entry button's count. It only informs; nothing is rolled back.
- Tool ownership is inferred: tool names that appear while a managed plugin is being installed count as that plugin's tools.
- Signals do not trigger changes or rollbacks. When the Agent or the scheduled review reads signals, their text goes to the current model service with the conversation.

## Interface

| Place | Content |
|---|---|
| "Evolve" button in the conversation input | Opens the Evolve page in the session's right sidebar; shows the number of pending changes plus objects that do worse than before |
| Evolve page in the right sidebar · overview | Three figures (managed, pending, needs attention), pending changes (gate results, approve and apply / return for changes / reject, differences), the managed objects (filtered by skill / plugin) with their "Awaiting approval", "After restart", "Page not updated", "Needs adapting", "Not loaded", "Worse than before", "Needs improvement" and "Paused" marks, the scheduled review with its time and runs, "Review now", skills that can be brought in |
| Evolve page in the right sidebar · object | The version in effect and its state, three figures (uses, stopped by user, strong signals), notes that need action, the "Versions" tab (records in order of time, with gate results, differences and "Roll back to this version"), the "Signals" tab (noting a problem, strong signals), "More actions" (pause, stop managing, delete) |
| Change notice below an answer | Changes the turn submitted and their status; "View change" opens the record, "Undo" rolls back to the version before the change |
| Proposal card below an answer | The object to create or improve, the description and the basis; "Create" or "Improve", "Not now" |
| Evolve section in Settings | Four groups: the gate for skills, the gate for plugins, the scheduled review (switch, time, handling of changes from scheduled reviews), scope and records (personalized pages, usage record) |

- "Return for changes" writes the note into the record; the Agent reads it with `evolve_history`.
- "Undo" is offered only while the change is the effective version and an earlier version exists.
- The interface reads the state every 3 seconds and pauses while the page is hidden.

## API

`/api/dsh-evolve`, authenticated local requests only.

| Request | Result |
|---|---|
| `GET` | Managed objects (with signal summaries and plugin load states), pending changes, configuration, the state of the scheduled review and its latest 10 runs, skills that can be managed |
| `GET ?object=<kind>/<id>` | Change records of that object |
| `GET ?session=<session>` | Change records submitted from that session, with their turn |
| `GET ?diff=<record>` | File differences between the record and its base version |
| `GET ?signals=<kind>/<id>` | The latest 20 strong signals of that object |
| `POST {action: "approve", record}` | Approves and applies |
| `POST {action: "reject", record, note?}` | Declines |
| `POST {action: "rollback", kind, id, version}` | User rollback, effective at once |
| `POST {action: "pause", kind, id, paused}` | Pauses or resumes changes to the object |
| `POST {action: "problem", kind, id, text}` | Notes a problem for the object; counts as a strong signal |
| `POST {action: "adopt", id, reason}` | Takes a skill of the user skill directory under management |
| `POST {action: "remove", kind, id, mode}` | `mode` is `release` (stop managing) or `delete` |
| `POST {action: "config", config}` | Merges the configuration and brings the automation task in line with it |
| `POST {action: "review"}` | Runs the review now; 409 with `pending` or `unavailable` when it cannot run |

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | `false` leaves the plugin unmounted |
| `home` | `$DSH_HOME/evolve` | Data directory |

Configuration changed through the interface and the API is kept in `config.json`:

| Key | Default | Meaning |
|---|---|---|
| `gate.skill.cases` | `false` | Skill changes run the cases check |
| `gate.skill.approval` | `false` | Skill changes need approval |
| `gate.plugin.packageCheck` | `true` | Run the plugin's own check |
| `gate.plugin.approval` | `true` | Plugin changes need approval |
| `scheduledChanges` | `gate` | Changes from the scheduled review: `gate` follows the gate, `approval` always needs approval |
| `review.enabled` | `true` | Scheduled review |
| `review.weekday` | `1` | Weekday, 1 for Monday to 7 for Sunday |
| `review.time` | `09:00` | Local time |
| `signals` | `true` | Record signals |
| `pages` | `true` | Manage pages the kernel creates once they are installed; when off no more pages are taken, managed pages stay, and turning it on again takes the installed ones |
| `language` | `en` | Language of the names written into the kernel, `zh` or `en`; reported by the interface |

## Scope

- Provides the version store, the gate (including the cases check for skills), taking effect and rollback, Agent tools, proposal cards, scheduled review, signals and the improvement mark, adopting, releasing and deleting, the observation of the kernel's installations with the management of personalized pages, the local API and the interface.
- The command line `dsh plugin add` runs in another process; a page it installs is taken under management at the next start.
- The "answer marked bad" signal depends on the kernel's message feedback event.
- Ships in the `@onenightcarnival/dsh-toolkit` bundle under the module key `evolve`; also installable as a standalone plugin.

## Development

```sh
pnpm --filter @onenightcarnival/dsh-evolve run typecheck
pnpm --filter @onenightcarnival/dsh-evolve run test
pnpm --filter @onenightcarnival/dsh-evolve run build
```

The git implementation of the version store is inlined into the package; no system git is required.
