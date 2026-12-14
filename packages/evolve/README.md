# Self-extension and self-evolution

[中文](README.zh.md)

`@onenightcarnival/dsh-evolve` lets the Agent maintain its own skills and plugins: every change is recorded as a version, passes a gate before it takes effect, and can be rolled back.

## Managed objects

| Kind | Content | Taking effect |
|---|---|---|
| `skill` | `SKILL.md` and its resources | Written to the skill directory; effective at once |
| `plugin` | One npm package named `@dsh-evolve/<id>` | Installed over the effective version when the submitting turn ends; the host does not restart |

An `id` consists of lowercase letters, digits and hyphens; a skill's `id` equals the skill name.

## Agent tools

| Tool | Purpose |
|---|---|
| `evolve_list` | Lists managed objects, effective versions, pending change counts and the gate configuration |
| `evolve_checkout` | Writes the effective version into an empty directory inside the session working directory; an unknown `id` yields the template of a new object |
| `evolve_submit` | Records the directory as one change and runs the gate; the whole directory becomes the new content; the directory is deleted once the change is in effect or scheduled |
| `evolve_history` | Reads the change records of one object, newest first |
| `evolve_rollback` | Proposes making a historical version effective again; goes through the gate |

A working copy stays inside the session working directory, relative paths resolve against that directory, and it holds no symbolic links; limits are 1 MiB per file, 8 MiB and 400 files in total. `node_modules` and `.git` are not read.

## Gate

Checks run in order; a change takes effect after all of them pass.

| Check | Content | Skill default | Plugin default |
|---|---|---|---|
| `format` | Skill: the `name` of `SKILL.md` equals `id`, `description` is present and is not the template text. Plugin: package name, semantic version, version greater than the effective one, `engines.dsh`, the file named by `dsh.bundle.patch` exists | On, fixed | On, fixed |
| `packageCheck` | Runs `scripts.check` in a temporary copy of the content with a 60-second timeout; dependencies are not installed at that point. Skipped without that script | Not applicable | On |
| `cases` | Not implemented; recorded as skipped when on | Off | Off |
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

- When a plugin installation fails or its entry does not activate, the previous effective version is installed again; a failed first version is removed.
- After a process restart or a reload of this plugin, changes left in `scheduled` take effect once plugin management is available.
- When this plugin reloads, the new instance reads the data after the transitions in progress finish.

## Data

Located at `$DSH_HOME/evolve/`; the `home` option overrides it.

| Path | Content |
|---|---|
| `repo/` | Bare git repository holding the complete content of every change; readable with standard git |
| `ledger.jsonl` | Change records and object state, append-only; the last line per identifier wins |
| `config.json` | Configuration of the gate, the scheduled review and the usage record |
| `usage.jsonl` | Usage record: conversation id, turn and time of each load of a managed skill, and the turns the user stopped |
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
| Tools of the preset | `read`, `write`, `edit`, `evolve_list`, `evolve_checkout`, `evolve_submit`, `evolve_history`, `evolve_review_input`, `evolve_review_session` |
| Identity | Changes submitted from a conversation under that preset are recorded as the scheduled review and pass the gate according to `scheduledChanges` |
| Input | The usage record and the change records since the last review |
| Result | The Evolve page lists each review with the number of uses it read and the changes it submitted |

| Tool | Purpose |
|---|---|
| `evolve_review_input` | Starts a review: for every managed object, the turns that used it in the window, how many of them the user stopped, and its change records |
| `evolve_review_session` | Reads a turn from the usage record and up to 3 turns after it: user messages, answers, tool calls and results, clipped |

- Turning the review off deletes the task; deleting the task under Automation tasks turns the review off; a paused task stays paused.
- "Review now" runs once at once; it is refused within the kernel's minimum spacing after the previous run.
- The task does not run while the app is closed.
- The preset `evolve-review` appears in the kernel's preset list.

## Usage record

With `signals` on, each load of an effective managed skill by the Agent adds one entry: skill id, conversation id, turn and time; a turn the user stopped adds another. The record stays on this device in `usage.jsonl` and holds no conversation content. Use of plugins is not recorded.

## Interface

| Place | Content |
|---|---|
| "Evolve" button in the conversation input | Opens the Evolve page in the session's right sidebar; shows the number of pending changes |
| Evolve page in the right sidebar | Pending changes (gate results, differences, approve and apply / return for changes / reject), managed objects, an object's history with "Roll back to this version", pause, review runs and "Review now" |
| Change notice below an answer | Changes the turn submitted and their status; "View change" opens the record, "Undo" rolls back to the version before the change |
| Proposal card below an answer | The object to create or improve, the description and the basis; "Create" or "Improve", "Not now" |
| Evolve section in Settings | Gate switches for skills and plugins, the scheduled review with its weekday and time, handling of changes from scheduled reviews, the usage record switch |

- "Return for changes" writes the note into the record; the Agent reads it with `evolve_history`.
- "Undo" is offered only while the change is the effective version and an earlier version exists.
- The interface reads the state every 3 seconds and pauses while the page is hidden.

## API

`/api/dsh-evolve`, authenticated local requests only.

| Request | Result |
|---|---|
| `GET` | Managed objects, pending changes, configuration, the state of the scheduled review and its latest 10 runs |
| `GET ?object=<kind>/<id>` | Change records of that object |
| `GET ?session=<session>` | Change records submitted from that session, with their turn |
| `GET ?diff=<record>` | File differences between the record and its base version |
| `POST {action: "approve", record}` | Approves and applies |
| `POST {action: "reject", record, note?}` | Declines |
| `POST {action: "rollback", kind, id, version}` | User rollback, effective at once |
| `POST {action: "pause", kind, id, paused}` | Pauses or resumes changes to the object |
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
| `gate.skill.approval` | `false` | Skill changes need approval |
| `gate.plugin.packageCheck` | `true` | Run the plugin's own check |
| `gate.plugin.approval` | `true` | Plugin changes need approval |
| `scheduledChanges` | `gate` | Changes from the scheduled review: `gate` follows the gate, `approval` always needs approval |
| `review.enabled` | `true` | Scheduled review |
| `review.weekday` | `1` | Weekday, 1 for Monday to 7 for Sunday |
| `review.time` | `09:00` | Local time |
| `signals` | `true` | Usage record |
| `language` | `en` | Language of the names written into the kernel, `zh` or `en`; reported by the interface |

## Scope

- Provides the version store, gate, taking effect and rollback, Agent tools, proposal cards, scheduled review, usage record, local API and interface.
- The cases check, the "needs improvement" mark, adopting existing plugins and deleting objects are not implemented.
- Ships in the `@onenightcarnival/dsh-toolkit` bundle under the module key `evolve`; also installable as a standalone plugin.

## Development

```sh
pnpm --filter @onenightcarnival/dsh-evolve run typecheck
pnpm --filter @onenightcarnival/dsh-evolve run test
pnpm --filter @onenightcarnival/dsh-evolve run build
```

The git implementation of the version store is inlined into the package; no system git is required.
