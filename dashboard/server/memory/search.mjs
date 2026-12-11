import path from "node:path"
import { createHash } from "node:crypto"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"
import { memoryDir, readJsonFile, writeFileAtomic } from "./store.mjs"
import { readNotes } from "./notes.mjs"

export const INDEX_VERSION = 1
export const EMBED_MODEL = "Xenova/all-MiniLM-L6-v2"
const EMBED_TEXT_CAP = 1500
const BM25_TEXT_CAP = 6000

const STOP = new Set(
  "a an and are as at be but by for from has have if in into is it its of on or so that the their then there these this to was were will with not no can do does we you your our they them he she i me my he his her which who what when where why how all any each more most other some such only own same than too very just also via use used using".split(
    " ",
  ),
)

function stem(t) {
  if (t.length > 4 && t.endsWith("ies")) return t.slice(0, -3) + "y"
  if (t.length > 4 && t.endsWith("ing")) return t.slice(0, -3)
  if (t.length > 3 && t.endsWith("ed")) return t.slice(0, -2)
  if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss")) return t.slice(0, -1)
  return t
}

export function tokenize(text) {
  const out = []
  const spaced = String(text ?? "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
  for (const raw of spaced.split(/[^a-z0-9]+/)) {
    if (raw.length < 2 || STOP.has(raw)) continue
    out.push(stem(raw))
  }
  return out
}

export function bm25Scores(docs, query) {
  const qTerms = [...new Set(tokenize(query))]
  if (!qTerms.length || !docs.length) return docs.map(() => 0)
  const toks = docs.map((d) => tokenize(d.text))
  const avg = toks.reduce((s, t) => s + t.length, 0) / toks.length || 1
  const df = new Map()
  for (const t of toks) for (const term of new Set(t)) df.set(term, (df.get(term) ?? 0) + 1)
  const N = docs.length
  const k1 = 1.2
  const b = 0.75
  return toks.map((t) => {
    const tf = new Map()
    for (const term of t) tf.set(term, (tf.get(term) ?? 0) + 1)
    let score = 0
    for (const q of qTerms) {
      const f = tf.get(q)
      if (!f) continue
      const n = df.get(q) ?? 0
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5))
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * t.length) / avg)))
    }
    return score
  })
}

let embedderState = null

function semanticDisabled() {
  const v = process.env.MEMORY_SEMANTIC
  return v === "0" || v === "false" || v === "off"
}

async function loadEmbedder(roots) {
  if (semanticDisabled()) throw new Error("disabled by MEMORY_SEMANTIC")
  const dashboardRoot = path.resolve(roots.pipelineRoot, "..", "dashboard")
  const require = createRequire(path.join(dashboardRoot, "package.json"))
  const resolved = require.resolve("@huggingface/transformers")
  const t = await import(pathToFileURL(resolved).href)
  const lib = t.default && t.default.pipeline ? t.default : t
  lib.env.cacheDir = path.join(roots.pipelineRoot, "memory", ".models")
  lib.env.allowLocalModels = false
  const extractor = await lib.pipeline("feature-extraction", EMBED_MODEL, { dtype: "q8" })
  return async (texts) => {
    const out = await extractor(texts, { pooling: "mean", normalize: true })
    return out.tolist().map((v) => v.map((x) => Math.round(x * 10000) / 10000))
  }
}

export function getEmbedder(roots) {
  if (!embedderState) {
    const state = { ready: false, error: null, promise: null, fn: null }
    state.promise = loadEmbedder(roots).then(
      (fn) => {
        state.ready = true
        state.fn = fn
        return fn
      },
      (err) => {
        state.error = (err instanceof Error ? err.message : String(err)).split("\n")[0]
        return null
      },
    )
    embedderState = state
  }
  return embedderState
}

export async function waitForEmbedder(roots, timeoutMs) {
  const state = getEmbedder(roots)
  if (state.ready) return state.fn
  if (state.error) return null
  const timer = new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs))
  return Promise.race([state.promise, timer])
}

export function semanticStatus(roots) {
  if (semanticDisabled()) return { semantic: false, reason: "disabled by MEMORY_SEMANTIC" }
  const state = embedderState ?? (roots ? getEmbedder(roots) : null)
  if (!state) return { semantic: false, reason: "not loaded" }
  if (state.ready) return { semantic: true, reason: null, model: EMBED_MODEL }
  if (state.error) return { semantic: false, reason: state.error }
  return { semantic: false, reason: "model loading" }
}

function hash(text) {
  return createHash("sha1").update(text).digest("hex").slice(0, 16)
}

function addedLines(diff) {
  return String(diff ?? "")
    .split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1))
    .join("\n")
}

export function changeDoc(entry) {
  const files = entry.files.map((f) => `${f.path} ${f.summary ?? ""}`).join("\n")
  const head = [
    entry.issue?.title ?? "",
    entry.issue?.ref ?? "",
    entry.explanation,
    files,
    entry.comments ? `Reviewer feedback: ${entry.comments}` : "",
  ]
    .filter(Boolean)
    .join("\n")
  return {
    id: `change:${entry.id}`,
    kind: "change",
    ref: entry.id,
    text: `${head}\n${addedLines(entry.diff)}`.slice(0, BM25_TEXT_CAP),
    embedText: head.slice(0, EMBED_TEXT_CAP),
  }
}

export function fileDoc(file) {
  const text = `${file.path}\n${file.role ?? ""}\n${file.snippet ?? ""}`
  return {
    id: `file:${file.path}`,
    kind: "file",
    ref: file.path,
    text: text.slice(0, BM25_TEXT_CAP),
    embedText: `${file.path}: ${file.role ?? ""}`.slice(0, EMBED_TEXT_CAP),
  }
}

export function noteDoc(note) {
  const scope = note.scope === "repo" ? "repo" : `issue ${note.scope?.issue}`
  const head = `${note.kind} (${scope}): ${note.text}\n${(note.files ?? []).join(" ")}`
  return {
    id: `note:${note.id}`,
    kind: "note",
    ref: note.id,
    text: head.slice(0, BM25_TEXT_CAP),
    embedText: head.slice(0, EMBED_TEXT_CAP),
  }
}

export function buildDocs(entries, repoMap, notes = []) {
  const docs = entries.map(changeDoc)
  for (const n of notes) docs.push(noteDoc(n))
  for (const f of repoMap?.importantFiles ?? []) if (f && f.path) docs.push(fileDoc(f))
  return docs
}

export async function ensureIndex(roots, owner, name, entries, repoMap, { embedTimeoutMs = 0 } = {}) {
  const file = path.join(memoryDir(roots, owner, name), "index.json")
  const prev = await readJsonFile(file, null)
  const prevById = new Map(
    prev && prev.version === INDEX_VERSION ? prev.docs.map((d) => [d.id, d]) : [],
  )
  const notes = await readNotes(roots, owner, name)
  const docs = buildDocs(entries, repoMap, notes).map((d) => {
    const h = hash(d.text + "\u0000" + d.embedText)
    const old = prevById.get(d.id)
    return {
      id: d.id,
      kind: d.kind,
      ref: d.ref,
      hash: h,
      text: d.text,
      embedText: d.embedText,
      vector: old && old.hash === h && Array.isArray(old.vector) ? old.vector : null,
    }
  })
  const missing = docs.filter((d) => !d.vector)
  let embedError = null
  if (missing.length) {
    const embed = embedTimeoutMs > 0 ? await waitForEmbedder(roots, embedTimeoutMs) : getEmbedder(roots).fn
    if (embed) {
      try {
        for (let i = 0; i < missing.length; i += 16) {
          const batch = missing.slice(i, i + 16)
          const vecs = await embed(batch.map((d) => d.embedText))
          batch.forEach((d, j) => (d.vector = vecs[j]))
        }
      } catch (err) {
        embedError = err instanceof Error ? err.message : String(err)
      }
    }
  }
  const vectors = docs.filter((d) => d.vector).length
  const index = {
    version: INDEX_VERSION,
    repo: `${owner}/${name}`,
    model: vectors ? EMBED_MODEL : null,
    semantic: vectors === docs.length && docs.length > 0,
    vectors,
    builtAt: new Date().toISOString(),
    embedError,
    docs,
  }
  const changed =
    !prev ||
    prev.version !== INDEX_VERSION ||
    prev.docs.length !== docs.length ||
    prev.vectors !== vectors ||
    docs.some((d) => prevById.get(d.id)?.hash !== d.hash)
  if (changed) await writeFileAtomic(file, JSON.stringify(index))
  return index
}

export function cosine(a, b) {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

export async function searchIndex(roots, index, query, { k = 8, embedTimeoutMs = 15_000, kinds } = {}) {
  const docs = kinds ? index.docs.filter((d) => kinds.includes(d.kind)) : index.docs
  const bm = bm25Scores(docs, query)
  const bmMax = Math.max(0, ...bm)
  let qVec = null
  let semantic = false
  const withVectors = docs.filter((d) => d.vector).length
  if (withVectors && String(query).trim()) {
    const embed = await waitForEmbedder(roots, embedTimeoutMs)
    if (embed) {
      try {
        qVec = (await embed([String(query).slice(0, EMBED_TEXT_CAP)]))[0]
        semantic = true
      } catch {
        qVec = null
      }
    }
  }
  const results = docs.map((d, i) => {
    const bmN = bmMax > 0 ? bm[i] / bmMax : 0
    const cos = qVec && d.vector ? Math.max(0, cosine(qVec, d.vector)) : null
    const score = cos === null ? bmN : 0.4 * bmN + 0.6 * cos
    return {
      id: d.id,
      kind: d.kind,
      ref: d.ref,
      score: Math.round(score * 1000) / 1000,
      bm25: Math.round(bm[i] * 1000) / 1000,
      cosine: cos === null ? null : Math.round(cos * 1000) / 1000,
    }
  })
  results.sort((a, b) => b.score - a.score)
  const status = semanticStatus(roots)
  return {
    query,
    semantic,
    reason: semantic ? null : (status.reason ?? "no vectors in index"),
    model: semantic ? EMBED_MODEL : null,
    results: results.filter((r) => r.score > 0).slice(0, k),
  }
}
