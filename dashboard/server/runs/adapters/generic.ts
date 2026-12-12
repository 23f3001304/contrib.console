import path from "node:path"
import type { LiveRun, RunAdapter, RunDetail, RunEnv, RunStep, RunSummary } from "../model"
import { FileTally, clip, filesEdited, mentionedRepos, runRepos, tallySteps } from "../util"
import {
  agentLabel,
  observedEvents,
  readJson,
  taskContext,
  terminalEpisodes,
  terminalSignal,
  type ObservedEvent,
  type TaskContext,
  type TerminalEpisode,
} from "../observed"

// Works for any agent CLI, with no transcript: a run is a burst of activity the
// dashboard observed (terminal output episodes, questions, reviews, messages,
// local commits) with no gap longer than GAP_MS.
const GAP_MS = 30 * 60_000

interface Cluster {
  id: string
  start: number
  end: number
  events: ObservedEvent[]
  episodes: TerminalEpisode[]
  // The task whose terminal did this work, or "main".
  lane: string
  // Tasks that have a terminal of their own: never the main terminal's work.
  ownTerminal: Set<string>
}

async function clusters(env: RunEnv): Promise<Cluster[]> {
  const horizon = Date.now() + 5 * 60_000
  const items: { start: number; end: number; event?: ObservedEvent; episode?: TerminalEpisode }[] = []
  for (const e of await observedEvents(env)) {
    const start = Date.parse(e.step.at)
    if (!Number.isFinite(start) || start > horizon) continue
    // A question waiting for an answer is not agent work: its wait must not
    // join the runs before and after it into one.
    const end = e.step.endAt && e.step.kind !== "ask" ? Date.parse(e.step.endAt) : start
    items.push({ start, end: Number.isFinite(end) ? end : start, event: e })
  }
  for (const ep of await terminalEpisodes(env)) {
    items.push({ start: Date.parse(ep.start), end: Date.parse(ep.end), episode: ep })
  }
  items.sort((a, b) => a.start - b.start)
  // Agents run side by side, one terminal per task. Work for a task that has
  // its own terminal is its own run; everything else is the main terminal's.
  const sessions = await readJson<{ taskId?: string | null }[]>(path.join(env.pipelineRoot, "terminal-sessions.json"))
  const ownTerminal = new Set(
    (Array.isArray(sessions) ? sessions : []).map((s) => s.taskId).filter((id): id is string => Boolean(id)),
  )
  const laneOf = (e?: ObservedEvent) => {
    const id = e?.taskId?.replace(/^plan-/, "")
    return id && ownTerminal.has(id) ? id : "main"
  }
  const out: Cluster[] = []
  const lastIn = new Map<string, Cluster>()
  for (const it of items) {
    const lane = laneOf(it.event)
    const last = lastIn.get(lane)
    if (last && it.start - last.end <= GAP_MS) {
      last.end = Math.max(last.end, it.end)
      if (it.event) last.events.push(it.event)
      if (it.episode) last.episodes.push(it.episode)
      continue
    }
    const stamp = new Date(it.start).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")
    const cluster: Cluster = {
      id: lane === "main" ? `observed-${stamp}` : `observed-${stamp}-${lane}`,
      start: it.start,
      end: it.end,
      events: it.event ? [it.event] : [],
      episodes: it.episode ? [it.episode] : [],
      lane,
      ownTerminal,
    }
    out.push(cluster)
    lastIn.set(lane, cluster)
  }
  return out.sort((a, b) => a.end - b.end)
}

function episodeStep(ep: TerminalEpisode): RunStep {
  const durationMs = Math.max(0, Date.parse(ep.end) - Date.parse(ep.start))
  return {
    id: `term-${ep.id}`,
    kind: "note",
    source: "terminal",
    at: ep.start,
    endAt: ep.end,
    durationMs,
    label: ep.open ? "The agent is producing terminal output" : "The agent was active in the terminal",
    target: ep.agent || undefined,
  }
}

function build(env: RunEnv, c: Cluster, latest: boolean, tasks: TaskContext): RunDetail {
  const steps = [...c.events.map((e) => ({ ...e.step })), ...c.episodes.map(episodeStep)].sort((a, b) =>
    a.at < b.at ? -1 : a.at > b.at ? 1 : 0,
  )
  const tally = new FileTally()
  for (const e of c.events) for (const f of e.files ?? []) tally.edit(f.info, f.added, f.removed)
  const files = tally.list()
  const turns = [{ prompt: null, steps }]
  const commit = c.events.find((e) => e.step.kind === "commit")
  const titleFrom = commit ?? c.events.find((e) => e.step.kind === "ask") ?? c.events[0]
  const title = titleFrom
    ? titleFrom.step.label.replace(/^Commit [0-9a-f]{7} /, "")
    : "Terminal activity"
  const open = c.episodes.some((e) => e.open)
  const signal = terminalSignal()
  const agents = c.episodes.map((e) => e.agent).filter(Boolean)
  const agent = agents[agents.length - 1] || (open || latest ? agentLabel(env.agentCommand) : "agent")
  const taskIds: string[] = []
  const addTask = (id?: string | null) => {
    const own = id?.replace(/^plan-/, "")
    if (!id || !own || taskIds.includes(id)) return
    if (c.lane === "main" ? c.ownTerminal.has(own) : own !== c.lane) return
    taskIds.push(id)
  }
  for (const e of c.events) addTask(e.taskId)
  const startIso = new Date(c.start).toISOString()
  const endIso = new Date(c.end).toISOString()
  for (const sig of tasks.signals) if (sig.at >= startIso && sig.at <= endIso) addTask(sig.taskId)
  for (const f of files) if (f.repo && f.edits) addTask(tasks.onlyTaskFor(f.repo))
  const summary: RunSummary = {
    id: c.id,
    title: clip(title, 120),
    agent,
    adapter: "generic",
    dataSource: "observed",
    sourceLabel: c.episodes.length ? "terminal + git" : "git + pipeline",
    startedAt: new Date(c.start).toISOString(),
    endedAt: new Date(c.end).toISOString(),
    live: open && signal.lastOutputAt !== null && Date.now() - signal.lastOutputAt < 15_000,
    waiting: c.events.some((e) => e.step.kind === "ask" && e.step.source === "pipeline" && e.step.ok === undefined),
    isCurrent: open || latest,
    taskIds,
    repos: [
      ...new Set([
        ...runRepos(files),
        ...mentionedRepos(c.events.flatMap((e) => [e.step.label, e.step.preview]), tasks.knownRepos),
        ...tasks.repoSignals.filter((s) => s.at >= startIso && s.at <= endIso).map((s) => s.repo),
      ]),
    ],
    ...tallySteps(turns),
    filesEdited: filesEdited(files),
    tokens: null,
  }
  return { ...summary, turns, files }
}

export const genericAdapter: RunAdapter = {
  name: "generic",
  agent: null,

  async detect() {
    return true
  },

  async list(env) {
    const all = await clusters(env)
    const tasks = await taskContext(env)
    return all
      .map((c, i) => build(env, c, i === all.length - 1, tasks))
      .reverse()
      .slice(0, 50)
      .map(({ turns: _t, files: _f, ...rest }) => {
        void _t
        void _f
        return rest
      })
  },

  async load(env, id) {
    if (!id.startsWith("observed-")) return null
    const all = await clusters(env)
    const i = all.findIndex((c) => c.id === id)
    return i === -1 ? null : build(env, all[i], i === all.length - 1, await taskContext(env))
  },

  async live(env): Promise<Partial<LiveRun> | null> {
    const all = await clusters(env)
    const last = all[all.length - 1]
    if (!last) return null
    const step = [...last.events].reverse()[0]?.step
    return { id: last.id, lastStep: step?.label ?? null }
  },
}
