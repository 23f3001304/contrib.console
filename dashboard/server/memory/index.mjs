import path from "node:path"
import { promises as fs } from "node:fs"
import {
  knownRepos,
  memoryDir,
  normalizeRepoPath,
  parseTaskId,
  readEntries,
  readJsonFile,
  readRepoMap,
  recordReviewEntry,
  repoSlug,
  scanReviewPairs,
  upsertReviews,
  withLock,
  writeFileAtomic,
} from "./store.mjs"
import { ensureGraph, git, graphFiles, neighborsOf, repoDirFor } from "./graph.mjs"
import { ensureIndex, searchIndex, semanticStatus, getEmbedder } from "./search.mjs"
import { ensureFileIndex, graphView, issueContext, rankIssueFiles } from "./files.mjs"
import { NOTE_KINDS, addNote, deleteNote, noteIssue, readNotes, updateNote } from "./notes.mjs"
import { tokenize } from "./search.mjs"

export { parseTaskId, semanticStatus, graphView, rankIssueFiles, readNotes, NOTE_KINDS }

const lastSync = new Map()
const SYNC_TTL_MS = 5_000

function short(text, max) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim()
  return s.length > max ? `${s.slice(0, max - 3).trimEnd()}...` : s
}

function day(iso) {
  return iso ? String(iso).slice(0, 10) : "unknown date"
}

function statusLabel(entry) {
  if (entry.status === "approved") return "approved"
  if (entry.status === "changes-requested") return "changes requested"
  return "awaiting review"
}

export function hotFiles(entries, graph, limit = 10) {
  const mem = new Map()
  for (const e of entries) for (const f of e.files) mem.set(f.path, (mem.get(f.path) ?? 0) + 1)
  const churn = graph?.churn ?? {}
  const paths = new Set([...mem.keys(), ...Object.keys(churn)])
  return [...paths]
    .map((p) => ({ path: p, changes: mem.get(p) ?? 0, commits: churn[p] ?? 0 }))
    .map((h) => ({ ...h, score: h.changes * 5 + h.commits }))
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, limit)
}

function lessonsFrom(entries) {
  const out = []
  for (const e of entries) {
    for (const d of e.decisions ?? []) {
      if (d.decision === "changes" && d.comments) {
        out.push({ entry: e, comments: d.comments, at: d.respondedAt })
      }
    }
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)))
}

function noteLine(n) {
  const files = n.files?.length ? ` (${n.files.map((f) => `\`${f}\``).join(", ")})` : ""
  return `- **${n.kind}**${files}: ${short(n.text, 600)} _(${n.author}, ${day(n.updatedAt ?? n.at)})_`
}

function renderMemoryMd(owner, name, entries, graph, repoMap, notes = []) {
  const lines = []
  lines.push(`# Project memory: ${owner}/${name}`, "")
  lines.push(
    "Written by contrib.console from reviewed changes and the clone. Do not edit by hand; it is rewritten on every memory sync.",
    "",
  )
  if (repoMap) {
    lines.push("## Project", "")
    if (repoMap.summary) lines.push(repoMap.summary, "")
    if (Array.isArray(repoMap.stack) && repoMap.stack.length) lines.push(`Stack: ${repoMap.stack.join(", ")}`, "")
    if (repoMap.architecture) lines.push(repoMap.architecture, "")
    const tips = Array.isArray(repoMap.contributionTips) ? repoMap.contributionTips : repoMap.contributionTips ? [repoMap.contributionTips] : []
    if (tips.length) {
      lines.push("Contribution tips:")
      for (const t of tips.slice(0, 8)) lines.push(`- ${short(t, 300)}`)
      lines.push("")
    }
  }
  const repoNotes = notes.filter((n) => n.scope === "repo")
  lines.push("## Notes", "")
  if (!repoNotes.length) lines.push("No repo notes yet. Add one on the Memory page or with `node scripts/memory.mjs note`.", "")
  for (const kind of ["constraint", "decision", "gotcha", "fact"]) {
    for (const n of repoNotes.filter((x) => x.kind === kind)) lines.push(noteLine(n))
  }
  if (repoNotes.length) lines.push("")
  const issueNotes = notes.filter((n) => n.scope !== "repo")
  if (issueNotes.length) {
    lines.push("## Issue notes", "")
    const byIssue = new Map()
    for (const n of issueNotes) {
      const k = noteIssue(n)
      if (!byIssue.has(k)) byIssue.set(k, [])
      byIssue.get(k).push(n)
    }
    for (const [k, list] of [...byIssue.entries()].sort((a, b) => b[0] - a[0])) {
      lines.push(`### #${k}`, "")
      for (const n of list.slice(0, 12)) lines.push(noteLine(n))
      lines.push("")
    }
  }
  const recent = entries.slice().sort((a, b) => String(b.reviewedAt).localeCompare(String(a.reviewedAt)))
  lines.push("## Recent changes", "")
  if (!recent.length) lines.push("No reviewed changes yet.", "")
  for (const e of recent.slice(0, 20)) {
    lines.push(`### ${day(e.reviewedAt)} ${e.issue?.ref ?? e.taskId}, review ${e.index}: ${statusLabel(e)}`, "")
    if (e.issue?.title) lines.push(`Issue: ${e.issue.title}`, "")
    lines.push(`Branch \`${e.branch ?? "?"}\`, commit \`${String(e.sha ?? "").slice(0, 10)}\`, ${e.linesChanged} lines${e.isFinal ? ", final commit" : ""}.`, "")
    if (e.explanation) lines.push(e.explanation, "")
    for (const f of e.files) lines.push(`- \`${f.path}\` (+${f.additions}/-${f.deletions}): ${short(f.summary, 400)}`)
    if (e.files.length) lines.push("")
    if (e.comments) lines.push(`Reviewer: "${short(e.comments, 600)}"`, "")
  }
  const lessons = lessonsFrom(entries)
  lines.push("## Lessons from review feedback", "")
  if (!lessons.length) lines.push("No changes have been requested yet.", "")
  for (const l of lessons.slice(0, 20)) {
    const files = l.entry.files.map((f) => `\`${f.path}\``).join(", ")
    lines.push(`- ${day(l.at)} on ${l.entry.issue?.ref ?? l.entry.taskId} (${files}): "${short(l.comments, 500)}"`)
  }
  if (lessons.length) lines.push("")
  const hot = hotFiles(entries, graph, 12)
  lines.push("## Hot files", "")
  if (!hot.length) lines.push("No history yet.", "")
  else {
    lines.push("| File | Reviewed changes | Commits in recent history |", "| --- | --- | --- |")
    for (const h of hot) lines.push(`| \`${h.path}\` | ${h.changes} | ${h.commits} |`)
    lines.push("")
  }
  lines.push("## File graph", "")
  if (graph) {
    lines.push(
      `HEAD \`${String(graph.head).slice(0, 10)}\`: ${graph.fileCount} tracked files, ${graph.stats.importEdges} import edges, ${graph.stats.linkEdges} doc links, ${graph.stats.cochangeEdges} co-change pairs from ${graph.commitsScanned} commits.`,
      "",
      `Query it with \`node scripts/memory.mjs context --repo ${owner}/${name} --files <path>\`.`,
      "",
    )
  } else {
    lines.push("The repo is not cloned yet, so there is no file graph.", "")
  }
  return lines.join("\n")
}

async function writeMemoryMd(roots, owner, name, entries, graph, repoMap) {
  const file = path.join(memoryDir(roots, owner, name), "MEMORY.md")
  const notes = await readNotes(roots, owner, name)
  const text = renderMemoryMd(owner, name, entries, graph, repoMap, notes)
  let prev = null
  try {
    prev = await fs.readFile(file, "utf8")
  } catch {
    prev = null
  }
  if (prev !== text) await writeFileAtomic(file, text)
}

export async function syncRepo(roots, owner, name, { pairs, embedTimeoutMs = 0, forceGraph = false } = {}) {
  return withLock(repoSlug(owner, name), async () => {
    let upserted = { added: 0, updated: 0 }
    if (pairs) upserted = await upsertReviews(roots, owner, name, pairs)
    const graph = await ensureGraph(roots, owner, name, { force: forceGraph }).catch(() => null)
    const entries = await readEntries(roots, owner, name)
    const repoMap = await readRepoMap(roots, owner, name)
    const index = await ensureIndex(roots, owner, name, entries, repoMap, { embedTimeoutMs })
    await writeMemoryMd(roots, owner, name, entries, graph, repoMap)
    const fileIndex = graph ? await ensureFileIndex(roots, owner, name, { embedTimeoutMs }).catch(() => null) : null
    lastSync.set(repoSlug(owner, name), Date.now())
    return {
      repo: `${owner}/${name}`,
      added: upserted.added,
      updated: upserted.updated,
      entries: entries.length,
      graph: graph
        ? { head: graph.head, files: graph.fileCount, ...graph.stats, buildMs: graph.buildMs }
        : null,
      index: { docs: index.docs.length, vectors: index.vectors, semantic: index.semantic },
      fileIndex: fileIndex ? { files: fileIndex.files.length, vectors: fileIndex.vectors } : null,
    }
  })
}

export async function syncMemory(roots, { owner, name, embedTimeoutMs = 0, forceGraph = false } = {}) {
  const scanned = await scanReviewPairs(roots)
  const targets = owner && name ? [{ owner, name }] : await knownRepos(roots)
  const results = []
  for (const t of targets) {
    const pairs = scanned.get(repoSlug(t.owner, t.name))?.pairs ?? []
    results.push(await syncRepo(roots, t.owner, t.name, { pairs, embedTimeoutMs, forceGraph }))
  }
  return { repos: results, ...semanticStatus(roots) }
}

async function syncIfStale(roots, owner, name) {
  const at = lastSync.get(repoSlug(owner, name)) ?? 0
  if (Date.now() - at < SYNC_TTL_MS) return
  await syncMemory(roots, { owner, name })
}

export async function recordReview({ pipelineRoot, reposRoot, taskId, reviewIndex }) {
  const roots = { pipelineRoot, reposRoot }
  const meta = parseTaskId(taskId)
  if (!meta) return null
  const result = await withLock(repoSlug(meta.owner, meta.name), () =>
    recordReviewEntry(roots, taskId, reviewIndex),
  )
  await syncRepo(roots, meta.owner, meta.name)
  return result
}

function stripEntry(e) {
  const { diff, ...rest } = e
  return { ...rest, diffChars: diff ? diff.length : 0 }
}

export async function getMemory(roots, owner, name) {
  await syncIfStale(roots, owner, name)
  getEmbedder(roots)
  const entries = await readEntries(roots, owner, name)
  const graph = await ensureGraph(roots, owner, name).catch(() => null)
  const index = await readJsonFile(path.join(memoryDir(roots, owner, name), "index.json"), null)
  const sorted = entries.slice().sort((a, b) => String(b.reviewedAt).localeCompare(String(a.reviewedAt)))
  return {
    repo: `${owner}/${name}`,
    entries: sorted.map(stripEntry),
    stats: {
      changes: entries.length,
      approved: entries.filter((e) => e.status === "approved").length,
      changesRequested: entries.filter((e) => e.status === "changes-requested").length,
      pending: entries.filter((e) => e.status !== "approved" && e.status !== "changes-requested").length,
      filesTouched: new Set(entries.flatMap((e) => e.files.map((f) => f.path))).size,
      notes: (await readNotes(roots, owner, name)).length,
      indexDocs: index?.docs?.length ?? 0,
      indexVectors: index?.vectors ?? 0,
    },
    graph: graph
      ? {
          head: graph.head,
          builtAt: graph.builtAt,
          buildMs: graph.buildMs,
          files: graph.fileCount,
          parsedFiles: graph.parsedFiles,
          truncated: graph.truncated,
          commitsScanned: graph.commitsScanned,
          ...graph.stats,
        }
      : null,
    hotFiles: hotFiles(entries, graph, 12),
    ...semanticStatus(roots),
  }
}

export async function searchMemory(roots, owner, name, query, { k = 8, embedTimeoutMs = 15_000 } = {}) {
  await syncIfStale(roots, owner, name)
  const entries = await readEntries(roots, owner, name)
  const repoMap = await readRepoMap(roots, owner, name)
  const index = await ensureIndex(roots, owner, name, entries, repoMap, { embedTimeoutMs })
  const found = await searchIndex(roots, index, query, { k, embedTimeoutMs })
  const byId = new Map(entries.map((e) => [e.id, e]))
  const notes = new Map((await readNotes(roots, owner, name)).map((n) => [n.id, n]))
  const mapFiles = new Map((repoMap?.importantFiles ?? []).map((f) => [f.path, f]))
  return {
    ...found,
    results: found.results.map((r) => ({
      ...r,
      note: r.kind === "note" ? notes.get(r.ref) : undefined,
      entry: r.kind === "change" && byId.has(r.ref) ? stripEntry(byId.get(r.ref)) : undefined,
      file:
        r.kind === "file" && mapFiles.has(r.ref)
          ? { path: r.ref, role: mapFiles.get(r.ref).role ?? "" }
          : undefined,
    })),
  }
}

export async function getNeighbors(roots, owner, name, filePath, { limit = 20 } = {}) {
  const graph = await ensureGraph(roots, owner, name).catch(() => null)
  const repoDir = repoDirFor(roots, owner, name)
  const p = normalizeRepoPath(filePath, repoDir)
  const entries = await readEntries(roots, owner, name)
  const touchedBy = entries
    .filter((e) => e.files.some((f) => f.path === p))
    .map((e) => ({ id: e.id, issueRef: e.issue?.ref ?? null, status: e.status, reviewedAt: e.reviewedAt }))
  const uses = []
  const usedBy = []
  for (const e of graph?.edges ?? []) {
    if (e.from === p && !uses.some((u) => u.path === e.to)) uses.push({ path: e.to, kind: e.type })
    else if (e.to === p && !usedBy.some((u) => u.path === e.from)) usedBy.push({ path: e.from, kind: e.type })
  }
  const together = []
  for (const e of graph?.cochange ?? []) {
    if (e.a === p) together.push({ path: e.b, count: e.n })
    else if (e.b === p) together.push({ path: e.a, count: e.n })
  }
  together.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
  const edits = (x) => graph?.churn?.[x] ?? 0
  uses.sort((a, b) => edits(b.path) - edits(a.path) || a.path.localeCompare(b.path))
  usedBy.sort((a, b) => edits(b.path) - edits(a.path) || a.path.localeCompare(b.path))
  let lastChanged = null
  let churn = graph?.churn?.[p] ?? 0
  if (graph && p) {
    const scanned = graph.commitsScanned || 500
    const [last, window, mine] = await Promise.all([
      git(repoDir, ["log", "-1", "--format=%cI", "--", p], 5_000).catch(() => ""),
      churn ? Promise.resolve("") : git(repoDir, ["log", `-n${scanned}`, "--no-merges", "--format=%H"], 8_000).catch(() => ""),
      churn ? Promise.resolve("") : git(repoDir, ["log", `-n${scanned}`, "--no-merges", "--format=%H", "--", p], 8_000).catch(() => ""),
    ])
    lastChanged = last.trim() || null
    if (!churn && window) {
      const inWindow = new Set(window.split("\n").filter(Boolean))
      churn = mine.split("\n").filter((h) => inWindow.has(h)).length
    }
  }
  churn = Math.max(churn, ...together.map((t) => t.count), 0)
  const repoMap = await readRepoMap(roots, owner, name)
  return {
    path: p,
    head: graph?.head ?? null,
    known: Boolean(graph),
    churn,
    commitsScanned: graph?.commitsScanned ?? 0,
    lines: graph?.lines?.[p] ?? null,
    role: (repoMap?.importantFiles ?? []).find((f) => f?.path === p)?.role ?? null,
    lastChanged,
    uses,
    usedBy,
    together,
    neighbors: neighborsOf(graph, p, limit),
    touchedBy,
  }
}

export async function listGraphFiles(roots, owner, name, { limit = 2000 } = {}) {
  const graph = await ensureGraph(roots, owner, name).catch(() => null)
  const entries = await readEntries(roots, owner, name)
  const files = graphFiles(graph)
  const seen = new Set(files.map((f) => f.path))
  for (const e of entries) {
    for (const f of e.files) {
      if (!seen.has(f.path)) {
        seen.add(f.path)
        files.push({ path: f.path, degree: 0, churn: graph?.churn?.[f.path] ?? 0 })
      }
    }
  }
  return { head: graph?.head ?? null, files: files.slice(0, limit), total: files.length }
}

const DONE = new Set(["approved", "pushed", "pr-open"])

async function exists(file) {
  try {
    await fs.access(file)
    return true
  } catch {
    return false
  }
}

async function listDirSafe(dir) {
  try {
    return await fs.readdir(dir)
  } catch {
    return []
  }
}

async function queueFor(roots, owner, name) {
  const all = []
  for (const f of await listDirSafe(path.join(roots.pipelineRoot, "queue"))) {
    if (!f.endsWith(".json")) continue
    const item = await readJsonFile(path.join(roots.pipelineRoot, "queue", f), null)
    if (item && item.taskId) all.push(item)
  }
  const active = all
    .filter((q) => !DONE.has(q.status))
    .sort((a, b) => String(a.selectedAt).localeCompare(String(b.selectedAt)))
  const mine = new Map()
  for (const q of all) {
    if (q.repo?.owner === owner && q.repo?.name === name) {
      const pos = active.findIndex((a) => a.taskId === q.taskId)
      mine.set(Number(q.issueNumber), {
        taskId: q.taskId,
        status: q.status,
        title: q.issueTitle || null,
        position: pos >= 0 ? pos + 1 : null,
        total: active.length,
        selectedAt: q.selectedAt,
      })
    }
  }
  return mine
}

function issueState(queue, changes, planned) {
  const latest = changes
    .slice()
    .sort((a, b) => String(b.reviewedAt).localeCompare(String(a.reviewedAt)))[0]
  if ((queue && DONE.has(queue.status)) || (latest && latest.status === "approved" && latest.isFinal)) return "done"
  if (queue?.status === "awaiting-review" || latest?.status === "pending") return "in review"
  if (queue?.status === "changes-requested" || latest?.status === "changes-requested") return "changes requested"
  if (queue && planned) return "planned"
  if (queue && (queue.status === "cloning" || queue.status === "in-progress")) return "in progress"
  if (queue) return "queued"
  return "tracked"
}

export async function listIssues(roots, owner, name) {
  const slug = repoSlug(owner, name)
  const queue = await queueFor(roots, owner, name)
  const entries = await readEntries(roots, owner, name)
  const notes = await readNotes(roots, owner, name)
  const numbers = new Set([...queue.keys()])
  for (const e of entries) if (e.issue?.number) numbers.add(Number(e.issue.number))
  for (const n of notes) if (noteIssue(n)) numbers.add(noteIssue(n))
  const cacheDir = path.join(memoryDir(roots, owner, name), "issues")
  for (const f of await listDirSafe(cacheDir)) {
    const m = f.match(/^(\d+)\.json$/)
    if (m) numbers.add(Number(m[1]))
  }
  const issueList = await readJsonFile(path.join(roots.pipelineRoot, "issues", `${slug}.json`), null)
  const listTitles = new Map((issueList?.issues ?? []).map((i) => [Number(i.number), i.title]))
  const out = []
  for (const num of numbers) {
    if (!Number.isInteger(num) || num <= 0) continue
    const cached = await readJsonFile(path.join(cacheDir, `${num}.json`), null)
    const changes = entries.filter((e) => Number(e.issue?.number) === num)
    const q = queue.get(num) ?? null
    const planned = await exists(path.join(roots.pipelineRoot, "plans", `${slug}__${num}.md`))
    const myNotes = notes.filter((n) => noteIssue(n) === num)
    const activity = [
      q?.selectedAt,
      cached?.trackedAt,
      cached?.fetchedAt,
      ...changes.map((c) => c.updatedAt),
      ...myNotes.map((n) => n.updatedAt ?? n.at),
    ]
      .filter(Boolean)
      .sort()
      .pop()
    out.push({
      number: num,
      title: cached?.title ?? q?.title ?? changes[0]?.issue?.title ?? listTitles.get(num) ?? null,
      url: `https://github.com/${owner}/${name}/issues/${num}`,
      state: issueState(q, changes, planned),
      queue: q ? { status: q.status, position: q.position, total: q.total } : null,
      notes: myNotes.length,
      changes: changes.length,
      updatedAt: activity ?? null,
    })
  }
  return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || b.number - a.number)
}

export async function trackIssue(roots, owner, name, number, fetchIssue) {
  const n = Number(number)
  if (!Number.isInteger(n) || n <= 0) throw new Error("issue must be a positive number")
  const file = path.join(memoryDir(roots, owner, name), "issues", `${n}.json`)
  const issue = await issueContext(roots, owner, name, n, fetchIssue)
  const cached = await readJsonFile(file, null)
  if (!cached) {
    await writeFileAtomic(
      file,
      JSON.stringify({ number: n, title: issue.title, body: issue.body ?? "", labels: issue.labels ?? [], trackedAt: new Date().toISOString() }, null, 2) + "\n",
    )
  } else if (!cached.trackedAt) {
    await writeFileAtomic(file, JSON.stringify({ ...cached, trackedAt: new Date().toISOString() }, null, 2) + "\n")
  }
  return (await listIssues(roots, owner, name)).find((i) => i.number === n) ?? null
}

function matchedTerms(query, text) {
  const q = new Set(tokenize(query))
  const out = []
  for (const t of new Set(tokenize(text))) if (q.has(t) && t.length > 2) out.push(t)
  return out.slice(0, 6)
}

export async function getIssueScope(roots, owner, name, number, { fetchIssue, embedTimeoutMs = 15_000 } = {}) {
  const n = Number(number)
  const issue = await issueContext(roots, owner, name, n, fetchIssue)
  const list = await listIssues(roots, owner, name)
  const meta = list.find((i) => i.number === n)
  const slug = repoSlug(owner, name)
  const entries = await readEntries(roots, owner, name)
  const notes = await readNotes(roots, owner, name)
  const repoMap = await readRepoMap(roots, owner, name)
  const own = entries.filter((e) => Number(e.issue?.number) === n)
  const ownNotes = notes.filter((x) => noteIssue(x) === n)
  const query = [issue.title, (issue.body ?? "").slice(0, 2000)].filter(Boolean).join("\n")
  let related = []
  let search = { semantic: false, reason: "no issue text", model: null }
  if (query) {
    const index = await ensureIndex(roots, owner, name, entries, repoMap, { embedTimeoutMs })
    const found = await searchIndex(roots, index, query, { k: 20, embedTimeoutMs, kinds: ["change", "note"] })
    search = { semantic: found.semantic, reason: found.reason, model: found.model }
    const docText = new Map(index.docs.map((d) => [d.id, d.text]))
    const byEntry = new Map(entries.map((e) => [e.id, e]))
    const byNote = new Map(notes.map((x) => [x.id, x]))
    related = found.results
      .filter((r) => (r.kind === "change" ? !own.some((e) => e.id === r.ref) : !ownNotes.some((x) => x.id === r.ref)))
      .filter((r) => r.score >= 0.15)
      .slice(0, 8)
      .map((r) => {
        const terms = matchedTerms(query, docText.get(r.id) ?? "")
        const why = []
        if (r.cosine !== null && r.cosine >= 0.3) why.push(`similar meaning (${r.cosine.toFixed(2)})`)
        if (terms.length) why.push(`shares ${terms.map((t) => `'${t}'`).join(", ")}`)
        return {
          kind: r.kind,
          id: r.ref,
          score: r.score,
          cosine: r.cosine,
          why,
          entry: r.kind === "change" && byEntry.has(r.ref) ? stripEntry(byEntry.get(r.ref)) : undefined,
          note: r.kind === "note" ? byNote.get(r.ref) : undefined,
        }
      })
  }
  return {
    repo: `${owner}/${name}`,
    issue: {
      number: n,
      title: issue.title,
      url: `https://github.com/${owner}/${name}/issues/${n}`,
      labels: issue.labels ?? [],
      source: issue.source,
      hasBody: Boolean(issue.body),
      body: (issue.body ?? "").slice(0, 4000),
      state: meta?.state ?? "tracked",
      queue: meta?.queue ?? null,
      taskId: `${slug}__${n}`,
      plan: (await exists(path.join(roots.pipelineRoot, "plans", `${slug}__${n}.md`))) ? `pipeline/plans/${slug}__${n}.md` : null,
    },
    notes: ownNotes,
    changes: own
      .slice()
      .sort((a, b) => String(b.reviewedAt).localeCompare(String(a.reviewedAt)))
      .map(stripEntry),
    related,
    ...search,
  }
}

export async function createNote(roots, owner, name, input) {
  const note = await withLock(`notes:${repoSlug(owner, name)}`, () =>
    addNote(roots, owner, name, input, repoDirFor(roots, owner, name)),
  )
  await syncRepo(roots, owner, name).catch(() => undefined)
  return note
}

export async function editNote(roots, owner, name, id, patch) {
  const note = await withLock(`notes:${repoSlug(owner, name)}`, () =>
    updateNote(roots, owner, name, id, patch, repoDirFor(roots, owner, name)),
  )
  await syncRepo(roots, owner, name).catch(() => undefined)
  return note
}

export async function removeNote(roots, owner, name, id) {
  const note = await withLock(`notes:${repoSlug(owner, name)}`, () => deleteNote(roots, owner, name, id))
  await syncRepo(roots, owner, name).catch(() => undefined)
  return note
}

export async function listNotes(roots, owner, name, { issue } = {}) {
  const notes = await readNotes(roots, owner, name)
  if (issue === undefined || issue === null) return notes
  if (issue === "repo") return notes.filter((n) => n.scope === "repo")
  return notes.filter((n) => noteIssue(n) === Number(issue))
}

export async function writeIssueContext(roots, owner, name, number) {
  const brief = await buildContextBrief(roots, owner, name, { issue: Number(number), embedTimeoutMs: 15_000 })
  const rel = path.join("memory", repoSlug(owner, name), "context", `${Number(number)}.md`)
  await writeFileAtomic(path.join(roots.pipelineRoot, rel), brief + "\n")
  return `pipeline/${rel.replace(/\\/g, "/")}`
}

export async function buildContextBrief(
  roots,
  owner,
  name,
  { files = [], query = "", k = 8, issue = null, embedTimeoutMs = 60_000 } = {},
) {
  const repoDir = repoDirFor(roots, owner, name)
  const entries = await readEntries(roots, owner, name)
  const notes = await readNotes(roots, owner, name)
  const repoMap = await readRepoMap(roots, owner, name)
  const graph = await ensureGraph(roots, owner, name).catch(() => null)
  const index = await ensureIndex(roots, owner, name, entries, repoMap, { embedTimeoutMs })
  const issueNum = issue ? Number(issue) : null
  const issueInfo = issueNum ? await issueContext(roots, owner, name, issueNum) : null
  let given = [...new Set(files.map((f) => normalizeRepoPath(f, repoDir)).filter(Boolean))].slice(0, 6)
  let likely = []
  if (issueNum) {
    const ranked = await rankIssueFiles(roots, owner, name, issueNum, { limit: 8, embedTimeoutMs }).catch(() => null)
    likely = ranked?.files ?? []
    if (!given.length) given = likely.slice(0, 3).map((f) => f.path)
  }
  const issueText = issueInfo ? [issueInfo.title, (issueInfo.body ?? "").slice(0, 1500)].filter(Boolean).join(" ") : ""
  const searchText = [query, issueText, ...given].filter(Boolean).join(" ")
  const found = searchText
    ? await searchIndex(roots, index, searchText, { k: 50, embedTimeoutMs })
    : { results: [], semantic: false, reason: "no query" }
  const score = new Map()
  for (const r of found.results) score.set(r.ref, r.score)

  const neighbourSet = new Map()
  for (const g of given) for (const n of neighborsOf(graph, g, 15)) neighbourSet.set(n.path, n)
  const ranked = entries
    .map((e) => {
      const paths = e.files.map((f) => f.path)
      const direct = paths.filter((p) => given.includes(p))
      const near = paths.filter((p) => neighbourSet.has(p))
      const sameIssue = issueNum && Number(e.issue?.number) === issueNum ? 2 : 0
      const s = (score.get(e.id) ?? 0) + direct.length * 1.0 + near.length * 0.4 + sameIssue
      return { e, s, direct, near }
    })
    .filter((x) => x.s > 0 || (!searchText && !given.length))
    .sort((a, b) => b.s - a.s || String(b.e.reviewedAt).localeCompare(String(a.e.reviewedAt)))
    .slice(0, Math.max(1, Math.min(k, issueNum ? 6 : 10)))

  const L = []
  const mode = found.semantic
    ? `semantic + keyword (${found.model ?? "local model"})`
    : `keyword only${found.reason && found.reason !== "no query" ? ` (${found.reason})` : ""}`
  L.push(`# Memory brief: ${owner}/${name}${issueNum ? ` #${issueNum}` : ""}`)
  if (issueInfo) L.push(`Issue: ${issueInfo.title ? short(issueInfo.title, 200) : "(title not cached)"}`)
  L.push(
    `${entries.length} remembered change(s), ${notes.length} note(s)${graph ? `, graph at HEAD ${String(graph.head).slice(0, 7)} (${graph.fileCount} files)` : ", no clone graph"}. Search: ${searchText ? mode : "none (no query or files)"}.`,
  )
  if (query) L.push(`Query: "${short(query, 120)}"`)
  if (given.length) L.push(`Files: ${given.join(", ")}`)
  if (repoMap?.summary) L.push(`Project: ${short(repoMap.summary, 220)}`)
  L.push("")

  const issueNotes = issueNum ? notes.filter((n) => noteIssue(n) === issueNum) : []
  if (issueNum) {
    L.push(`## Notes for #${issueNum} (follow these)`)
    if (!issueNotes.length) L.push("None yet.")
    for (const n of issueNotes.slice(0, 10)) {
      L.push(`- [${n.kind}, ${n.author}] ${short(n.text, 320)}${n.files?.length ? ` (files: ${n.files.join(", ")})` : ""}`)
    }
    L.push("")
  }
  const repoNotes = notes.filter((n) => n.scope === "repo")
  const strong = repoNotes.filter((n) => n.kind !== "fact")
  const facts = repoNotes
    .filter((n) => n.kind === "fact")
    .sort((a, b) => (score.get(b.id) ?? 0) - (score.get(a.id) ?? 0))
  const pickedRepo = [...strong, ...facts].slice(0, 10)
  L.push("## Repo notes (constraints, decisions, gotchas first)")
  if (!pickedRepo.length) L.push("None yet.")
  for (const n of pickedRepo) {
    L.push(`- [${n.kind}, ${n.author}] ${short(n.text, 280)}${n.files?.length ? ` (files: ${n.files.join(", ")})` : ""}`)
  }
  L.push("")

  if (likely.length) {
    L.push(`## Likely files for #${issueNum}`)
    for (const f of likely) L.push(`- ${f.path} (${f.score.toFixed(2)}): ${f.reasons.slice(0, 2).join("; ")}`)
    L.push("")
  }

  L.push("## Past changes relevant here")
  if (!ranked.length) L.push("Nothing remembered touches these files or matches the query.")
  for (const [i, { e, s, direct, near }] of ranked.entries()) {
    const why = [
      issueNum && Number(e.issue?.number) === issueNum ? "same issue" : "",
      direct.length ? `touches ${direct.join(", ")}` : "",
      near.length ? `near ${near.slice(0, 2).join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("; ")
    L.push(`${i + 1}. ${e.issue?.ref ?? e.taskId} review ${e.index} [${statusLabel(e).toUpperCase()}] ${day(e.reviewedAt)}, score ${s.toFixed(2)}${why ? `, ${why}` : ""}`)
    if (e.issue?.title) L.push(`   Issue: ${short(e.issue.title, 140)}`)
    L.push(`   What: ${short(e.explanation, 300)}`)
    for (const f of e.files.slice(0, 3)) L.push(`   - ${f.path} (+${f.additions}/-${f.deletions}): ${short(f.summary, 200)}`)
    if (e.files.length > 3) L.push(`   - and ${e.files.length - 3} more file(s)`)
    if (e.status === "changes-requested") L.push(`   Human asked for changes: "${short(e.comments || "(no comment)", 300)}"`)
    else if (e.status === "approved") L.push(`   Human approved${e.comments ? `: "${short(e.comments, 300)}"` : "."}`)
    else L.push("   Human has not decided yet.")
  }
  L.push("")

  const lessons = lessonsFrom(entries).slice(0, 6)
  L.push("## Lessons from requested changes (apply these)")
  if (!lessons.length) L.push("None recorded yet.")
  for (const l of lessons) {
    L.push(`- ${day(l.at)} ${l.entry.issue?.ref ?? l.entry.taskId} (${l.entry.files.map((f) => f.path).join(", ")}): "${short(l.comments, 260)}"`)
  }
  L.push("")

  if (given.length) {
    L.push("## File graph neighbours")
    if (!graph) L.push("No graph: the repo is not cloned.")
    for (const g of given.slice(0, issueNum ? 3 : 4)) {
      const ns = neighborsOf(graph, g, issueNum ? 6 : 8)
      const churn = graph?.churn?.[g] ?? 0
      L.push(`${g} (${churn} recent commits)${ns.length ? ":" : ": no imports, links or co-changes found"}`)
      for (const n of ns) {
        const extra = n.cochangeCount ? `, changed together in ${n.cochangeCount} commits` : ""
        L.push(`- ${n.path} [${n.types.join(", ")}${extra}]`)
      }
    }
    L.push("")
  }

  const mapFiles = (repoMap?.importantFiles ?? []).filter((f) => f && f.path)
  if (mapFiles.length && !issueNum) {
    const fileHits = found.results.filter((r) => r.kind === "file").slice(0, 5).map((r) => r.ref)
    const picks = (fileHits.length ? fileHits : mapFiles.slice(0, 5).map((f) => f.path)).filter((p) => !given.includes(p))
    if (picks.length) {
      L.push("## Related files from the repo map")
      for (const p of picks.slice(0, 5)) {
        const f = mapFiles.find((x) => x.path === p)
        if (f) L.push(`- ${f.path}: ${short(f.role, 160)}`)
      }
      L.push("")
    }
  }

  const hot = hotFiles(entries, graph, issueNum ? 5 : 8)
  if (hot.length) {
    L.push("## Hot files")
    for (const h of hot) L.push(`- ${h.path}: ${h.changes} reviewed change(s), ${h.commits} recent commit(s)`)
    L.push("")
  }
  L.push(`Full memory: pipeline/memory/${repoSlug(owner, name)}/MEMORY.md`)
  if (L.length > 150) return [...L.slice(0, 148), "(brief truncated at 150 lines)", L[L.length - 1]].join("\n")
  return L.join("\n")
}
