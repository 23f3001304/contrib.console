import path from "node:path"
import { promises as fs } from "node:fs"
import { memoryDir, readEntries, readJsonFile, readRepoMap, repoSlug, writeFileAtomic } from "./store.mjs"
import { ensureGraph, git, graphFiles, neighborsOf, repoDirFor } from "./graph.mjs"
import {
  EMBED_MODEL,
  bm25Scores,
  cosine,
  ensureIndex,
  getEmbedder,
  searchIndex,
  tokenize,
  waitForEmbedder,
} from "./search.mjs"

const FILE_INDEX_VERSION = 2
const MAX_INDEX_FILES = 3000
const MAX_HEAD_BYTES = 256 * 1024
const HEAD_CHARS = 600
const SKIP = /\.(png|jpe?g|gif|ico|svg|webp|bmp|pdf|zip|gz|tgz|bz2|xz|whl|exe|dll|so|dylib|bin|woff2?|ttf|otf|eot|mp[34]|mov|lock)$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i
const GENERIC = new Set(["src", "test", "tests", "py", "md", "js", "ts", "tsx", "json", "toml", "yaml", "yml", "init", "index", "lib", "main", "util", "utils", "doc", "docs", "github", "file"])

function pathWords(p) {
  return p.replace(/[/_.\-]+/g, " ")
}

const ROOT_GENERIC = new Set(["readme.md", "readme.rst", "pyproject.toml", "setup.py", "setup.cfg", "package.json", "changelog.md", "contributing.md", "license"])

function headOf(filePath, text) {
  const names = []
  if (/\.pyi?$/.test(filePath)) {
    for (const m of text.matchAll(/^[ \t]*(?:async[ \t]+)?(?:def|class)[ \t]+(\w+)/gm)) {
      if (!m[1].startsWith("__")) names.push(m[1])
      if (names.length >= 40) break
    }
  } else if (/\.(md|mdx|rst)$/i.test(filePath)) {
    for (const m of text.matchAll(/^#{1,4}[ \t]+(.+)$/gm)) {
      names.push(m[1].trim())
      if (names.length >= 30) break
    }
  } else if (/\.(m|c)?(j|t)sx?$/.test(filePath)) {
    for (const m of text.matchAll(/\b(?:function|class|interface|type|const)[ \t]+([A-Za-z_$][\w$]*)/g)) {
      names.push(m[1])
      if (names.length >= 40) break
    }
  }
  const lead = text.slice(0, 4000).replace(/\s+/g, " ").trim().slice(0, HEAD_CHARS)
  return names.length ? `${names.join(" ")}\n${lead}` : lead
}

export async function ensureFileIndex(roots, owner, name, { embedTimeoutMs = 0 } = {}) {
  const repoDir = repoDirFor(roots, owner, name)
  let listing
  try {
    listing = await git(repoDir, ["ls-files", "-s"])
  } catch {
    return null
  }
  const head = (await git(repoDir, ["rev-parse", "HEAD"], 5_000).catch(() => "")).trim()
  const file = path.join(memoryDir(roots, owner, name), "file-index.json")
  const prev = await readJsonFile(file, null)
  if (prev && prev.version === FILE_INDEX_VERSION && prev.head === head && (prev.vectors === prev.files.length || !getEmbedder(roots).ready)) {
    return prev
  }
  const prevByPath = new Map(prev && prev.version === FILE_INDEX_VERSION ? prev.files.map((f) => [f.path, f]) : [])
  const rows = []
  for (const line of listing.split(/\r?\n/)) {
    const tab = line.indexOf("\t")
    if (tab < 0) continue
    const meta = line.slice(0, tab).split(" ")
    const p = line.slice(tab + 1)
    if (SKIP.test(p)) continue
    rows.push({ path: p, blob: meta[1] })
    if (rows.length >= MAX_INDEX_FILES) break
  }
  const files = []
  for (const r of rows) {
    const old = prevByPath.get(r.path)
    if (old && old.blob === r.blob) {
      files.push(old)
      continue
    }
    let text = ""
    try {
      const full = path.join(repoDir, r.path)
      const stat = await fs.stat(full)
      if (stat.size <= MAX_HEAD_BYTES) {
        const raw = await fs.readFile(full, "utf8")
        if (!raw.includes("\u0000")) text = headOf(r.path, raw)
      }
    } catch {
      text = ""
    }
    files.push({ path: r.path, blob: r.blob, text: `${pathWords(r.path)}\n${text}`, vector: null })
  }
  const missing = files.filter((f) => !f.vector)
  if (missing.length) {
    const embed = embedTimeoutMs > 0 ? await waitForEmbedder(roots, embedTimeoutMs) : getEmbedder(roots).fn
    if (embed) {
      try {
        for (let i = 0; i < missing.length; i += 32) {
          const batch = missing.slice(i, i + 32)
          const vecs = await embed(batch.map((f) => `${f.path}: ${f.text.slice(0, 400)}`))
          batch.forEach((f, j) => (f.vector = vecs[j]))
        }
      } catch {
        // keyword ranking still works without vectors
      }
    }
  }
  const index = {
    version: FILE_INDEX_VERSION,
    repo: `${owner}/${name}`,
    head,
    model: files.some((f) => f.vector) ? EMBED_MODEL : null,
    vectors: files.filter((f) => f.vector).length,
    builtAt: new Date().toISOString(),
    files,
  }
  await writeFileAtomic(file, JSON.stringify(index))
  return index
}

export async function issueContext(roots, owner, name, number, fetchIssue) {
  const slug = repoSlug(owner, name)
  const cacheFile = path.join(memoryDir(roots, owner, name), "issues", `${number}.json`)
  const cached = await readJsonFile(cacheFile, null)
  if (cached && cached.fetchedAt) return { ...cached, source: "cache" }
  let title = cached?.title ?? null
  let labels = Array.isArray(cached?.labels) ? cached.labels : []
  let source = cached?.title ? "tracked" : "none"
  const list = await readJsonFile(path.join(roots.pipelineRoot, "issues", `${slug}.json`), null)
  const hit = (list?.issues ?? []).find((i) => Number(i.number) === Number(number))
  if (hit && !title) {
    title = hit.title ?? null
    labels = Array.isArray(hit.labels) ? hit.labels : []
    source = "issue-list"
  }
  if (!title) {
    const queued = await readJsonFile(path.join(roots.pipelineRoot, "queue", `${slug}__${number}.json`), null)
    if (queued?.issueTitle) {
      title = queued.issueTitle
      source = "queue"
    }
  }
  if (fetchIssue) {
    try {
      const gh = await fetchIssue(owner, name, number)
      if (gh && typeof gh.title === "string") {
        const record = {
          ...(cached ?? {}),
          number: Number(number),
          title: gh.title,
          body: typeof gh.body === "string" ? gh.body.slice(0, 20_000) : "",
          labels: (gh.labels ?? []).map((l) => (typeof l === "string" ? l : l?.name)).filter(Boolean),
          fetchedAt: new Date().toISOString(),
        }
        await writeFileAtomic(cacheFile, JSON.stringify(record, null, 2) + "\n")
        return { ...record, source: "github" }
      }
    } catch {
      // fall back to the cached title
    }
  }
  return { number: Number(number), title, body: cached?.body ?? "", labels, source }
}

function mentions(text, paths) {
  const out = new Map()
  const cands = new Set()
  for (const m of text.matchAll(/`([^`\n]{2,120})`/g)) cands.add(m[1].trim())
  for (const m of text.matchAll(/[\w.\-]*[\w\-]\/[\w./\-]+|[\w\-]+\.(?:py|pyi|md|rst|toml|cfg|ini|ts|tsx|js|jsx|mjs|json|ya?ml|txt|sh)\b/g)) cands.add(m[0])
  const byBase = new Map()
  for (const p of paths) {
    const base = p.split("/").pop().toLowerCase()
    if (!byBase.has(base)) byBase.set(base, [])
    byBase.get(base).push(p)
  }
  for (const raw of cands) {
    const c = raw.replace(/^\.\//, "").replace(/\\/g, "/").toLowerCase()
    if (!c.includes("/") && !c.includes(".")) continue
    if (c.includes("/")) {
      for (const p of paths) if (p.toLowerCase().endsWith(c)) out.set(p, raw)
    } else {
      for (const p of byBase.get(c) ?? []) out.set(p, raw)
    }
  }
  return out
}

function round(x) {
  return Math.round(x * 1000) / 1000
}

function addReason(map, p, reason) {
  const list = map.get(p) ?? []
  if (!list.includes(reason)) list.push(reason)
  map.set(p, list)
}

export async function rankIssueFiles(roots, owner, name, number, { fetchIssue, limit = 15, embedTimeoutMs = 20_000, text } = {}) {
  const issue = await issueContext(roots, owner, name, number, fetchIssue)
  if (text) {
    issue.body = [issue.body, text].filter(Boolean).join("\n")
    if (!issue.title) issue.title = text.split("\n")[0].slice(0, 200)
  }
  const graph = await ensureGraph(roots, owner, name).catch(() => null)
  const fileIndex = await ensureFileIndex(roots, owner, name, { embedTimeoutMs })
  const base = {
    repo: `${owner}/${name}`,
    issue: { number: issue.number, title: issue.title, labels: issue.labels, source: issue.source, hasBody: Boolean(issue.body) },
    head: graph?.head ?? null,
  }
  if (!fileIndex || !issue.title) {
    return {
      ...base,
      semantic: false,
      reason: !fileIndex ? "repo is not cloned" : "issue text not found",
      model: null,
      files: [],
      edges: [],
    }
  }
  const query = [issue.title, issue.labels.join(" "), issue.body].filter(Boolean).join("\n").slice(0, 4000)
  const qTokens = new Set(tokenize(query))
  const repoTokens = new Set(tokenize(`${owner} ${name}`))
  const docs = fileIndex.files
  const bm = bm25Scores(docs, query)
  const bmMax = Math.max(0, ...bm)

  let qVec = null
  if (fileIndex.vectors > 0) {
    const embed = await waitForEmbedder(roots, embedTimeoutMs)
    if (embed) {
      try {
        qVec = (await embed([`${issue.title}\n${issue.body ?? ""}`.slice(0, 1500)]))[0]
      } catch {
        qVec = null
      }
    }
  }
  const cos = docs.map((d) => (qVec && d.vector ? cosine(qVec, d.vector) : null))
  const cosVals = cos.filter((c) => c !== null).sort((a, b) => a - b)
  const cosMid = cosVals.length ? cosVals[Math.floor(cosVals.length * 0.5)] : 0
  const cosMax = cosVals.length ? cosVals[cosVals.length - 1] : 1

  const scores = new Map()
  const reasons = new Map()
  docs.forEach((d, i) => {
    const bmN = bmMax > 0 ? bm[i] / bmMax : 0
    const cAdj = cos[i] === null || cosMax <= cosMid ? 0 : Math.max(0, (cos[i] - cosMid) / (cosMax - cosMid))
    const text = qVec ? 0.45 * bmN + 0.55 * cAdj : bmN
    const pathHits = [...new Set(tokenize(pathWords(d.path)))].filter((t) => qTokens.has(t) && !GENERIC.has(t) && !repoTokens.has(t))
    scores.set(d.path, text + Math.min(0.45, 0.15 * pathHits.length))
    if (pathHits.length) addReason(reasons, d.path, `path matches ${pathHits.slice(0, 3).map((t) => `'${t}'`).join(", ")}`)
    if (cos[i] !== null && cAdj >= 0.6) addReason(reasons, d.path, `semantic match ${cos[i].toFixed(2)}`)
    if (bmN >= 0.5 && !pathHits.length) addReason(reasons, d.path, "content matches the issue text")
  })

  const allPaths = docs.map((d) => d.path)
  const mentioned = mentions(`${issue.title}\n${issue.body ?? ""}`, allPaths)
  const perRaw = new Map()
  for (const raw of mentioned.values()) perRaw.set(raw, (perRaw.get(raw) ?? 0) + 1)
  for (const [p, raw] of mentioned) {
    const exact = p.toLowerCase() === raw.replace(/^\.\//, "").toLowerCase()
    const generic = ROOT_GENERIC.has(raw.toLowerCase())
    const share = (exact ? 1 : 1 / Math.sqrt(perRaw.get(raw))) * (generic ? 0.35 : 1)
    scores.set(p, (scores.get(p) ?? 0) + share)
    addReason(reasons, p, `mentioned in issue as '${raw}'`)
  }

  const headTokens = new Set(tokenize(`${issue.title} ${issue.labels.join(" ")}`))
  const symbols = new Set()
  const issueRaw = `${issue.title}\n${issue.body ?? ""}`
  for (const m of issueRaw.matchAll(/`([^`\n]{2,160})`/g)) {
    for (const id of m[1].matchAll(/[A-Za-z_][A-Za-z0-9_]{3,}/g)) symbols.add(id[0])
  }
  for (const m of issueRaw.matchAll(/\b(?:[a-z0-9]+_[a-z0-9_]+|[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*)\b/g)) symbols.add(m[0])
  for (const g of [...symbols]) if (GENERIC.has(g.toLowerCase()) || repoTokens.has(g.toLowerCase())) symbols.delete(g)
  if (symbols.size) {
    const definers = new Map()
    for (const d of docs) {
      const names = new Set((d.text.split("\n")[1] ?? "").split(" "))
      for (const sym of symbols) {
        if (!names.has(sym)) continue
        if (!definers.has(sym)) definers.set(sym, [])
        definers.get(sym).push(d.path)
      }
    }
    for (const [sym, paths] of definers) {
      if (paths.length > 12) continue
      for (const p of paths) {
        scores.set(p, scores.get(p) + 0.8 / Math.sqrt(paths.length))
        addReason(reasons, p, `defines '${sym}'`)
      }
    }
  }

  const wantsDocs = ["doc", "documentation", "explanation", "explenation", "explain", "readme", "undocument"].some((t) => headTokens.has(t))
  const wantsTests = ["test", "pytest", "fixture"].some((t) => qTokens.has(t))
  for (const p of allPaths) {
    const lower = p.toLowerCase()
    if (wantsDocs && /(^|\/)docs?\//.test(lower) && /\.(md|mdx|rst)$/.test(lower)) {
      scores.set(p, scores.get(p) + 0.35)
      addReason(reasons, p, "issue asks for documentation")
    }
    if (!wantsTests && /(^|\/)(fixtures?|testdata|__snapshots__)\//.test(lower)) scores.set(p, scores.get(p) * 0.4)
    else if (!wantsTests && /(^|\/)tests?\//.test(lower)) scores.set(p, scores.get(p) * 0.85)
  }

  const repoMap = await readRepoMap(roots, owner, name)
  for (const f of repoMap?.importantFiles ?? []) {
    if (!f?.path || !scores.has(f.path)) continue
    const overlap = tokenize(`${f.role ?? ""} ${f.snippet ?? ""}`).filter((t) => qTokens.has(t) && !GENERIC.has(t))
    const uniq = [...new Set(overlap)]
    if (uniq.length) {
      scores.set(f.path, scores.get(f.path) + Math.min(0.3, 0.1 * uniq.length))
      addReason(reasons, f.path, `repo map: ${String(f.role ?? "").slice(0, 80)}`)
    }
  }

  const entries = await readEntries(roots, owner, name)
  if (entries.length) {
    const index = await ensureIndex(roots, owner, name, entries, repoMap, { embedTimeoutMs })
    const found = await searchIndex(roots, index, query, { k: 10, embedTimeoutMs, kinds: ["change"] })
    const byId = new Map(entries.map((e) => [e.id, e]))
    for (const r of found.results) {
      const e = byId.get(r.ref)
      const strong = r.cosine !== null ? r.cosine >= 0.45 : r.bm25 >= 2
      if (!e || !strong) continue
      for (const f of e.files) {
        if (!scores.has(f.path)) continue
        scores.set(f.path, scores.get(f.path) + 0.6 * r.score)
        addReason(reasons, f.path, `touched by past change ${e.issue?.ref ?? e.taskId} (${e.status.replace("-", " ")})`)
      }
    }
  }

  const seeds = [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).filter(([, s]) => s > 0)
  const boost = new Map()
  const flip = {
    imports: (s) => `imported by ${s}`,
    "imported-by": (s) => `imports ${s}`,
    "links-to": (s) => `linked from ${s}`,
    "linked-from": (s) => `links to ${s}`,
  }
  for (const [seed, seedScore] of seeds) {
    for (const nb of neighborsOf(graph, seed, 10)) {
      if (!scores.has(nb.path)) continue
      boost.set(nb.path, (boost.get(nb.path) ?? 0) + 0.3 * seedScore * Math.min(1, nb.score / 1.5))
      for (const t of nb.types) {
        if (t === "co-change") addReason(reasons, nb.path, `changed together with ${seed} ${nb.cochangeCount} times`)
        else addReason(reasons, nb.path, flip[t](seed))
      }
    }
  }
  for (const [p, b] of boost) scores.set(p, scores.get(p) + b)

  const perBase = new Map()
  const top = [...scores.entries()]
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1])
    .filter(([p]) => {
      const base = p.split("/").pop()
      const n = perBase.get(base) ?? 0
      perBase.set(base, n + 1)
      return n < 3
    })
    .slice(0, limit)
  const max = top[0]?.[1] || 1
  const keep = new Set(top.map(([p]) => p))
  const files = top.map(([p, s]) => ({
    path: p,
    score: round(s / max),
    reasons: (reasons.get(p) ?? ["weak text match"]).slice(0, 5),
  }))
  const edges = []
  for (const e of graph?.edges ?? []) {
    if (keep.has(e.from) && keep.has(e.to)) edges.push({ from: e.from, to: e.to, kind: e.type, weight: 1 })
  }
  for (const e of graph?.cochange ?? []) {
    if (keep.has(e.a) && keep.has(e.b)) edges.push({ from: e.a, to: e.b, kind: "cochange", weight: e.n })
  }
  return {
    ...base,
    semantic: Boolean(qVec),
    reason: qVec ? null : fileIndex.vectors ? "embedding model unavailable" : "no file vectors yet",
    model: qVec ? EMBED_MODEL : null,
    files,
    edges,
  }
}

export async function graphView(roots, owner, name, { limit = 300 } = {}) {
  const graph = await ensureGraph(roots, owner, name).catch(() => null)
  if (!graph) return { repo: `${owner}/${name}`, head: null, totalFiles: 0, nodes: [], edges: [] }
  let ranked = graphFiles(graph)
  if (limit > 0) ranked = ranked.slice(0, Math.max(1, Math.min(limit, 2000)))
  else {
    const seen = new Set(ranked.map((f) => f.path))
    for (const p of Object.keys(graph.lines ?? {})) {
      if (!seen.has(p)) ranked.push({ path: p, degree: 0, churn: graph.churn?.[p] ?? 0 })
    }
  }
  const keep = new Set(ranked.map((f) => f.path))
  const nodes = ranked.map((f) => ({
    path: f.path,
    dir: path.posix.dirname(f.path),
    lines: graph.lines?.[f.path] ?? null,
    degree: f.degree,
    churn: f.churn,
  }))
  const edges = []
  for (const e of graph.edges) {
    if (keep.has(e.from) && keep.has(e.to)) edges.push({ from: e.from, to: e.to, kind: e.type, weight: 1 })
  }
  for (const e of graph.cochange) {
    if (keep.has(e.a) && keep.has(e.b)) edges.push({ from: e.a, to: e.b, kind: "cochange", weight: e.n })
  }
  return { repo: `${owner}/${name}`, head: graph.head, totalFiles: graph.fileCount, nodes, edges }
}
