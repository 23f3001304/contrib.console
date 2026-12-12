import path from "node:path"
import { execFile } from "node:child_process"
import { promises as fs } from "node:fs"
import { promisify } from "node:util"
import WebSocket from "ws"
import type { RunEnv, RunStep } from "./model"
import { clip, firstLines, oneLine, type PathInfo } from "./util"

const run = promisify(execFile)

// What the dashboard itself can see, whatever agent CLI runs in the terminal:
// pipeline files (questions, reviews, messages), local commits in the clones,
// and terminal output activity.
export interface ObservedEvent {
  step: RunStep
  taskId?: string | null
  files?: { info: PathInfo; added: number; removed: number }[]
}

export interface TerminalEpisode {
  id: string
  start: string
  end: string
  agent: string
  open: boolean
}

let cache: { at: number; key: string; events: ObservedEvent[] } | null = null

export async function observedEvents(env: RunEnv): Promise<ObservedEvent[]> {
  const key = env.workspaceRoot
  if (cache && cache.key === key && Date.now() - cache.at < 4000) return cache.events
  const [questions, reviews, messages, commits] = await Promise.all([
    questionEvents(env),
    reviewEvents(env),
    messageEvents(env),
    commitEvents(env),
  ])
  const events = [...questions, ...reviews, ...messages, ...commits].sort((a, b) =>
    a.step.at < b.step.at ? -1 : 1,
  )
  cache = { at: Date.now(), key, events }
  return events
}

export async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T
  } catch {
    return null
  }
}

async function listDir(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir)
  } catch {
    return []
  }
}

interface QuestionFile {
  id?: string
  taskId?: string | null
  question?: string
  options?: string[]
  askedAt?: string
  status?: string
  answer?: string
  answeredAt?: string
}

async function questionEvents(env: RunEnv): Promise<ObservedEvent[]> {
  const dir = path.join(env.pipelineRoot, "questions")
  const out: ObservedEvent[] = []
  for (const name of await listDir(dir)) {
    if (!name.endsWith(".json")) continue
    const q = await readJson<QuestionFile>(path.join(dir, name))
    if (!q?.askedAt || !q.question) continue
    const text = q.question.replace(/^\[[ x]\][^\n]*\n+/, "")
    const lines: string[] = []
    if (q.options?.length) lines.push(...q.options.map((o) => `· ${o}`))
    if (q.answer) lines.push(`Answer: ${q.answer}`)
    else if (q.status === "closed") lines.push("Dismissed")
    else lines.push("Waiting for your answer")
    out.push({
      taskId: q.taskId ?? findTaskIds(q.id ?? name)[0] ?? null,
      step: {
        id: `q-${q.id ?? name}`,
        kind: "ask",
        source: "pipeline",
        at: q.askedAt,
        endAt: q.answeredAt,
        durationMs: q.answeredAt ? Date.parse(q.answeredAt) - Date.parse(q.askedAt) : undefined,
        label: `Asked: ${oneLine(text, 200)}`,
        ok: q.status === "open" ? undefined : q.status !== "closed",
        preview: firstLines(lines.join("\n"), 10),
      },
    })
  }
  return out
}

interface ReviewFile {
  taskId?: string
  index?: number
  branch?: string
  explanation?: string
  createdAt?: string
  linesChanged?: number
}

async function reviewEvents(env: RunEnv): Promise<ObservedEvent[]> {
  const root = path.join(env.pipelineRoot, "reviews")
  const out: ObservedEvent[] = []
  for (const task of await listDir(root)) {
    for (const name of await listDir(path.join(root, task))) {
      if (!name.endsWith(".json")) continue
      const r = await readJson<ReviewFile>(path.join(root, task, name))
      if (!r?.createdAt) continue
      out.push({
        taskId: r.taskId ?? task,
        step: {
          id: `review-${task}-${name}`,
          kind: "note",
          source: "pipeline",
          at: r.createdAt,
          label: `Review written for ${r.taskId ?? task}, commit ${r.index ?? name.replace(".json", "")}`,
          target: r.branch,
          preview: r.explanation ? firstLines(r.explanation, 6, 600) : undefined,
        },
      })
    }
  }
  return out
}

async function messageEvents(env: RunEnv): Promise<ObservedEvent[]> {
  const list = await readJson<{ taskId?: string; at?: string; text?: string }[]>(
    path.join(env.pipelineRoot, "messages.json"),
  )
  if (!Array.isArray(list)) return []
  return list
    .filter((m) => m.at && m.text)
    .map((m, i) => ({
      taskId: m.taskId ?? null,
      step: {
        id: `msg-${i}-${m.at}`,
        kind: "note" as const,
        source: "pipeline" as const,
        at: m.at as string,
        label: `Message: ${oneLine(m.text as string, 200)}`,
        target: m.taskId,
        preview: firstLines(m.text as string, 8, 800),
      },
    }))
}

let gitCache: { at: number; events: ObservedEvent[] } | null = null

// Commits that exist only locally in the clones: what the agent made.
async function commitEvents(env: RunEnv): Promise<ObservedEvent[]> {
  if (gitCache && Date.now() - gitCache.at < 15_000) return gitCache.events
  const out: ObservedEvent[] = []
  const tasks = await taskContext(env)
  for (const clone of await listDir(env.reposRoot)) {
    const dir = path.join(env.reposRoot, clone)
    const sep = clone.indexOf("__")
    if (sep <= 0) continue
    const repo = `${clone.slice(0, sep)}/${clone.slice(sep + 2)}`
    let stdout: string
    try {
      const res = await run(
        "git",
        ["-C", dir, "log", "--branches", "--not", "--remotes", "--numstat", "--source", "--format=%x1e%H%x09%cI%x09%S%x09%s", "-n", "200"],
        { windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 },
      )
      stdout = res.stdout
    } catch {
      continue
    }
    for (const block of stdout.split("\x1e")) {
      const lines = block.split("\n").filter((l) => l.trim())
      if (!lines.length) continue
      const [sha, at, source = "", ...subject] = lines[0].split("\t")
      const branch = source.replace(/^refs\/heads\//, "")
      if (!sha || !at) continue
      const files: { info: PathInfo; added: number; removed: number }[] = []
      for (const l of lines.slice(1)) {
        const [a, r, p] = l.split("\t")
        if (!p) continue
        files.push({ info: { path: p, repo }, added: Number(a) || 0, removed: Number(r) || 0 })
      }
      const added = files.reduce((n, f) => n + f.added, 0)
      const removed = files.reduce((n, f) => n + f.removed, 0)
      out.push({
        taskId: tasks.forBranch(repo, branch),
        step: {
          id: `commit-${sha}`,
          kind: "commit",
          source: "git",
          at: new Date(at).toISOString(),
          label: `Commit ${sha.slice(0, 7)} ${clip(subject.join("\t"), 160)}`,
          target: repo,
          ok: true,
          added,
          removed,
          preview: firstLines(files.map((f) => `+${f.added} −${f.removed}  ${f.info.path}`).join("\n"), 12),
        },
        files,
      })
    }
  }
  gitCache = { at: Date.now(), events: out }
  return out
}

export async function openQuestions(env: RunEnv): Promise<{ count: number; since: string | null; text: string | null }> {
  const dir = path.join(env.pipelineRoot, "questions")
  let count = 0
  let since: string | null = null
  let text: string | null = null
  for (const name of await listDir(dir)) {
    if (!name.endsWith(".json")) continue
    const q = await readJson<QuestionFile>(path.join(dir, name))
    if (!q || (q.status ?? "open") !== "open") continue
    count++
    if (q.askedAt && (!since || q.askedAt > since)) {
      since = q.askedAt
      text = q.question ?? null
    }
  }
  return { count, since, text }
}

// Terminal observer. The worker host replays its buffer to every client that
// connects and then streams output; the dashboard listens as a silent client
// (never sends anything) to learn when the terminal last produced output, and
// records activity episodes to pipeline/runs/<id>.events.jsonl.
const EPISODE_GAP_MS = 120_000
const TICK_MS = 15_000

interface Observer {
  ws: WebSocket | null
  openedAt: number
  lastOutputAt: number
  lastTickAt: number
  episode: string | null
  episodeAgent: string
  pipelineRoot: string
  retryMs: number
  timer: ReturnType<typeof setInterval> | null
}

const KEY = "__contribRunsTerminalObserver"
type G = typeof globalThis & { [KEY]?: Observer }

export function startTerminalObserver(env: RunEnv): Observer {
  const g = globalThis as G
  const existing = g[KEY]
  if (existing) return existing
  const obs: Observer = {
    ws: null,
    openedAt: 0,
    lastOutputAt: 0,
    lastTickAt: 0,
    episode: null,
    episodeAgent: env.agentCommand,
    pipelineRoot: env.pipelineRoot,
    retryMs: 5000,
    timer: null,
  }
  g[KEY] = obs
  const port = Number(process.env.WORKER_HOST_PORT) || 7757
  const append = (id: string, event: Record<string, unknown>) => {
    const dir = path.join(obs.pipelineRoot, "runs")
    void fs
      .mkdir(dir, { recursive: true })
      .then(() => fs.appendFile(path.join(dir, `${id}.events.jsonl`), JSON.stringify(event) + "\n", "utf8"))
      .catch(() => undefined)
  }
  const agentName = async () => {
    const cfg = await readJson<{ agentCommand?: string }>(path.join(obs.pipelineRoot, "schedule.json"))
    return agentLabel(cfg?.agentCommand ?? "")
  }
  const onOutput = () => {
    const now = Date.now()
    const quiet = now - obs.lastOutputAt
    obs.lastOutputAt = now
    if (!obs.episode || quiet > EPISODE_GAP_MS) {
      const at = new Date(now)
      const id = `obs-${at.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}`
      obs.episode = id
      obs.lastTickAt = now
      void agentName().then((agent) => {
        obs.episodeAgent = agent
        append(id, { at: at.toISOString(), type: "start", agent })
      })
      return
    }
    if (now - obs.lastTickAt >= TICK_MS) {
      obs.lastTickAt = now
      append(obs.episode, { at: new Date(now).toISOString(), type: "active" })
    }
  }
  const connect = async () => {
    const status = await readJson<{ lastBeat?: string }>(path.join(obs.pipelineRoot, "worker-status.json"))
    const hostUp = status?.lastBeat ? Date.now() - Date.parse(status.lastBeat) < 15_000 : false
    if (!hostUp) {
      setTimeout(connect, obs.retryMs)
      return
    }
    const ws = new WebSocket(`ws://127.0.0.1:${port}`)
    obs.ws = ws
    ws.on("open", () => {
      obs.openedAt = Date.now()
      obs.retryMs = 5000
    })
    ws.on("message", () => {
      // The first frame right after connecting is the replayed buffer.
      if (Date.now() - obs.openedAt < 400) return
      onOutput()
    })
    const retry = () => {
      if (obs.ws !== ws) return
      obs.ws = null
      obs.retryMs = Math.min(obs.retryMs * 2, 60_000)
      setTimeout(connect, obs.retryMs)
    }
    ws.on("close", retry)
    ws.on("error", () => ws.close())
  }
  obs.timer = setInterval(() => {
    if (obs.episode && Date.now() - obs.lastOutputAt > EPISODE_GAP_MS) {
      append(obs.episode, { at: new Date(obs.lastOutputAt).toISOString(), type: "end" })
      obs.episode = null
    }
  }, 5000)
  void connect()
  return obs
}

export function terminalSignal(): { connected: boolean; lastOutputAt: number | null; episode: string | null } {
  const obs = (globalThis as G)[KEY]
  if (!obs) return { connected: false, lastOutputAt: null, episode: null }
  return {
    connected: Boolean(obs.ws && obs.ws.readyState === WebSocket.OPEN),
    lastOutputAt: obs.lastOutputAt || null,
    episode: obs.episode,
  }
}

export async function terminalEpisodes(env: RunEnv): Promise<TerminalEpisode[]> {
  const dir = path.join(env.pipelineRoot, "runs")
  const out: TerminalEpisode[] = []
  const live = terminalSignal().episode
  for (const name of await listDir(dir)) {
    if (!name.endsWith(".events.jsonl")) continue
    let raw: string
    try {
      raw = await fs.readFile(path.join(dir, name), "utf8")
    } catch {
      continue
    }
    const id = name.replace(".events.jsonl", "")
    let start = ""
    let end = ""
    let agent = ""
    let closed = false
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue
      try {
        const e = JSON.parse(line) as { at: string; type: string; agent?: string }
        if (!start || e.at < start) start = e.at
        if (!end || e.at > end) end = e.at
        if (e.agent) agent = e.agent
        if (e.type === "end") closed = true
      } catch {
        continue
      }
    }
    if (!start) continue
    out.push({ id, start, end, agent, open: !closed && id === live })
  }
  return out.sort((a, b) => (a.start < b.start ? -1 : 1))
}

export function agentLabel(command: string): string {
  const first = command.trim().split(/\s+/)[0] ?? ""
  const base = first.split(/[\\/]/).pop()?.replace(/\.(exe|cmd|bat|ps1)$/i, "") ?? ""
  return base || "agent"
}

const TASK_RE = /\b([A-Za-z0-9][\w.-]*?__[\w.-]+?__\d+)\b/g
const REF_RE = /\b([A-Za-z0-9][\w.-]*)\/([\w.-]+)#(\d+)\b/g

// Task ids (owner__repo__N) named in free text, in order of first mention.
export function findTaskIds(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(TASK_RE)) if (!out.includes(m[1])) out.push(m[1])
  for (const m of text.matchAll(REF_RE)) {
    const id = `${m[1]}__${m[2]}__${m[3]}`
    if (!out.includes(id)) out.push(id)
  }
  return out
}

export interface TaskContext {
  // Tasks whose queue or state entry changed at this time.
  signals: { taskId: string; at: string }[]
  // The task a commit on this branch of this repo belongs to, if any.
  forBranch(repo: string, branch: string): string | null
  // The only queued task for this repo, if there is exactly one.
  onlyTaskFor(repo: string): string | null
  // Repos added in the dashboard (owner/name).
  knownRepos: string[]
  // Repo-level work with no issue (map requests), by request time.
  repoSignals: { repo: string; at: string }[]
}

let taskCache: { at: number; ctx: TaskContext } | null = null

export async function taskContext(env: RunEnv): Promise<TaskContext> {
  if (taskCache && Date.now() - taskCache.at < 4000) return taskCache.ctx
  const signals: { taskId: string; at: string }[] = []
  const repoOf = new Map<string, string>()
  const branchOf = new Map<string, string>()
  for (const name of await listDir(path.join(env.pipelineRoot, "queue"))) {
    if (!name.endsWith(".json")) continue
    const q = await readJson<{ taskId?: string; repo?: { owner?: string; name?: string }; selectedAt?: string }>(
      path.join(env.pipelineRoot, "queue", name),
    )
    if (!q?.taskId) continue
    if (q.repo?.owner && q.repo.name) repoOf.set(q.taskId, `${q.repo.owner}/${q.repo.name}`)
    if (q.selectedAt) signals.push({ taskId: q.taskId, at: q.selectedAt })
  }
  const state = await readJson<{ tasks?: Record<string, { branch?: string; updatedAt?: string }> }>(
    path.join(env.pipelineRoot, "state.json"),
  )
  for (const [taskId, t] of Object.entries(state?.tasks ?? {})) {
    if (t.branch) branchOf.set(taskId, t.branch)
    if (t.updatedAt) signals.push({ taskId, at: t.updatedAt })
    if (!repoOf.has(taskId)) {
      const m = /^(.+?)__(.+?)__\d+$/.exec(taskId)
      if (m) repoOf.set(taskId, `${m[1]}/${m[2]}`)
    }
  }
  const known = await readJson<{ owner?: string; name?: string }[]>(path.join(env.pipelineRoot, "repos.json"))
  const knownRepos = (Array.isArray(known) ? known : [])
    .filter((r) => r.owner && r.name)
    .map((r) => `${r.owner}/${r.name}`)
  const repoSignals: { repo: string; at: string }[] = []
  for (const name of await listDir(path.join(env.pipelineRoot, "map-requests"))) {
    if (!name.endsWith(".json")) continue
    const r = await readJson<{ repo?: { owner?: string; name?: string }; requestedAt?: string }>(
      path.join(env.pipelineRoot, "map-requests", name),
    )
    if (r?.repo?.owner && r.repo.name && r.requestedAt) {
      repoSignals.push({ repo: `${r.repo.owner}/${r.repo.name}`, at: r.requestedAt })
    }
  }
  const tasksFor = (repo: string) => [...repoOf.entries()].filter(([, r]) => r === repo).map(([id]) => id)
  const ctx: TaskContext = {
    signals,
    knownRepos,
    repoSignals,
    forBranch(repo, branch) {
      const byBranch = tasksFor(repo).find((id) => branch && branchOf.get(id) === branch)
      return byBranch ?? ctx.onlyTaskFor(repo)
    },
    onlyTaskFor(repo) {
      const ids = tasksFor(repo)
      return ids.length === 1 ? ids[0] : null
    },
  }
  taskCache = { at: Date.now(), ctx }
  return ctx
}
