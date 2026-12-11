import path from "node:path"
import { execFile } from "node:child_process"
import { promises as fs } from "node:fs"
import { memoryDir, readJsonFile, repoSlug, writeFileAtomic } from "./store.mjs"

export const GRAPH_VERSION = 2
const MAX_PARSE_FILES = 4000
const MAX_FILE_BYTES = 256 * 1024
const LOG_COMMITS = 500
const MAX_FILES_PER_COMMIT = 30
const MAX_COCHANGE_PER_FILE = 20

const PY = /\.pyi?$/
const JS = /\.(m|c)?(j|t)sx?$/
const MD = /\.(md|mdx|markdown|rst)$/i
const BINARY = /\.(png|jpe?g|gif|ico|svg|webp|bmp|pdf|zip|gz|tgz|bz2|xz|whl|exe|dll|so|dylib|bin|woff2?|ttf|otf|eot|mp[34]|mov)$/i
const MAX_LINE_COUNT_FILES = 6000

export function repoDirFor(roots, owner, name) {
  return path.join(roots.reposRoot, repoSlug(owner, name))
}

export function git(cwd, args, timeout = 20_000) {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-C", cwd, "-c", "core.quotepath=off", ...args],
      { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    )
  })
}

export async function headOf(repoDir) {
  try {
    return (await git(repoDir, ["rev-parse", "HEAD"], 5_000)).trim()
  } catch {
    return null
  }
}

function pythonModuleIndex(files) {
  const modules = new Map()
  for (const f of files) {
    if (!f.endsWith(".py")) continue
    const noExt = f.slice(0, -3)
    const parts = noExt.split("/")
    if (parts[parts.length - 1] === "__init__") parts.pop()
    if (!parts.length) continue
    const candidates = [parts.join(".")]
    for (const root of ["src", "lib", "python"]) {
      if (parts[0] === root && parts.length > 1) candidates.push(parts.slice(1).join("."))
    }
    for (const c of candidates) if (!modules.has(c)) modules.set(c, f)
  }
  return modules
}

function packageOf(file) {
  const parts = file.slice(0, -3).split("/")
  parts.pop()
  return parts
}

function resolvePyRelative(file, dots, rest, files) {
  const pkg = packageOf(file)
  const up = dots - 1
  if (up > pkg.length) return null
  const base = pkg.slice(0, pkg.length - up)
  const target = [...base, ...(rest ? rest.split(".") : [])]
  const asFile = target.join("/") + ".py"
  if (files.has(asFile)) return asFile
  const asPkg = [...target, "__init__.py"].join("/")
  if (files.has(asPkg)) return asPkg
  return null
}

function pythonImports(file, text, modules, files) {
  const out = new Set()
  const add = (t) => {
    if (t && t !== file) out.add(t)
  }
  const fromRe = /^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n#]+)/gm
  let m
  while ((m = fromRe.exec(text))) {
    const dots = m[1].length
    const mod = m[2]
    const names = m[3]
      .replace(/[()]/g, " ")
      .split(",")
      .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
      .filter((s) => /^\w+$/.test(s))
    if (dots > 0) {
      let hit = false
      for (const n of names) {
        const sub = resolvePyRelative(file, dots, mod ? `${mod}.${n}` : n, files)
        if (sub) {
          add(sub)
          hit = true
        }
      }
      if (!hit) add(resolvePyRelative(file, dots, mod, files))
      continue
    }
    let hit = false
    for (const n of names) {
      const sub = modules.get(`${mod}.${n}`)
      if (sub) {
        add(sub)
        hit = true
      }
    }
    if (!hit) {
      const segs = mod.split(".")
      while (segs.length) {
        const t = modules.get(segs.join("."))
        if (t) {
          add(t)
          break
        }
        segs.pop()
      }
    }
  }
  const importRe = /^[ \t]*import[ \t]+([^\n#]+)/gm
  while ((m = importRe.exec(text))) {
    for (const piece of m[1].split(",")) {
      const mod = piece.trim().split(/\s+as\s+/)[0].trim()
      if (!/^[\w.]+$/.test(mod)) continue
      const segs = mod.split(".")
      while (segs.length) {
        const t = modules.get(segs.join("."))
        if (t) {
          add(t)
          break
        }
        segs.pop()
      }
    }
  }
  return out
}

const JS_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"]

function resolveJs(file, spec, files) {
  const dir = path.posix.dirname(file)
  const base = path.posix.normalize(path.posix.join(dir, spec))
  if (base.startsWith("..")) return null
  const stripped = base.replace(/\.(m|c)?js$/, "")
  const tries = [base]
  for (const ext of JS_EXTS) tries.push(stripped + ext, base + ext)
  for (const ext of JS_EXTS) tries.push(`${base}/index${ext}`)
  for (const t of tries) if (files.has(t)) return t
  return null
}

function jsImports(file, text, files) {
  const out = new Set()
  const re =
    /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"'\n]+)["']/g
  let m
  while ((m = re.exec(text))) {
    const t = resolveJs(file, m[1], files)
    if (t && t !== file) out.add(t)
  }
  return out
}

function resolveDocLink(file, target, files) {
  let t = target.split("#")[0].split("?")[0].trim()
  if (!t || /^[a-z]+:/i.test(t) || t.startsWith("//")) return null
  try {
    t = decodeURIComponent(t)
  } catch {
    // keep the raw target
  }
  const dir = path.posix.dirname(file)
  const base = t.startsWith("/") ? path.posix.normalize(t.slice(1)) : path.posix.normalize(path.posix.join(dir, t))
  if (base.startsWith("..")) return null
  const clean = base.replace(/\/+$/, "")
  const tries = [clean, `${clean}.md`, `${clean}/index.md`, `${clean}/_index.md`, `${clean}/README.md`]
  for (const x of tries) if (files.has(x)) return x
  return null
}

function markdownLinks(file, text, files) {
  const out = new Set()
  const add = (t) => {
    if (t && t !== file) out.add(t)
  }
  const linkRe = /\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g
  let m
  while ((m = linkRe.exec(text))) add(resolveDocLink(file, m[1], files))
  const refRe = /^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm
  while ((m = refRe.exec(text))) add(resolveDocLink(file, m[1], files))
  const hugoRe = /\{\{<\s*(?:rel)?ref\s+"([^"]+)"\s*>\}\}/g
  while ((m = hugoRe.exec(text))) add(resolveDocLink(file, m[1], files))
  return out
}

async function cochange(repoDir, files) {
  let raw = ""
  try {
    raw = await git(repoDir, [
      "log",
      `-n${LOG_COMMITS}`,
      "--no-merges",
      "--name-only",
      "--format=@@%H",
    ])
  } catch {
    return { pairs: new Map(), churn: new Map(), scanned: 0, skipped: 0 }
  }
  const pairs = new Map()
  const churn = new Map()
  let scanned = 0
  let skipped = 0
  for (const block of raw.split("@@").slice(1)) {
    const lines = block.split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean)
    const touched = [...new Set(lines.filter((l) => files.has(l)))]
    scanned++
    if (lines.length > MAX_FILES_PER_COMMIT) {
      skipped++
      continue
    }
    for (const f of touched) churn.set(f, (churn.get(f) ?? 0) + 1)
    touched.sort()
    for (let i = 0; i < touched.length; i++) {
      for (let j = i + 1; j < touched.length; j++) {
        const key = `${touched[i]}\n${touched[j]}`
        pairs.set(key, (pairs.get(key) ?? 0) + 1)
      }
    }
  }
  return { pairs, churn, scanned, skipped }
}

export async function buildGraph(roots, owner, name) {
  const started = Date.now()
  const repoDir = repoDirFor(roots, owner, name)
  const head = await headOf(repoDir)
  if (!head) return null
  const listed = (await git(repoDir, ["ls-files"])).split(/\r?\n/).filter(Boolean)
  const files = new Set(listed)
  const modules = pythonModuleIndex(listed)
  const parseable = listed.filter((f) => PY.test(f) || JS.test(f) || MD.test(f))
  const truncated = parseable.length > MAX_PARSE_FILES
  const edges = []
  const lines = {}
  const parseSet = new Set(parseable.slice(0, MAX_PARSE_FILES))
  for (const f of listed.slice(0, MAX_LINE_COUNT_FILES)) {
    if (BINARY.test(f)) continue
    let text
    try {
      const full = path.join(repoDir, f)
      const stat = await fs.stat(full)
      if (stat.size > MAX_FILE_BYTES) continue
      text = await fs.readFile(full, "utf8")
    } catch {
      continue
    }
    if (text.includes("\u0000")) continue
    lines[f] = text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0
    if (!parseSet.has(f)) continue
    if (PY.test(f)) {
      for (const t of pythonImports(f, text, modules, files)) edges.push({ from: f, to: t, type: "import" })
    } else if (JS.test(f)) {
      for (const t of jsImports(f, text, files)) edges.push({ from: f, to: t, type: "import" })
    } else {
      for (const t of markdownLinks(f, text, files)) edges.push({ from: f, to: t, type: "link" })
    }
  }
  const co = await cochange(repoDir, files)
  const coList = []
  for (const [key, n] of co.pairs) {
    if (n < 2) continue
    const [a, b] = key.split("\n")
    const w = n / Math.sqrt((co.churn.get(a) ?? n) * (co.churn.get(b) ?? n))
    coList.push({ a, b, n, w: Math.round(w * 1000) / 1000 })
  }
  coList.sort((x, y) => y.n - x.n || y.w - x.w)
  const perFile = new Map()
  const cochangeEdges = []
  for (const e of coList) {
    const ca = perFile.get(e.a) ?? 0
    const cb = perFile.get(e.b) ?? 0
    if (ca >= MAX_COCHANGE_PER_FILE && cb >= MAX_COCHANGE_PER_FILE) continue
    perFile.set(e.a, ca + 1)
    perFile.set(e.b, cb + 1)
    cochangeEdges.push(e)
  }
  const churn = Object.fromEntries([...co.churn.entries()].sort((a, b) => b[1] - a[1]).slice(0, 300))
  const graph = {
    version: GRAPH_VERSION,
    repo: `${owner}/${name}`,
    head,
    builtAt: new Date().toISOString(),
    buildMs: Date.now() - started,
    fileCount: listed.length,
    parsedFiles: Math.min(parseable.length, MAX_PARSE_FILES),
    truncated,
    commitsScanned: co.scanned,
    commitsSkipped: co.skipped,
    stats: {
      importEdges: edges.filter((e) => e.type === "import").length,
      linkEdges: edges.filter((e) => e.type === "link").length,
      cochangeEdges: cochangeEdges.length,
    },
    churn,
    lines,
    edges,
    cochange: cochangeEdges,
  }
  await writeFileAtomic(path.join(memoryDir(roots, owner, name), "graph.json"), JSON.stringify(graph))
  return graph
}

const graphCache = new Map()

export async function ensureGraph(roots, owner, name, { force = false } = {}) {
  const key = repoSlug(owner, name)
  const repoDir = repoDirFor(roots, owner, name)
  const head = await headOf(repoDir)
  const file = path.join(memoryDir(roots, owner, name), "graph.json")
  if (!head) {
    const stored = await readJsonFile(file, null)
    return stored
  }
  const cached = graphCache.get(key)
  if (!force && cached && cached.head === head && cached.version === GRAPH_VERSION) return cached
  if (!force) {
    const stored = await readJsonFile(file, null)
    if (stored && stored.head === head && stored.version === GRAPH_VERSION) {
      graphCache.set(key, stored)
      return stored
    }
  }
  const built = await buildGraph(roots, owner, name)
  if (built) graphCache.set(key, built)
  return built
}

export function neighborsOf(graph, filePath, limit = 15) {
  if (!graph) return []
  const map = new Map()
  const bump = (p, type, score, extra) => {
    if (!p || p === filePath) return
    const cur = map.get(p) ?? { path: p, types: [], score: 0, cochangeCount: 0 }
    if (!cur.types.includes(type)) cur.types.push(type)
    cur.score += score
    if (extra?.n) cur.cochangeCount = extra.n
    map.set(p, cur)
  }
  for (const e of graph.edges) {
    if (e.from === filePath) bump(e.to, e.type === "link" ? "links-to" : "imports", e.type === "link" ? 0.8 : 1)
    else if (e.to === filePath) bump(e.from, e.type === "link" ? "linked-from" : "imported-by", e.type === "link" ? 0.7 : 0.9)
  }
  for (const e of graph.cochange) {
    if (e.a === filePath) bump(e.b, "co-change", 0.4 + e.w, e)
    else if (e.b === filePath) bump(e.a, "co-change", 0.4 + e.w, e)
  }
  return [...map.values()]
    .map((n) => ({ ...n, score: Math.round(n.score * 1000) / 1000 }))
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, limit)
}

export function graphFiles(graph) {
  if (!graph) return []
  const degree = new Map()
  const inc = (p) => degree.set(p, (degree.get(p) ?? 0) + 1)
  for (const e of graph.edges) {
    inc(e.from)
    inc(e.to)
  }
  for (const e of graph.cochange) {
    inc(e.a)
    inc(e.b)
  }
  return [...degree.entries()]
    .map(([p, d]) => ({ path: p, degree: d, churn: graph.churn?.[p] ?? 0 }))
    .sort((a, b) => b.degree - a.degree || a.path.localeCompare(b.path))
}
