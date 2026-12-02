# SETUP

Instructions for an agent that sets up dsh-superagent with its operator. If you are a person, ask your coding agent to read this file and follow it.

## How to run the setup

The setup follows [docs/000-philosophy.md](docs/000-philosophy.md): it takes as little of the operator's attention as possible.

- **Before asking anything,** read this file and `docs/000-philosophy.md`, and run the probe below once.
- **Keep each message under 300 words,** unless the operator asks for more.
- **Do not execute while asking.** Confirm the target profile and port once, then install and start.
- **Never ask for a secret in the chat.** If DeepSeek Harness has no model provider configured yet, tell the operator the exact command or environment variable to set in their own terminal.

## 1. Probe

Run from this checkout, once, and keep the result to yourself:

```sh
node -v; npm -v; git --version; dsh --version
grep -l -E 'id: dsh-superagent\b' "${DSH_HOME:-$HOME/.dsh}"/profiles/*/cordis.patch.yml 2>/dev/null
```

- **Prerequisites:** Node.js 24+, git 2.32+, and DSH within the `engines.dsh` range of `package.json`. DSH also needs a model provider (for example `deepseek-official` with `DEEPSEEK_API_KEY`).
- **Existing profile:** a profile with a `dsh-superagent` entry is an earlier setup: ask whether to upgrade it in place, following Upgrade in `docs/006-deployment.md`.

## 2. Defaults

Settings and prompts are built-in and non-configurable by end users; no interactive settings wizard is needed:

- profile `superagent`, copied from DSH's Web profile template and kept separate from the operator's personal profile;
- port `3082`, bound to `127.0.0.1`, with state directory `<home>/.dsh/state/superagent`;
- built-in DSH Router intake (`dsh`), which seeds `local` automatically so any conversation using the **Superagent Router** preset can start and follow up on Tickets immediately.

## 3. Plan and Execute

1. Send one short message naming the profile (`superagent`), port (`3082`), and state directory, and ask for one confirmation.
2. Follow the Install, Machine configuration, and Start and stop sections of `docs/006-deployment.md` to build the bundle, install it into `--profile superagent`, and start `dsh superagent --no-open`.

## 4. Verify and hand over

Verify `GET /orchestrator/api/state` reports `setup.problem: null`. Then send one message, under 300 words:

- The Web URL, how to select **Superagent Router** in the chat preset selector to start a task, and that **Superagent** in the left sidebar opens the single-layer 3-Tab panel (5-column Task Board, Project Memory, Personal Profile).
- Three rules for the operator, from the Responsibility section of `docs/000-philosophy.md`: keep requests clear, let Router delegate instead of micromanaging, and review deliverables honestly.
- Where to read more: the numbered documents in `docs/`, in order.
