# contrib.console

Local-first control panel for steering an AI through real open source
contributions. It finds repos, makes one small commit at a time, and stops at
each for your review. Your token and the worker never leave your machine.

## What it does

You set target languages and contrib.console suggests repos with good first issues.
Approve the ones worth your time, queue an issue, and the worker makes one small
commit toward it. Every commit lands in a review inbox with its diff and a
per-file note. You approve or request changes, and the worker resumes on its
own. When the work is done you write the PR description and the dashboard opens
it as you.

## Why it runs locally

- Your GitHub token lives in `dashboard/.env.local`, read only by the dev
  server. It never reaches the browser or any third party.
- The worker is an agent CLI (chosen in Settings > Automation: Claude Code, Codex, Gemini, Aider or any
  other command) running in terminals on your machine. The dashboard
  talks to it through plain JSON files in `pipeline/`, not a remote queue.
- Commits stay local. The worker is blocked from any network git call, so
  nothing leaves until you approve a diff and open the PR yourself.

## The loop

1. **Discover** - pick languages, get repo suggestions, approve repos.
2. **Pick** - queue an issue, filtered by label, unassigned, and no linked PR.
3. **Map** - the worker clones the repo, maps it, and makes one small commit.
4. **Review** - approve the agent's plan, then read each commit's diff and
   per-file notes and approve or request changes. Questions the agent asks land
   in the Questions inbox with suggested answers.
5. **Ship** - write the PR description; the dashboard pushes and opens it as you.

## Constraints

| Rule | Value |
| --- | --- |
| Commit size | 50 changed lines and 2 files, at most |
| Review | every commit, before the next one |
| Push and PR | manual, opened by you, as you |
| Author | your git identity, no co-author |
| Worker | any agent CLI, one terminal per issue when parallel runs are on |
| Isolation | each parallel agent works in its own git worktree |

## Setup

```bash
git clone https://github.com/23f3001304/contrib.console.git
cd contrib.console/dashboard
npm install
echo "GITHUB_TOKEN=ghp_your_token" > .env.local
npm run dev
```

The dev server starts the worker (its supervisor and terminal host) in the
background if it is not already running; `npm run worker` starts it by hand.

Open `localhost:5173` and finish the setup checklist. The Terminals page shows
the agent; Settings > Automation sets the agent, a schedule, parallel runs and a
time limit per run.

## Fault tolerance

- `npm run worker` runs a supervisor that restarts the terminal host if it
  crashes, waiting longer after each crash.
- Terminals, their scrollback and each agent's conversation come back after a
  restart; an agent that exits mid-run is restarted and asked to continue.
- Usage limits are detected and not retried into; agents that keep crashing are
  stopped with a clear error.
- The bus files the worker and dashboard share are written atomically (temp file, then rename), so a crash never leaves half a file.

## Layout

- `dashboard/` - the Vite and React app, plus dev-server plugins for the file
  bus and the GitHub proxy.
- `dashboard/server/worker-*.mjs` - the supervisor, the terminal host and the
  scheduler that drive the agents.
- `pipeline/` - the JSON file bus between the app and the worker, created at
  runtime and not tracked.
- `repos/` - clones of the repos you contribute to, not tracked.
- `WORKER.md` - the runbook the worker follows.
- `docs/` - the landing page.

## License

MIT. See [LICENSE](LICENSE).
