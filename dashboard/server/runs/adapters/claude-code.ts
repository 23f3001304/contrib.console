import os from "node:os"
import path from "node:path"
import { promises as fs } from "node:fs"
import type {
  LiveRun,
  RunAdapter,
  RunDetail,
  RunEnv,
  RunStep,
  RunSummary,
  RunTokens,
  RunTurn,
  StepKind,
} from "../model"
import {
  FileTally,
  clip,
  countLines,
  displayPath,
  filesEdited,
  firstLines,
  lineDelta,
  mergeSteps,
  mentionedRepos,
  oneLine,
  runRepos,
  shortenPaths,
  tallySteps,
  type PathInfo,
} from "../util"
import { findTaskIds, observedEvents, taskContext, type ObservedEvent, type TaskContext } from "../observed"

// Reads the JSONL transcripts Claude Code keeps per session under
// ~/.claude/projects/<cwd with every non-alphanumeric char as "-">/.

interface Block {
  type?: string
  text?: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  tool_use_id?: string
  is_error?: boolean
  content?: unknown
}

interface Usage {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}

interface Line {
  type?: string
  subtype?: string
  uuid?: string
  timestamp?: string
  isSidechain?: boolean
  isMeta?: boolean
  aiTitle?: string
  content?: unknown
  level?: string
  thinkingDurationMs?: number
  message?: {
    id?: string
    role?: string
    content?: string | Block[]
    usage?: Usage
    stop_reason?: string | null
  }
  attachment?: { type?: string; prompt?: unknown }
  toolUseResult?: { structuredPatch?: { lines?: string[] }[] } & Record<string, unknown>
}

interface Parsed {
  title: string | null
  startedAt: string
  endedAt: string
  turns: RunTurn[]
  tokens: RunTokens
  files: Map<string, { info: PathInfo; op: "read" | "edit" }>
  pendingAsk: RunStep | null
  endedWithQuestion: RunStep | null
  lastStep: RunStep | null
  lastPromptAt: string | null
  taskRefs: string[]
}

const SUBAGENT_TOOLS = new Set(["Agent", "Task"])

export function projectsDir(workspaceRoot: string): string {
  const base = process.env.CLAUDE_CONFIG_DIR
    ? path.join(process.env.CLAUDE_CONFIG_DIR, "projects")
    : path.join(os.homedir(), ".claude", "projects")
  return path.join(base, path.resolve(workspaceRoot).replace(/[^A-Za-z0-9]/g, "-"))
}

function str(v: unknown): string {
  return typeof v === "string" ? v : ""
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content
      .map((c) => (c && typeof c === "object" && (c as Block).type === "text" ? str((c as Block).text) : ""))
      .filter(Boolean)
      .join("\n")
  }
  return ""
}

function humanize(name: string): string {
  if (name.startsWith("mcp__")) {
    const [, server = "", tool = ""] = name.split("__")
    const s = server.replace(/^claude_ai_/, "").replace(/_/g, " ")
    return `${s}: ${tool.replace(/_/g, " ")}`
  }
  return name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase()
}

function shortUrl(url: string): string {
  try {
    const u = new URL(url)
    return (u.host + u.pathname).replace(/\/$/, "")
  } catch {
    return url
  }
}

interface Mapped {
  kind: StepKind
  label: string
  detail?: string
  target?: string
  preview?: string
  added?: number
  removed?: number
  file?: { info: PathInfo; op: "read" | "edit" }
}

function diffPreview(before: string, after: string): string {
  const a = before.replace(/\r\n/g, "\n").split("\n")
  const b = after.replace(/\r\n/g, "\n").split("\n")
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let ea = a.length - 1
  let eb = b.length - 1
  while (ea >= start && eb >= start && a[ea] === b[eb]) {
    ea--
    eb--
  }
  const lines = [...a.slice(start, ea + 1).map((l) => `- ${l}`), ...b.slice(start, eb + 1).map((l) => `+ ${l}`)]
  return firstLines(lines.join("\n"), 14, 1200)
}

function mapTool(name: string, input: Record<string, unknown>, env: RunEnv): Mapped {
  const ws = env.workspaceRoot
  const p = (key = "file_path") => displayPath(str(input[key]) || str(input.path) || str(input.notebook_path), ws)
  switch (name) {
    case "Read": {
      const info = p()
      const offset = Number(input.offset) || 0
      const limit = Number(input.limit) || 0
      const range = offset || limit ? ` (lines ${offset || 1}–${(offset || 1) + (limit || 0)})` : ""
      return { kind: "read", label: `Read ${info.path}${range}`, target: info.repo, file: { info, op: "read" } }
    }
    case "Edit": {
      const info = p()
      const { added, removed } = lineDelta(str(input.old_string), str(input.new_string))
      return {
        kind: "edit",
        label: `Edit ${info.path}`,
        target: info.repo,
        added,
        removed,
        preview: diffPreview(str(input.old_string), str(input.new_string)),
        file: { info, op: "edit" },
      }
    }
    case "MultiEdit": {
      const info = p()
      const edits = Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : []
      let added = 0
      let removed = 0
      for (const e of edits) {
        const d = lineDelta(str(e.old_string), str(e.new_string))
        added += d.added
        removed += d.removed
      }
      return {
        kind: "edit",
        label: `Edit ${info.path} (${edits.length} changes)`,
        target: info.repo,
        added,
        removed,
        file: { info, op: "edit" },
      }
    }
    case "Write": {
      const info = p()
      const content = str(input.content)
      return {
        kind: "edit",
        label: `Write ${info.path}`,
        target: info.repo,
        added: countLines(content),
        removed: 0,
        preview: firstLines(content, 10, 900),
        file: { info, op: "edit" },
      }
    }
    case "NotebookEdit": {
      const info = p("notebook_path")
      return { kind: "edit", label: `Edit notebook ${info.path}`, target: info.repo, file: { info, op: "edit" } }
    }
    case "Bash":
    case "PowerShell": {
      let cmd = str(input.command).trim()
      let target: string | undefined
      const cd = cmd.match(/^(?:cd|Set-Location)\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*(?:&&|;)\s*/i)
      if (cd) {
        const info = displayPath(cd[1] ?? cd[2] ?? cd[3] ?? "", ws)
        target = info.repo ?? (info.path === "." ? undefined : info.path)
        cmd = cmd.slice(cd[0].length)
      }
      cmd = shortenPaths(cmd, ws)
      const lines = cmd.split("\n")
      const label = oneLine(lines[0], 220) + (lines.length > 1 ? " …" : "")
      const description = str(input.description)
      return {
        kind: "command",
        label,
        detail: description ? oneLine(description, 160) : undefined,
        target,
        preview: lines.length > 1 ? firstLines(cmd, 8, 700) : undefined,
      }
    }
    case "BashOutput":
      return { kind: "command", label: "Check background command output" }
    case "KillShell":
    case "KillBash":
      return { kind: "command", label: "Stop background command" }
    case "Grep": {
      const where = str(input.path) ? displayPath(str(input.path), ws) : null
      const glob = str(input.glob)
      return {
        kind: "search",
        label: `Search '${oneLine(str(input.pattern), 120)}'${where ? ` in ${where.path}` : ""}${glob ? ` (${glob})` : ""}`,
        target: where?.repo,
      }
    }
    case "Glob": {
      const where = str(input.path) ? displayPath(str(input.path), ws) : null
      return {
        kind: "search",
        label: `Find files ${oneLine(str(input.pattern), 120)}${where ? ` in ${where.path}` : ""}`,
        target: where?.repo,
      }
    }
    case "WebSearch":
      return { kind: "search", label: `Search the web for '${oneLine(str(input.query), 160)}'` }
    case "WebFetch": {
      const url = str(input.url)
      return { kind: "fetch", label: `Fetch ${oneLine(shortUrl(url), 200)}`, target: clip(url, 300) }
    }
    case "AskUserQuestion": {
      const qs = Array.isArray(input.questions) ? (input.questions as Record<string, unknown>[]) : []
      const first = str(qs[0]?.question)
      const opts = qs.flatMap((q) => {
        const o = Array.isArray(q.options) ? (q.options as Record<string, unknown>[]) : []
        return [str(q.question), ...o.map((x) => `· ${str(x.label)}`)]
      })
      return {
        kind: "ask",
        label: `Asked: ${oneLine(first, 200)}${qs.length > 1 ? ` (+${qs.length - 1} more)` : ""}`,
        preview: firstLines(opts.join("\n"), 12, 900),
      }
    }
    case "Agent":
    case "Task":
      return {
        kind: "subagent",
        label: `Subagent: ${oneLine(str(input.description) || "task", 160)}`,
        detail: str(input.subagent_type) || undefined,
        preview: firstLines(str(input.prompt), 6, 600),
      }
    case "TodoWrite": {
      const todos = Array.isArray(input.todos) ? (input.todos as Record<string, unknown>[]) : []
      const mark = (s: string) => (s === "completed" ? "[x]" : s === "in_progress" ? "[~]" : "[ ]")
      return {
        kind: "note",
        label: `Updated the plan (${todos.length} items)`,
        preview: firstLines(todos.map((t) => `${mark(str(t.status))} ${str(t.content)}`).join("\n"), 12),
      }
    }
    case "ExitPlanMode":
      return { kind: "note", label: "Proposed a plan", preview: firstLines(str(input.plan), 10) }
    case "Skill":
      return { kind: "other", label: `Loaded skill ${oneLine(str(input.skill) || str(input.command), 80)}` }
    case "ToolSearch":
      return { kind: "other", label: "Loaded more tools" }
    default: {
      const firstString = Object.values(input).find((v) => typeof v === "string") as string | undefined
      return {
        kind: "other",
        label: `${humanize(name)}${firstString ? `: ${oneLine(shortenPaths(firstString, ws), 140)}` : ""}`,
      }
    }
  }
}

function promptText(raw: string): string | null {
  const t = raw.trim()
  if (!t) return null
  if (/^<local-command-(caveat|stdout|stderr)>/.test(t)) return null
  if (/^<(bash-stdout|bash-stderr)>/.test(t)) return null
  const cmd = t.match(/<command-name>([^<]*)<\/command-name>/)
  if (cmd) {
    const args = t.match(/<command-args>([^<]*)<\/command-args>/)?.[1]?.trim()
    return `${cmd[1].trim()}${args ? ` ${args}` : ""}`
  }
  const bash = t.match(/^<bash-input>([\s\S]*)<\/bash-input>$/)
  if (bash) return `! ${bash[1]}`
  if (t.startsWith("<system-reminder>")) return null
  return t
}

function parseLines(raw: string, env: RunEnv, sidechain: boolean, idPrefix: string): Parsed {
  const turns: RunTurn[] = []
  const pending = new Map<string, RunStep>()
  const files = new Map<string, { info: PathInfo; op: "read" | "edit" }>()
  const usageById = new Map<string, Usage>()
  const lastStepOfMessage = new Map<string, RunStep>()
  let title: string | null = null
  let startedAt = ""
  let endedAt = ""
  let endedWithQuestion: RunStep | null = null
  let lastPromptAt: string | null = null
  const taskRefs: string[] = []
  const noteTasks = (text: string) => {
    for (const id of findTaskIds(text)) if (!taskRefs.includes(id)) taskRefs.push(id)
  }
  let seq = 0

  const current = (): RunTurn => {
    if (!turns.length) turns.push({ prompt: null, steps: [] })
    return turns[turns.length - 1]
  }
  const push = (step: RunStep) => current().steps.push(step)
  const nextId = () => `${idPrefix}${seq++}`

  for (const rawLine of raw.split("\n")) {
    if (!rawLine.trim()) continue
    let line: Line
    try {
      line = JSON.parse(rawLine) as Line
    } catch {
      continue
    }
    if (line.type === "ai-title" && line.aiTitle) {
      title = line.aiTitle
      continue
    }
    if (!sidechain && line.isSidechain) continue
    const at = line.timestamp
    const tracked = line.type === "user" || line.type === "assistant" || line.type === "system"
    if (at && tracked) {
      if (!startedAt || at < startedAt) startedAt = at
      if (!endedAt || at > endedAt) endedAt = at
    }
    if (!at) continue

    if (line.type === "user") {
      const content = line.message?.content
      const blocks: Block[] = typeof content === "string" ? [{ type: "text", text: content }] : (content ?? [])
      const hasResult = blocks.some((b) => b.type === "tool_result")
      for (const b of blocks) {
        if (b.type === "tool_result" && b.tool_use_id) {
          const step = pending.get(b.tool_use_id)
          if (!step) continue
          pending.delete(b.tool_use_id)
          step.ok = !b.is_error
          step.endAt = at
          step.durationMs = Math.max(0, Date.parse(at) - Date.parse(step.at))
          const text = resultText(b.content)
          const patch = line.toolUseResult?.structuredPatch
          if (step.kind === "edit" && Array.isArray(patch)) {
            let added = 0
            let removed = 0
            for (const h of patch) {
              for (const l of h.lines ?? []) {
                if (l.startsWith("+")) added++
                else if (l.startsWith("-")) removed++
              }
            }
            step.added = added
            step.removed = removed
          }
          if (b.is_error) {
            step.preview = firstLines(text, 6, 600)
          } else if (step.kind === "ask") {
            const pairs = [...text.matchAll(/"([^"]*)"="([^"]*)"/g)].map((m) => `${m[1]}\n→ ${m[2]}`)
            step.preview = firstLines(pairs.length ? pairs.join("\n") : text, 10, 900)
          } else if (step.kind === "subagent") {
            step.preview = firstLines(text, 8, 800)
          } else if (!step.preview && step.kind !== "edit") {
            step.preview = text.trim() ? firstLines(text, 6, 600) : undefined
          }
          continue
        }
        if (b.type !== "text" || line.isMeta) continue
        const rawText = str(b.text)
        if (/^\[Request interrupted by user/.test(rawText.trim())) {
          push({ id: nextId(), kind: "note", source: "transcript", at, label: "Interrupted by you" })
          endedWithQuestion = null
          continue
        }
        const text = promptText(rawText)
        if (text) noteTasks(text)
        if (!text) continue
        const step: RunStep = {
          id: nextId(),
          kind: "prompt",
          source: "transcript",
          at,
          label: oneLine(text, 200),
          preview: clip(text, 600),
        }
        if (hasResult || (sidechain && turns.length > 0)) push(step)
        else turns.push({ prompt: step, steps: [] })
        lastPromptAt = at
        endedWithQuestion = null
      }
      if (!hasResult && blocks.some((b) => b.type === "text")) endedWithQuestion = null
      continue
    }

    if (line.type === "attachment" && line.attachment?.type === "queued_command") {
      const text = promptText(resultText(line.attachment.prompt) || str(line.attachment.prompt))
      if (text) {
        push({ id: nextId(), kind: "prompt", source: "transcript", at, label: oneLine(text, 200), preview: clip(text, 600) })
        lastPromptAt = at
      }
      continue
    }

    if (line.type === "assistant") {
      const msg = line.message
      if (!msg) continue
      if (msg.id && msg.usage) usageById.set(msg.id, msg.usage)
      const blocks = Array.isArray(msg.content) ? msg.content : []
      for (const b of blocks) {
        let step: RunStep | null = null
        if (b.type === "thinking" || b.type === "redacted_thinking") {
          step = {
            id: nextId(),
            kind: "thinking",
            source: "transcript",
            at,
            label: "Thinking",
            durationMs: line.thinkingDurationMs,
          }
        } else if (b.type === "text") {
          const text = str(b.text).trim()
          if (!text) continue
          const label = oneLine(text.split("\n")[0], 220)
          step = {
            id: nextId(),
            kind: "message",
            source: "transcript",
            at,
            label,
            preview: text.length > label.length + 2 ? clip(text, 2000) : undefined,
          }
          endedWithQuestion = msg.stop_reason === "end_turn" && /\?\s*$/.test(text) ? step : null
        } else if (b.type === "tool_use" && b.name) {
          const m = mapTool(b.name, b.input ?? {}, env)
          step = {
            id: b.id ?? nextId(),
            kind: SUBAGENT_TOOLS.has(b.name) ? "subagent" : m.kind,
            source: "transcript",
            at,
            label: m.label,
            detail: m.detail,
            target: m.target,
            preview: m.preview,
            added: m.added,
            removed: m.removed,
          }
          if (m.file) files.set(step.id, m.file)
          noteTasks(JSON.stringify(b.input ?? {}))
          if (b.id) pending.set(b.id, step)
          endedWithQuestion = null
        }
        if (!step) continue
        push(step)
        if (msg.id) lastStepOfMessage.set(msg.id, step)
      }
      continue
    }

    if (line.type === "system") {
      const text = str(line.content)
      if (line.subtype === "api_error" || (line.level === "error" && text)) {
        push({
          id: nextId(),
          kind: "error",
          source: "transcript",
          at,
          label: text ? oneLine(text.replace(/<[^>]+>/g, ""), 200) : "The model request failed",
          ok: false,
        })
      } else if (line.subtype === "compact_boundary") {
        push({ id: nextId(), kind: "note", source: "transcript", at, label: "Context compacted" })
      }
    }
  }

  const tokens: RunTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  for (const [id, u] of usageById) {
    tokens.input += u.input_tokens ?? 0
    tokens.output += u.output_tokens ?? 0
    tokens.cacheRead += u.cache_read_input_tokens ?? 0
    tokens.cacheWrite += u.cache_creation_input_tokens ?? 0
    const step = lastStepOfMessage.get(id)
    if (step && u.output_tokens) step.tokensOut = u.output_tokens
  }

  let pendingAsk: RunStep | null = null
  for (const s of pending.values()) if (s.kind === "ask") pendingAsk = s
  let lastStep: RunStep | null = null
  for (const t of turns) {
    for (const s of t.steps) if (s.kind !== "thinking") lastStep = s
    if (!t.steps.length && t.prompt) lastStep = t.prompt
  }

  return {
    title,
    startedAt,
    endedAt,
    turns,
    tokens,
    files,
    pendingAsk,
    endedWithQuestion,
    lastStep,
    lastPromptAt,
    taskRefs,
  }
}

interface Session {
  id: string
  file: string
  mtimeMs: number
  parsed: Parsed
}

const sessionCache = new Map<string, { key: string; session: Session }>()

async function subagentFiles(dir: string, id: string): Promise<{ file: string; meta: string; mtimeMs: number }[]> {
  const sub = path.join(dir, id, "subagents")
  let names: string[]
  try {
    names = await fs.readdir(sub)
  } catch {
    return []
  }
  const out: { file: string; meta: string; mtimeMs: number }[] = []
  for (const n of names) {
    if (!n.endsWith(".jsonl")) continue
    const file = path.join(sub, n)
    try {
      const st = await fs.stat(file)
      out.push({ file, meta: file.replace(/\.jsonl$/, ".meta.json"), mtimeMs: st.mtimeMs })
    } catch {
      continue
    }
  }
  return out
}

async function loadSession(env: RunEnv, dir: string, id: string): Promise<Session | null> {
  const file = path.join(dir, `${id}.jsonl`)
  let st
  try {
    st = await fs.stat(file)
  } catch {
    return null
  }
  const subs = await subagentFiles(dir, id)
  const key = `${st.mtimeMs}:${st.size}:${subs.map((s) => s.mtimeMs).join(",")}`
  const hit = sessionCache.get(file)
  if (hit && hit.key === key) return hit.session
  const raw = await fs.readFile(file, "utf8")
  const parsed = parseLines(raw, env, false, `${id.slice(0, 8)}-`)

  const subagentSteps = new Map<string, RunStep>()
  for (const t of parsed.turns) for (const s of t.steps) if (s.kind === "subagent") subagentSteps.set(s.id, s)
  for (const sub of subs) {
    let toolUseId = ""
    try {
      toolUseId = str((JSON.parse(await fs.readFile(sub.meta, "utf8")) as Record<string, unknown>).toolUseId)
    } catch {
      // no meta: the subagent cannot be placed under its parent step
    }
    const parent = subagentSteps.get(toolUseId)
    if (!parent) continue
    const childRaw = await fs.readFile(sub.file, "utf8")
    const child = parseLines(childRaw, env, true, `${path.basename(sub.file, ".jsonl")}-`)
    parent.children = child.turns.flatMap((t) => t.steps)
    for (const [k, v] of child.files) parsed.files.set(k, v)
    parsed.tokens.input += child.tokens.input
    parsed.tokens.output += child.tokens.output
    parsed.tokens.cacheRead += child.tokens.cacheRead
    parsed.tokens.cacheWrite += child.tokens.cacheWrite
  }

  const session: Session = { id, file, mtimeMs: st.mtimeMs, parsed }
  sessionCache.set(file, { key, session })
  return session
}

async function allSessions(env: RunEnv): Promise<Session[]> {
  const dir = projectsDir(env.workspaceRoot)
  let names: string[]
  try {
    names = (await fs.readdir(dir)).filter((n) => n.endsWith(".jsonl"))
  } catch {
    return []
  }
  const out: Session[] = []
  for (const n of names) {
    const s = await loadSession(env, dir, n.slice(0, -6))
    if (s && s.parsed.startedAt) out.push(s)
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

// The worker's session per pipeline/worker-session.json, unless another
// transcript in the folder was written after it (the file can lag behind a
// restarted agent), in which case the newest one is the current session.
function currentId(env: RunEnv, sessions: Session[]): string | null {
  const recorded = sessions.find((x) => x.id === env.currentSessions.claude)
  const newest = sessions[0]
  if (!newest) return recorded?.id ?? null
  if (recorded && recorded.mtimeMs >= newest.mtimeMs) return recorded.id
  return newest.id
}

function hasWork(s: Session): boolean {
  return s.parsed.turns.some((t) => t.steps.some((st) => st.kind !== "prompt" && st.kind !== "thinking"))
}

// Each observed event (commit, review, question, message) goes to exactly one
// session: one whose time span contains it, preferring sessions where the agent
// did work, else one that ended at most two minutes before it.
async function observedFor(env: RunEnv, s: Session, sessions: Session[]): Promise<ObservedEvent[]> {
  const span = (x: Session, pre: number, post: number) => [
    Date.parse(x.parsed.startedAt) - pre,
    Date.parse(x.parsed.endedAt) + post,
  ]
  const pick = (at: number): Session | null => {
    for (const [pre, post] of [
      [0, 0],
      [60_000, 120_000],
    ]) {
      const hits = sessions.filter((x) => {
        const [a, b] = span(x, pre, post)
        return at >= a && at <= b
      })
      if (hits.length) {
        hits.sort((a, b) => Number(hasWork(b)) - Number(hasWork(a)) || b.parsed.startedAt.localeCompare(a.parsed.startedAt))
        return hits[0]
      }
    }
    return null
  }
  const asks: number[] = []
  for (const t of s.parsed.turns) for (const st of t.steps) if (st.kind === "ask") asks.push(Date.parse(st.at))
  const out: ObservedEvent[] = []
  for (const e of await observedEvents(env)) {
    const at = Date.parse(e.step.at)
    if (pick(at)?.id !== s.id) continue
    if (e.step.kind === "ask" && asks.some((a) => Math.abs(a - at) < 90_000)) continue
    out.push({ ...e, step: { ...e.step } })
  }
  return out
}

// Tasks a session worked on: ids named in its prompts and tool inputs, tasks of
// the commits, reviews, questions and messages that landed during it, queue or
// state changes inside its span, and the only queued task of a clone it edited.
function sessionTasks(p: Parsed, events: ObservedEvent[], tasks: TaskContext, editedRepos: string[]): string[] {
  const out: string[] = []
  const add = (id?: string | null) => {
    if (id && !out.includes(id)) out.push(id)
  }
  for (const e of events) add(e.taskId)
  p.taskRefs.forEach(add)
  for (const sig of tasks.signals) if (sig.at >= p.startedAt && sig.at <= p.endedAt) add(sig.taskId)
  for (const repo of editedRepos) add(tasks.onlyTaskFor(repo))
  return out
}

function buildDetail(s: Session, events: ObservedEvent[], current: string | null, tasks: TaskContext): RunDetail {
  const p = s.parsed
  const turns = mergeSteps(p.turns, events.map((e) => e.step))
  const tally = new FileTally()
  const byId = new Map<string, RunStep>()
  const index = (steps: RunStep[]) => {
    for (const st of steps) {
      byId.set(st.id, st)
      if (st.children) index(st.children)
    }
  }
  for (const t of turns) index(t.steps)
  for (const [stepId, f] of p.files) {
    const st = byId.get(stepId)
    if (!st || st.ok === false) continue
    if (f.op === "read") tally.read(f.info)
    else tally.edit(f.info, st.added ?? 0, st.removed ?? 0)
  }
  const files = tally.list()
  const firstPrompt = turns.find((t) => t.prompt)?.prompt?.label
  const isCurrent = current === s.id
  const summary: RunSummary = {
    id: s.id,
    title: clip(p.title || firstPrompt || "Untitled session", 120),
    agent: "claude",
    adapter: "claude-code",
    dataSource: "transcript",
    sourceLabel: "Claude Code transcript",
    startedAt: p.startedAt,
    endedAt: p.endedAt,
    live: isCurrent && Date.now() - s.mtimeMs < 15_000,
    waiting: isCurrent && Boolean(p.pendingAsk || p.endedWithQuestion),
    isCurrent,
    taskIds: sessionTasks(
      p,
      events,
      tasks,
      [...new Set(files.filter((f) => f.edits > 0 && f.repo).map((f) => f.repo as string))],
    ),
    repos: [
      ...new Set([
        ...runRepos(files),
        ...mentionedRepos(events.flatMap((e) => [e.step.label, e.step.preview]), tasks.knownRepos),
        ...tasks.repoSignals.filter((r) => r.at >= p.startedAt && r.at <= p.endedAt).map((r) => r.repo),
      ]),
    ],
    ...tallySteps(turns),
    filesEdited: filesEdited(files),
    tokens: p.tokens,
  }
  return { ...summary, turns, files }
}

function toSummary(d: RunDetail): RunSummary {
  const { turns: _turns, files: _files, ...rest } = d
  void _turns
  void _files
  return rest
}

export const claudeCodeAdapter: RunAdapter = {
  name: "claude-code",
  agent: "claude",

  async detect(env) {
    try {
      const names = await fs.readdir(projectsDir(env.workspaceRoot))
      return names.some((n) => n.endsWith(".jsonl"))
    } catch {
      return false
    }
  },

  async list(env) {
    const sessions = await allSessions(env)
    const current = currentId(env, sessions)
    const tasks = await taskContext(env)
    const out: RunSummary[] = []
    for (const s of sessions) {
      if (out.length >= 50) break
      // Sessions where the agent never did anything (a lone /usage or /login)
      // are noise, unless it is the session the worker is attached to now.
      if (!hasWork(s) && current !== s.id) continue
      out.push(toSummary(buildDetail(s, await observedFor(env, s, sessions), current, tasks)))
    }
    return out
  },

  async load(env, id) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null
    const sessions = await allSessions(env)
    const s = sessions.find((x) => x.id === id)
    if (!s) return null
    return buildDetail(s, await observedFor(env, s, sessions), currentId(env, sessions), await taskContext(env))
  },

  async live(env): Promise<Partial<LiveRun> | null> {
    const sessions = await allSessions(env)
    const id = currentId(env, sessions)
    const s = sessions.find((x) => x.id === id)
    if (!id || !s) return null
    const p = s.parsed
    const fresh = Date.now() - s.mtimeMs < 10_000
    if (p.pendingAsk) {
      return { id, state: "waiting", lastStep: p.pendingAsk.label, since: p.pendingAsk.at, signal: "transcript" }
    }
    if (fresh) {
      return { id, state: "working", lastStep: p.lastStep?.label ?? null, since: p.lastPromptAt ?? p.startedAt, signal: "transcript" }
    }
    if (p.endedWithQuestion) {
      return { id, state: "waiting", lastStep: p.endedWithQuestion.label, since: p.endedWithQuestion.at, signal: "transcript" }
    }
    return { id, state: "idle", lastStep: p.lastStep?.label ?? null, since: p.endedAt || null, signal: "transcript" }
  },
}
