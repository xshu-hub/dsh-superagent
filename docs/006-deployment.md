# 006 Deployment

Use this guide to install, run, upgrade and troubleshoot dsh-superagent. It builds on [001 Domain model](001-domain.md) through [005 Panel](005-panel.md).

## What runs

- **A dedicated DeepSeek Harness profile**, called `superagent` in this guide, created from the Web profile template and served on `127.0.0.1` (for example port `3082`). Keep it separate from your personal profile so restarts and worker git environment shims stay isolated.

### Agent presets and permissions

The bundle defines two presets in `cordis.patch.yml`:

- **`Superagent Router` (`dsh-superagent-router`):** visible in the DeepSeek Harness chat preset selector (`order: 20`). Select this preset in any new or existing chat conversation whenever you want Superagent to route tasks, dispatch background Executor Sessions, and relay results back to you.
- **`Superagent Executor` (`dsh-superagent-worker`):** internal preset used automatically for `worker-<ticketId>` Sessions (`order: 999`). Do not select it manually for personal chat Sessions or disable either preset entry in `cordis.patch.yml`.

Router conversations use the permissions selected in DSH. Workers run with `danger-full-access` as the operator's OS user. For stronger isolation, run the `superagent` profile under a dedicated OS user account.

### User profile and project memory

For a private, single-user web profile, set the plugin's `localMemoryOwner` to a stable, non-secret name to share collaboration preferences across its local web RPC chats.
Leave it unset on shared profiles. Messages with a trusted principal use that identity. Other unidentified messages use only their own session.

For example, add the following override to the single-user profile's `cordis.patch.yml` and restart the profile.

```yaml
- id: dsh-superagent
  config:
    localMemoryOwner: my-private-profile
```

In a Router chat or the Worker of an open ticket you can ask “记住我在架构讨论时优先用 agy”, “查看这个项目的回执约定和依据”, “更正这个项目的回执约定”, or “暂停学习这个项目的回执风格”. Name the project directory when managing a different workspace from a Router chat. Project defaults follow the same Git repository across its worktrees. A model request includes at most 12 effective preferences, prioritizing conditions that match the current task. Asking to list them also shows candidates and source references.

From the Superagent board, open **Profile & memory** (画像与记忆) to inspect personal and project entries. The workspace picker follows the current chat and also lets you inspect another registered project. Expand an entry's evidence to see its source, correct its value or confirm forgetting it. Changes go directly to the same memory store used by Router and Worker.

## Prerequisites

- Node.js 22.19+ or 24+, npm, git 2.32+
- A model provider configured in DeepSeek Harness (`~/.dsh/.credentials.yaml` or environment variables).

## Install

Run once on a machine that has no `superagent` profile yet:

```sh
git clone <this repository> dsh-superagent && cd dsh-superagent
npm install && npm run build
dsh superagent --from-default-profile web --dump-config > /dev/null
npm pack
dsh plugin --profile superagent add ./local-dsh-superagent-0.7.0.tgz --ignore-scripts
```

Set `DSH_HOME` if you relocate `~/.dsh`. Do not re-run `--from-default-profile web` on upgrades, as it resets the profile's `cordis.patch.yml`.

## Machine configuration

Configure the port and optional `stateDir` in `~/.dsh/profiles/superagent/cordis.patch.yml` (see [examples/profile.cordis.patch.yml](../examples/profile.cordis.patch.yml)):

| Key | Required | Meaning |
| --- | --- | --- |
| `stateDir` | no | Absolute path holding `orchestrator.sqlite`, the directory lock, `worker-bin`, `worker-gitconfig`, and `work/<ticket>` directories. Defaults to `<profileDir>/dsh-superagent-state` |
| `promptMaxChars`, `admissionContextMaxPages`, `admissionContextTimeoutMs` | no | Optional internal bounds on prompt size and assessment context |

Note: the plugin registers no user-editable configuration form in the Plugin Manager or Web UI.

## Start and stop

Start the `superagent` profile with DeepSeek Harness:

```sh
dsh superagent --no-open
```

Open the URL printed in the terminal:

1. In Chat, choose **Superagent Router** from the preset dropdown and send a task request.
2. In the left sidebar, click **Superagent** to view the read-only 4-column Ticket Kanban board and jump into Router or Executor Sessions.

Stop the process cleanly (`Ctrl+C` or `SIGTERM`) so running Executors cancel gracefully and release the state directory lock.

## Read-only HTTP API

Memory management uses a separate `/orchestrator/api/memory` route within the same prefix. It requires an authenticated local browser and a configured single-user profile. A same-origin JSON POST edits or forgets one existing entry at its displayed version. A concurrent change returns HTTP 409.

The Kanban board polls four local read-only endpoints under `http://127.0.0.1:<port>/orchestrator/api/` with header `x-orchestrator-request: 1` (requests without that header or from a non-loopback `Origin` receive `403`, and non-`GET` methods receive `404`):

| Endpoint | Response |
| --- | --- |
| `GET state` | `setup` (`{ problem }`), `counts` (`{ needsYou, working, review, archive, activeAgents, backgroundTasks }`), and `health` entries |
| `GET search?q=<query>` | `{ tickets }` matching `SA-#`, Ticket id, title, worktree name, origin prompt, or summary |
| `GET tickets?state=<all\|open\|needs_you\|working\|review\|archive\|person\|idle\|ended>&offset=<n>&limit=<n>` | Paginated `TicketRow` items (`{ items, total, next_offset }`) |
| `GET tickets/:id` | Full `TicketPageView` including `workspace.git`, `backgroundTasks`, `telemetry`, and `timeline` |

## Setup checks

At startup, Setup verifies using the DeepSeek Harness subprocess service (stripping environment variables containing `KEY`, `PASSWORD`, `SECRET`, or `TOKEN`):

- **`<stateDir>/worker-bin`:** directory reserved for command shims blocking disallowed commands.
- **`<stateDir>/worker-gitconfig`:** isolated global git configuration (`user.useConfigOnly = true`, credential helpers disabled, interactive prompts disabled, Git LFS filters configured) verified with git 2.32+.

## Upgrade

Pending reports and notices from single-Router installations resume in the previous main session recorded in SQLite. Delivery keeps the original message IDs for deduplication. If that session is missing or archived, the rows retain their errors and retry. A missing `master-id` can be recovered from the previous database backup.

1. Wait until no Executor is mid-turn and stop `dsh superagent`.
2. Back up `<stateDir>/orchestrator.sqlite`.
3. Rebuild (`npm run build && npm pack`), reinstall the tarball into `--profile superagent`, and start `dsh superagent --no-open`.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `git does not read the git configuration dsh-superagent writes` | Install git 2.32 or later |
| A Ticket fails with `The git configuration of the repository in … sets …` | Remove credential or `http.*.extraheader` entries from that repository's `.git/config` |
| `… was not written by dsh-superagent` | Remove foreign files from `<stateDir>/worker-bin` or `<stateDir>/worker-gitconfig`, or use a clean `stateDir` |
| The Kanban board says dsh-superagent is not answering | The server is restarting or failed startup validation; inspect the DeepSeek Harness terminal log |
| Sending a chat message does not create a Ticket | Make sure the chat conversation has the **Superagent Router** preset selected |
