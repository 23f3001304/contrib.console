import path from "node:path"
import { promises as fs } from "node:fs"
import { sendJson, type RouteContext } from "./pipeline"
import type { LiveRun, LiveState, RunAdapter, RunEnv, RunSummary } from "./runs/model"
import { redactDeep } from "./runs/util"
import { claudeCodeAdapter } from "./runs/adapters/claude-code"
import { genericAdapter } from "./runs/adapters/generic"
import { agentLabel, openQuestions, startTerminalObserver, terminalSignal } from "./runs/observed"

// Adapters that read an agent's own records, richest first. The generic
// adapter covers every agent from what the dashboard observes and fills in
// the time no transcript covers.
const TRANSCRIPT_ADAPTERS: RunAdapter[] = [claudeCodeAdapter]

const SAFE_ID = /^[A-Za-z0-9._-]{1,120}$/

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T
  } catch {
    return fallback
  }
}

async function runEnv(ctx: RouteContext): Promise<RunEnv> {
  const schedule = await readJson<{ agentCommand?: string }>(path.join(ctx.pipelineRoot, "schedule.json"), {})
  const sessions = await readJson<Record<string, unknown>>(path.join(ctx.pipelineRoot, "worker-session.json"), {})
  const currentSessions: Record<string, string> = {}
  for (const [k, v] of Object.entries(sessions)) if (typeof v === "string" && v) currentSessions[k] = v
  return {
    workspaceRoot: path.dirname(ctx.pipelineRoot),
    pipelineRoot: ctx.pipelineRoot,
    reposRoot: ctx.reposRoot,
    agentCommand: schedule.agentCommand ?? "",
    currentSessions,
  }
}

async function activeAdapters(env: RunEnv): Promise<RunAdapter[]> {
  const out: RunAdapter[] = []
  for (const a of TRANSCRIPT_ADAPTERS) if (await a.detect(env)) out.push(a)
  return out
}

async function listRuns(env: RunEnv): Promise<RunSummary[]> {
  const rich: RunSummary[] = []
  for (const a of await activeAdapters(env)) rich.push(...(await a.list(env)))
  const spans = rich.map((r) => [Date.parse(r.startedAt) - 120_000, Date.parse(r.endedAt) + 120_000])
  const observed = (await genericAdapter.list(env)).filter((r) => {
    const s = Date.parse(r.startedAt)
    const e = Date.parse(r.endedAt)
    return !spans.some(([a, b]) => s <= b && e >= a)
  })
  return [...rich, ...observed]
    .sort((a, b) => (a.endedAt < b.endedAt ? 1 : a.endedAt > b.endedAt ? -1 : 0))
    .slice(0, 50)
}

const rank: Record<LiveState, number> = { idle: 0, working: 1, waiting: 2 }

async function liveRun(env: RunEnv, ctx: RouteContext): Promise<LiveRun> {
  // Generic signal first: terminal output and open questions, for any agent.
  const status = await readJson<{ lastBeat?: string; sessions?: { state?: string; lastOutputAt?: string }[] }>(
    path.join(ctx.pipelineRoot, "worker-status.json"),
    {},
  )
  const hostUp = status.lastBeat ? Date.now() - Date.parse(status.lastBeat) < 8_000 : false
  // The host tells real output from screen redraws (resizes, reconnects), so
  // prefer its activity time over the raw byte stream this server observes.
  const hostActivity = (status.sessions ?? [])
    .filter((s) => s.state === "running" || s.state === "idle")
    .map((s) => (s.lastOutputAt ? Date.parse(s.lastOutputAt) : 0))
  const term = status.sessions
    ? { lastOutputAt: Math.max(0, ...hostActivity) || null }
    : terminalSignal()
  const questions = await openQuestions(env)
  const generic = await genericAdapter.live(env)
  let live: LiveRun = {
    id: generic?.id ?? null,
    state: "idle",
    lastStep: generic?.lastStep ?? null,
    since: null,
    signal: "none",
  }
  if (questions.count > 0) {
    live = {
      ...live,
      state: "waiting",
      signal: "questions",
      since: questions.since,
      lastStep: questions.text ? `Asked: ${questions.text.replace(/\s+/g, " ").slice(0, 200)}` : live.lastStep,
    }
  } else if (hostUp && term.lastOutputAt && Date.now() - term.lastOutputAt < 10_000) {
    live = { ...live, state: "working", signal: "terminal", since: new Date(term.lastOutputAt).toISOString() }
  }

  // Then the adapter that reads the current agent's own records, if any.
  const agent = agentLabel(env.agentCommand)
  for (const a of await activeAdapters(env)) {
    if (a.agent !== agent) continue
    const refined = await a.live(env)
    if (!refined) continue
    const state = refined.state ?? "idle"
    const keepGenericState = rank[live.state] > rank[state]
    live = {
      id: refined.id ?? live.id,
      state: keepGenericState ? live.state : state,
      lastStep: refined.lastStep ?? live.lastStep,
      since: keepGenericState ? live.since : (refined.since ?? live.since),
      signal: keepGenericState ? live.signal : (refined.signal ?? live.signal),
    }
    break
  }
  return live
}

export async function handleRunsRoutes(ctx: RouteContext): Promise<boolean> {
  const { route, method, res } = ctx
  if (method !== "GET" || (route !== "/runs" && !route.startsWith("/runs/"))) return false
  const env = await runEnv(ctx)
  startTerminalObserver(env)

  if (route === "/runs") {
    sendJson(res, 200, redactDeep(await listRuns(env)))
    return true
  }
  if (route === "/runs/live") {
    sendJson(res, 200, redactDeep(await liveRun(env, ctx)))
    return true
  }
  const id = decodeURIComponent(route.slice("/runs/".length))
  if (!SAFE_ID.test(id)) {
    sendJson(res, 400, { error: "invalid run id" })
    return true
  }
  for (const a of [...(await activeAdapters(env)), genericAdapter]) {
    const run = await a.load(env, id)
    if (run) {
      sendJson(res, 200, redactDeep(run))
      return true
    }
  }
  sendJson(res, 404, { error: "run not found" })
  return true
}
