import path from "node:path"
import { promises as fs } from "node:fs"

export const DIFF_CAP = 20_000

export function repoSlug(owner, name) {
  return `${owner}__${name}`
}

export function parseTaskId(taskId) {
  const parts = String(taskId).split("__")
  if (parts.length < 3) return null
  const issueNumber = Number(parts[parts.length - 1])
  return {
    owner: parts[0],
    name: parts.slice(1, -1).join("__"),
    issueNumber: Number.isFinite(issueNumber) ? issueNumber : null,
  }
}

export function memoryDir(roots, owner, name) {
  return path.join(roots.pipelineRoot, "memory", repoSlug(owner, name))
}

export async function readJsonFile(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"))
  } catch (err) {
    if (err && (err.code === "ENOENT" || err instanceof SyntaxError)) return fallback
    throw err
  }
}

export async function writeFileAtomic(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, text, "utf8")
  try {
    await fs.rename(tmp, file)
  } catch (err) {
    await fs.rm(tmp, { force: true })
    throw err
  }
}

async function listDir(dir) {
  try {
    return await fs.readdir(dir)
  } catch (err) {
    if (err && err.code === "ENOENT") return []
    throw err
  }
}

const locks = new Map()

export function withLock(key, fn) {
  const prev = locks.get(key) ?? Promise.resolve()
  const run = prev.catch(() => undefined).then(fn)
  locks.set(
    key,
    run.catch(() => undefined),
  )
  return run
}

export async function readEntries(roots, owner, name) {
  const file = path.join(memoryDir(roots, owner, name), "changes.jsonl")
  let raw
  try {
    raw = await fs.readFile(file, "utf8")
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

async function writeEntries(roots, owner, name, entries) {
  const sorted = entries
    .slice()
    .sort((a, b) => String(a.reviewedAt).localeCompare(String(b.reviewedAt)))
  const text = sorted.map((e) => JSON.stringify(e)).join("\n") + (sorted.length ? "\n" : "")
  await writeFileAtomic(path.join(memoryDir(roots, owner, name), "changes.jsonl"), text)
}

function capDiff(diff) {
  const text = typeof diff === "string" ? diff : ""
  if (text.length <= DIFF_CAP) return { diff: text, diffTruncated: false }
  return { diff: text.slice(0, DIFF_CAP), diffTruncated: true }
}

async function issueTitleFor(roots, taskId) {
  const queued = await readJsonFile(path.join(roots.pipelineRoot, "queue", `${taskId}.json`), null)
  if (queued && typeof queued.issueTitle === "string") return queued.issueTitle
  return null
}

function buildEntry(review, response, issueTitle, previous) {
  const meta = parseTaskId(review.taskId) ?? { owner: "", name: "", issueNumber: null }
  const decision = response ? response.decision : null
  const comments = response ? String(response.comments ?? "").trim() : String(review.feedback ?? "").trim()
  const status =
    decision === "approve"
      ? "approved"
      : decision === "changes"
        ? "changes-requested"
        : review.status ?? "pending"
  const history = Array.isArray(previous?.decisions) ? previous.decisions.slice() : []
  if (response && !history.some((d) => d.decision === response.decision && d.respondedAt === response.respondedAt)) {
    history.push({ decision: response.decision, comments, respondedAt: response.respondedAt })
  }
  const { diff, diffTruncated } = capDiff(review.diff)
  return {
    id: `${review.taskId}#${review.index}`,
    taskId: review.taskId,
    index: review.index,
    repo: `${meta.owner}/${meta.name}`,
    issue: {
      ref: review.issueRef ?? `${meta.owner}/${meta.name}#${meta.issueNumber}`,
      number: meta.issueNumber,
      title: issueTitle ?? previous?.issue?.title ?? null,
    },
    sha: review.sha ?? null,
    branch: review.branch ?? null,
    explanation: review.explanation ?? "",
    files: (Array.isArray(review.files) ? review.files : []).map((f) => ({
      path: String(f.path ?? ""),
      additions: Number(f.additions ?? 0),
      deletions: Number(f.deletions ?? 0),
      summary: f.summary ?? "",
    })),
    linesChanged: Number(review.linesChanged ?? 0),
    isFinal: Boolean(review.isFinal),
    diff,
    diffTruncated,
    status,
    decision,
    comments,
    decisions: history,
    reviewedAt: review.createdAt ?? null,
    respondedAt: response?.respondedAt ?? null,
    recordedAt: previous?.recordedAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
}

function sameEntry(a, b) {
  if (!a || !b) return false
  return (
    a.sha === b.sha &&
    a.decision === b.decision &&
    a.comments === b.comments &&
    a.status === b.status &&
    a.explanation === b.explanation &&
    a.issue?.title === b.issue?.title &&
    a.diff === b.diff &&
    JSON.stringify(a.files) === JSON.stringify(b.files)
  )
}

async function readReviewPair(roots, taskId, index) {
  const review = await readJsonFile(
    path.join(roots.pipelineRoot, "reviews", taskId, `${index}.json`),
    null,
  )
  const response = await readJsonFile(
    path.join(roots.pipelineRoot, "responses", taskId, `${index}.json`),
    null,
  )
  return { review, response }
}

export async function upsertReviews(roots, owner, name, pairs) {
  const entries = await readEntries(roots, owner, name)
  const byId = new Map(entries.map((e) => [e.id, e]))
  let added = 0
  let updated = 0
  for (const { review, response } of pairs) {
    if (!review || !review.taskId || review.index === undefined) continue
    const id = `${review.taskId}#${review.index}`
    const previous = byId.get(id)
    const title = await issueTitleFor(roots, review.taskId)
    const next = buildEntry(review, response, title, previous)
    if (previous && sameEntry(previous, next)) continue
    if (previous) {
      next.recordedAt = previous.recordedAt
      updated++
    } else {
      added++
    }
    byId.set(id, next)
  }
  if (added || updated) await writeEntries(roots, owner, name, [...byId.values()])
  return { added, updated, total: byId.size }
}

export async function recordReviewEntry(roots, taskId, reviewIndex) {
  const meta = parseTaskId(taskId)
  if (!meta) throw new Error(`bad taskId ${taskId}`)
  const pair = await readReviewPair(roots, taskId, reviewIndex)
  if (!pair.review) return { owner: meta.owner, name: meta.name, added: 0, updated: 0, total: 0 }
  const result = await upsertReviews(roots, meta.owner, meta.name, [pair])
  return { owner: meta.owner, name: meta.name, ...result }
}

export async function scanReviewPairs(roots) {
  const reviewsRoot = path.join(roots.pipelineRoot, "reviews")
  const byRepo = new Map()
  for (const taskId of await listDir(reviewsRoot)) {
    const meta = parseTaskId(taskId)
    if (!meta) continue
    const key = repoSlug(meta.owner, meta.name)
    if (!byRepo.has(key)) byRepo.set(key, { owner: meta.owner, name: meta.name, pairs: [] })
    for (const fileName of await listDir(path.join(reviewsRoot, taskId))) {
      if (!fileName.endsWith(".json")) continue
      const index = fileName.slice(0, -5)
      const pair = await readReviewPair(roots, taskId, index)
      if (pair.review) byRepo.get(key).pairs.push(pair)
    }
  }
  return byRepo
}

export async function knownRepos(roots) {
  const out = new Map()
  const approved = await readJsonFile(path.join(roots.pipelineRoot, "repos.json"), [])
  if (Array.isArray(approved)) {
    for (const r of approved) {
      if (r && r.owner && r.name) out.set(repoSlug(r.owner, r.name), { owner: r.owner, name: r.name })
    }
  }
  for (const taskId of await listDir(path.join(roots.pipelineRoot, "reviews"))) {
    const meta = parseTaskId(taskId)
    if (meta) out.set(repoSlug(meta.owner, meta.name), { owner: meta.owner, name: meta.name })
  }
  for (const slug of await listDir(path.join(roots.pipelineRoot, "memory"))) {
    if (slug.startsWith(".")) continue
    const parts = slug.split("__")
    if (parts.length >= 2) {
      out.set(slug, { owner: parts[0], name: parts.slice(1).join("__") })
    }
  }
  return [...out.values()]
}

export async function readRepoMap(roots, owner, name) {
  return readJsonFile(path.join(roots.pipelineRoot, "repo-map", `${repoSlug(owner, name)}.json`), null)
}

export function normalizeRepoPath(p, repoDir) {
  let s = String(p ?? "").trim().replace(/\\/g, "/")
  if (!s) return ""
  if (repoDir) {
    const base = repoDir.replace(/\\/g, "/").replace(/\/+$/, "") + "/"
    if (s.toLowerCase().startsWith(base.toLowerCase())) s = s.slice(base.length)
  }
  return s.replace(/^\.\//, "").replace(/^\/+/, "")
}
