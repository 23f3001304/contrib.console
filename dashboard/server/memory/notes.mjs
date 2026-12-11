import path from "node:path"
import { promises as fs } from "node:fs"
import { randomBytes } from "node:crypto"
import { memoryDir, normalizeRepoPath } from "./store.mjs"

export const NOTE_KINDS = ["fact", "decision", "constraint", "gotcha"]
const MAX_TEXT = 4000
const MAX_FILES = 20

function notesFile(roots, owner, name) {
  return path.join(memoryDir(roots, owner, name), "notes.jsonl")
}

async function readLog(roots, owner, name) {
  let raw
  try {
    raw = await fs.readFile(notesFile(roots, owner, name), "utf8")
  } catch (err) {
    if (err && err.code === "ENOENT") return []
    throw err
  }
  const out = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line))
    } catch {
      continue
    }
  }
  return out
}

export async function readNotes(roots, owner, name, { includeDeleted = false } = {}) {
  const latest = new Map()
  for (const rec of await readLog(roots, owner, name)) {
    if (!rec || typeof rec.id !== "string") continue
    const prev = latest.get(rec.id)
    latest.set(rec.id, prev ? { ...prev, ...rec } : rec)
  }
  return [...latest.values()]
    .filter((n) => includeDeleted || !n.deleted)
    .sort((a, b) => String(b.updatedAt ?? b.at).localeCompare(String(a.updatedAt ?? a.at)))
}

export function noteIssue(note) {
  return note && typeof note.scope === "object" && note.scope !== null ? Number(note.scope.issue) : null
}

function cleanScope(scope) {
  if (scope === "repo" || scope === undefined || scope === null) return "repo"
  const n = Number(typeof scope === "object" ? scope.issue : scope)
  if (!Number.isInteger(n) || n <= 0) throw new Error("scope must be \"repo\" or { issue: <number> }")
  return { issue: n }
}

function cleanKind(kind) {
  const k = String(kind ?? "fact").toLowerCase()
  if (!NOTE_KINDS.includes(k)) throw new Error(`kind must be one of ${NOTE_KINDS.join(", ")}`)
  return k
}

function cleanText(text) {
  const t = String(text ?? "").replace(/\r\n/g, "\n").trim()
  if (!t) throw new Error("text is required")
  if (t.length > MAX_TEXT) throw new Error(`text is longer than ${MAX_TEXT} characters`)
  return t
}

function cleanFiles(files, repoDir) {
  const list = Array.isArray(files) ? files : typeof files === "string" ? files.split(",") : []
  const out = []
  for (const f of list) {
    const p = normalizeRepoPath(f, repoDir)
    if (!p || p.includes("..")) continue
    if (!out.includes(p)) out.push(p)
    if (out.length >= MAX_FILES) break
  }
  return out
}

async function append(roots, owner, name, rec) {
  const file = notesFile(roots, owner, name)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.appendFile(file, JSON.stringify(rec) + "\n", "utf8")
}

export async function addNote(roots, owner, name, input, repoDir) {
  const at = new Date().toISOString()
  const note = {
    id: `n_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`,
    scope: cleanScope(input.scope),
    kind: cleanKind(input.kind),
    text: cleanText(input.text),
    files: cleanFiles(input.files, repoDir),
    author: input.author === "agent" ? "agent" : "human",
    at,
    updatedAt: at,
  }
  await append(roots, owner, name, note)
  return note
}

export async function updateNote(roots, owner, name, id, patch, repoDir) {
  const current = (await readNotes(roots, owner, name)).find((n) => n.id === id)
  if (!current) throw new Error("note not found")
  const rec = { id, updatedAt: new Date().toISOString() }
  if (patch.text !== undefined) rec.text = cleanText(patch.text)
  if (patch.kind !== undefined) rec.kind = cleanKind(patch.kind)
  if (patch.files !== undefined) rec.files = cleanFiles(patch.files, repoDir)
  if (patch.scope !== undefined) rec.scope = cleanScope(patch.scope)
  await append(roots, owner, name, rec)
  return { ...current, ...rec }
}

export async function deleteNote(roots, owner, name, id) {
  const current = (await readNotes(roots, owner, name)).find((n) => n.id === id)
  if (!current) throw new Error("note not found")
  const rec = { id, deleted: true, updatedAt: new Date().toISOString() }
  await append(roots, owner, name, rec)
  return { ...current, ...rec }
}
