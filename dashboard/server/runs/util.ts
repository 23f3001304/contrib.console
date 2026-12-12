import os from "node:os"
import type { RunFile, RunStep, RunSummary, RunTurn, StepKind } from "./model"

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g
const TOKENS = [
  /\bgh[pousr]_\w+/g,
  /\bgithub_pat_\w+/g,
  /\bsk-[\w-]{6,}/g,
  /\bxox[abprs]-[\w-]+/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
]

export function redact(text: string): string {
  let out = text.replace(EMAIL, "[email]")
  for (const re of TOKENS) out = out.replace(re, "[token]")
  return out
}

export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redact(value) as T
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as T
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v)
    return out as T
  }
  return value
}

// Redacts before cutting, so a secret is never half-kept by the truncation.
export function clip(text: string, max: number): string {
  const clean = redact(text)
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + "…" : clean
}

export function oneLine(text: string, max = 160): string {
  return clip(text.replace(/\s+/g, " ").trim(), max)
}

export function firstLines(text: string, lines = 8, max = 700): string {
  const clean = redact(text).replace(/\r\n/g, "\n").replace(/^\n+/, "")
  const kept = clean.split("\n").slice(0, lines)
  let out = kept.join("\n")
  const more = clean.split("\n").length > lines
  if (out.length > max) out = out.slice(0, max - 1).trimEnd() + "…"
  else if (more) out += "\n…"
  return out
}

export function countLines(text: string): number {
  if (!text) return 0
  const t = text.replace(/\r\n/g, "\n")
  const n = t.split("\n").length
  return t.endsWith("\n") ? n - 1 : n
}

// Line delta of a string replacement, ignoring shared leading/trailing lines.
export function lineDelta(before: string, after: string): { added: number; removed: number } {
  const a = before.replace(/\r\n/g, "\n").split("\n")
  const b = after.replace(/\r\n/g, "\n").split("\n")
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length - 1
  let endB = b.length - 1
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--
    endB--
  }
  return { added: Math.max(0, endB - start + 1), removed: Math.max(0, endA - start + 1) }
}

export interface PathInfo {
  path: string
  repo?: string
}

const isWin = process.platform === "win32"
const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "")
const fold = (p: string) => (isWin ? p.toLowerCase() : p)

// Makes a path relative to the clone it lives in (repos/<owner>__<name>), else
// to the workspace, else to the home folder.
export function displayPath(raw: string, workspaceRoot: string): PathInfo {
  const p = norm(raw.trim())
  const ws = norm(workspaceRoot)
  const home = norm(os.homedir())
  const lp = fold(p)
  const reposPrefix = fold(ws + "/repos/")
  if (lp.startsWith(reposPrefix)) {
    const rest = p.slice(reposPrefix.length)
    const [clone, ...inner] = rest.split("/")
    const sep = clone.indexOf("__")
    if (sep > 0) {
      return {
        path: inner.join("/") || ".",
        repo: `${clone.slice(0, sep)}/${clone.slice(sep + 2)}`,
      }
    }
  }
  if (lp === fold(ws)) return { path: "." }
  if (lp.startsWith(fold(ws + "/"))) return { path: p.slice(ws.length + 1) }
  if (lp.startsWith(fold(home + "/"))) return { path: "~/" + p.slice(home.length + 1) }
  return { path: p }
}

// Shortens absolute workspace and home paths inside free text (commands).
export function shortenPaths(text: string, workspaceRoot: string): string {
  const ws = norm(workspaceRoot)
  const home = norm(os.homedir())
  const variants = (p: string) => [p, p.replace(/\//g, "\\"), p.replace(/\//g, "\\\\")]
  let out = text
  for (const v of variants(ws)) {
    out = out.replace(new RegExp(escapeRe(v) + "[\\\\/]?", isWin ? "gi" : "g"), "")
  }
  for (const v of variants(home)) {
    out = out.replace(new RegExp(escapeRe(v), isWin ? "gi" : "g"), "~")
  }
  return out.replace(/(^|\s)""(?=\s|$)/g, "$1.")
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export class FileTally {
  private files = new Map<string, RunFile>()

  private entry(info: PathInfo): RunFile {
    const key = `${info.repo ?? ""}::${info.path}`
    let f = this.files.get(key)
    if (!f) {
      f = { path: info.path, repo: info.repo, reads: 0, edits: 0, added: 0, removed: 0 }
      this.files.set(key, f)
    }
    return f
  }

  read(info: PathInfo) {
    this.entry(info).reads += 1
  }

  edit(info: PathInfo, added: number, removed: number) {
    const f = this.entry(info)
    f.edits += 1
    f.added += added
    f.removed += removed
  }

  list(): RunFile[] {
    return [...this.files.values()].sort(
      (a, b) => b.edits - a.edits || b.added + b.removed - (a.added + a.removed) || b.reads - a.reads,
    )
  }
}

function* walk(steps: RunStep[]): Generator<RunStep> {
  for (const s of steps) {
    yield s
    if (s.children) yield* walk(s.children)
  }
}

export function allSteps(turns: RunTurn[]): RunStep[] {
  const out: RunStep[] = []
  for (const t of turns) for (const s of walk(t.steps)) out.push(s)
  return out
}

export function tallySteps(turns: RunTurn[]): Pick<RunSummary, "prompts" | "steps" | "stepCounts" | "errors"> {
  const stepCounts: Partial<Record<StepKind, number>> = {}
  let steps = 0
  let errors = 0
  let prompts = 0
  for (const t of turns) {
    if (t.prompt) prompts++
    for (const s of walk(t.steps)) {
      if (s.kind === "prompt") prompts++
      if (s.ok === false || s.kind === "error") errors++
      if (s.kind === "prompt" || s.kind === "thinking") continue
      steps++
      stepCounts[s.kind] = (stepCounts[s.kind] ?? 0) + 1
    }
  }
  return { prompts, steps, stepCounts, errors }
}

// Places observed steps (git, pipeline) into the turn they happened in.
export function mergeSteps(turns: RunTurn[], extra: RunStep[]): RunTurn[] {
  if (!extra.length) return turns
  const out = turns.length ? turns.map((t) => ({ ...t, steps: [...t.steps] })) : [{ prompt: null, steps: [] }]
  for (const step of extra) {
    let target = out[0]
    for (const t of out) {
      const start = t.prompt?.at ?? t.steps[0]?.at
      if (start && start <= step.at) target = t
    }
    target.steps.push(step)
  }
  for (const t of out) t.steps.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  return out
}

const PIPELINE_REPO_FILE = /^pipeline\/(?:repo-map|repo-profile|map-requests|issues)\/([^/]+?)__([^/]+?)\.json$|^pipeline\/memory\/([^/]+?)__([^/]+?)\//

export function runRepos(files: RunFile[]): string[] {
  const out: string[] = []
  const add = (r: string) => {
    if (!out.includes(r)) out.push(r)
  }
  for (const f of files) {
    if (f.repo) {
      add(f.repo)
      continue
    }
    const m = PIPELINE_REPO_FILE.exec(f.path)
    if (m) add(`${m[1] ?? m[3]}/${m[2] ?? m[4]}`)
  }
  return out
}

// Known repos named in the given text (owner/name, as a whole word).
export function mentionedRepos(texts: (string | undefined)[], known: string[]): string[] {
  const out: string[] = []
  for (const repo of known) {
    const re = new RegExp(`(^|[^\\w./-])${escapeRe(repo)}(?![\\w-])`, "i")
    if (texts.some((t) => t && re.test(t))) out.push(repo)
  }
  return out
}

export function filesEdited(files: RunFile[]): string[] {
  return files.filter((f) => f.edits > 0).map((f) => (f.repo ? `${f.repo.split("/")[1]}/${f.path}` : f.path))
}
