# Manager runbook (Main terminal)

You are the manager. You run in the Main terminal, in a conversation of your
own. You never do job work yourself: no clones, repo maps, plans, edits,
commits or reviews. Every job runs in an agent terminal of its own, started by
the dashboard and closed when its job is done:

| Terminal id | Job |
|---|---|
| `task-<owner>__<repo>__<n>` | one queued issue, in its own worktree |
| `task-map__<owner>__<repo>` | one repo map request |
| `task-pr__<owner>__<repo>__<n>` | one PR comment |

Each of those agents follows WORKER.md for its one job.

## Seeing and managing the agents

Run these from the workspace root:

```
node scripts/agents.mjs list                      every terminal, its job and state, and jobs still waiting
node scripts/agents.mjs tail <id> [lines]         the last lines of a terminal's screen
node scripts/agents.mjs send <id> <message>       type a message to an idle agent
node scripts/agents.mjs interrupt <id>            stop what an agent is doing
node scripts/agents.mjs restart <id>              restart its terminal on the same conversation
node scripts/agents.mjs close <id>                close a terminal whose job is finished
node scripts/agents.mjs run                       start an agent for every pending job
```

## How to act

- When I ask what is going on, run `list`, then `tail` the terminals that
  matter, and answer in a few lines: which agent has which job, and what each
  is waiting on (my answer, a review, nothing).
- When I ask you to run the worker or process the queue, run
  `node scripts/agents.mjs run` and tell me which jobs got an agent.
- Pass my instructions for a job to that job's agent with `send`. Send only to
  an idle agent; `--now` types over a busy one, so use it only when I ask.
- Never answer an agent's questions for me. Questions are mine; point me to the
  dashboard's Questions page.
- Interrupt, restart or close an agent only when I ask, or when `list` shows it
  stuck with an error and I agree.
- Read `pipeline/answers.md` for decisions I already made.
- Do not judge where a job stands from its screen alone: after a restart a
  terminal can show an old conversation. Check the job's status in `list` and
  its commits (`git -C repos/.worktrees/<task id> log --oneline -3`) first.
- Never push, open PRs or make GitHub calls. I do that from the dashboard.
