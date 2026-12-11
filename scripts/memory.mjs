#!/usr/bin/env node
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const roots = {
  pipelineRoot: path.join(appRoot, "pipeline"),
  reposRoot: path.join(appRoot, "repos"),
}
const memory = await import(
  pathToFileURL(path.join(appRoot, "dashboard", "server", "memory", "index.mjs")).href
)

const USAGE = `Usage:
  node scripts/memory.mjs context --repo owner/name [--issue 123] [--files a,b] [--query "text"] [--k 8]
  node scripts/memory.mjs note add --repo owner/name --kind fact|decision|constraint|gotcha --text "..." [--issue 123] [--files a,b] [--author agent|human]
  node scripts/memory.mjs note list --repo owner/name [--issue 123 | --issue repo]
  node scripts/memory.mjs note edit --repo owner/name --id <id> [--text "..."] [--kind ...] [--files a,b]
  node scripts/memory.mjs note delete --repo owner/name --id <id>
  node scripts/memory.mjs issues --repo owner/name
  node scripts/memory.mjs search  --repo owner/name --query "text" [--k 8]
  node scripts/memory.mjs neighbors --repo owner/name --file path
  node scripts/memory.mjs issue-files --repo owner/name --issue 123 [--text "extra issue text"] [--k 15]
  node scripts/memory.mjs sync [--repo owner/name] [--rebuild-graph]

Set MEMORY_SEMANTIC=0 to skip the local embedding model (keyword search only).`

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith("--")) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith("--")) out[key] = true
      else {
        out[key] = next
        i++
      }
    } else out._.push(a)
  }
  return out
}

function repoArg(args) {
  const raw = typeof args.repo === "string" ? args.repo : ""
  const m = raw.match(/^([^/\s]+)\/([^/\s]+)$/)
  if (!m) {
    console.error("--repo owner/name is required")
    process.exit(2)
  }
  return { owner: m[1], name: m[2] }
}

function listArg(v) {
  if (typeof v !== "string") return []
  return v.split(",").map((s) => s.trim()).filter(Boolean)
}

const args = parseArgs(process.argv.slice(2))
const cmd = args._[0]
const k = Math.max(1, Math.min(20, Number(args.k) || 8))

try {
  if (cmd === "context") {
    const { owner, name } = repoArg(args)
    await memory.syncMemory(roots, { owner, name, embedTimeoutMs: 60_000 })
    const issueNum = args.issue ? Number(args.issue) : null
    if (args.issue && (!Number.isInteger(issueNum) || issueNum <= 0)) {
      console.error("--issue must be an issue number")
      process.exit(2)
    }
    const brief = await memory.buildContextBrief(roots, owner, name, {
      issue: issueNum,
      files: listArg(args.files),
      query: typeof args.query === "string" ? args.query : "",
      k,
    })
    console.log(brief)
  } else if (cmd === "search") {
    const { owner, name } = repoArg(args)
    const query = typeof args.query === "string" ? args.query : args._.slice(1).join(" ")
    if (!query) {
      console.error("--query is required")
      process.exit(2)
    }
    await memory.syncMemory(roots, { owner, name, embedTimeoutMs: 60_000 })
    const res = await memory.searchMemory(roots, owner, name, query, { k, embedTimeoutMs: 60_000 })
    console.log(`Search "${query}" in ${owner}/${name}: ${res.semantic ? `semantic + keyword (${res.model})` : `keyword only (${res.reason ?? "no vectors"})`}`)
    if (!res.results.length) console.log("No matches.")
    for (const r of res.results) {
      const cos = r.cosine === null ? "" : ` cos ${r.cosine.toFixed(2)}`
      if (r.entry) {
        const e = r.entry
        console.log(`${r.score.toFixed(3)}  change ${e.issue?.ref ?? e.taskId} review ${e.index} [${e.status}] bm25 ${r.bm25.toFixed(2)}${cos}`)
        console.log(`       ${e.files.map((f) => f.path).join(", ")}`)
      } else {
        console.log(`${r.score.toFixed(3)}  file ${r.ref}${r.file?.role ? `: ${r.file.role}` : ""} (bm25 ${r.bm25.toFixed(2)}${cos})`)
      }
    }
  } else if (cmd === "neighbors" || cmd === "neighbours") {
    const { owner, name } = repoArg(args)
    const file = typeof args.file === "string" ? args.file : listArg(args.files)[0]
    if (!file) {
      console.error("--file is required")
      process.exit(2)
    }
    const res = await memory.getNeighbors(roots, owner, name, file)
    console.log(`${res.path}: ${res.churn} recent commits, ${res.neighbors.length} neighbours`)
    for (const n of res.neighbors) {
      console.log(`- ${n.path} [${n.types.join(", ")}${n.cochangeCount ? `, ${n.cochangeCount} shared commits` : ""}]`)
    }
    for (const t of res.touchedBy) console.log(`remembered: ${t.issueRef} (${t.status})`)
  } else if (cmd === "issue-files") {
    const { owner, name } = repoArg(args)
    const issue = Number(args.issue)
    if (!Number.isInteger(issue) || issue <= 0) {
      console.error("--issue <number> is required")
      process.exit(2)
    }
    await memory.syncMemory(roots, { owner, name, embedTimeoutMs: 60_000 })
    const res = await memory.rankIssueFiles(roots, owner, name, issue, {
      limit: Math.max(1, Math.min(40, Number(args.k) || 15)),
      embedTimeoutMs: 60_000,
      text: typeof args.text === "string" ? args.text : undefined,
    })
    console.log(`# Files for ${owner}/${name}#${issue}: ${res.issue.title ?? "(no title found)"}`)
    console.log(`Issue text from ${res.issue.source}${res.issue.hasBody ? " (title and body)" : " (title only)"}. Ranking: ${res.semantic ? `semantic + keyword (${res.model})` : `keyword only (${res.reason})`}.`)
    if (!res.files.length) console.log("No candidate files.")
    for (const [i, f] of res.files.entries()) {
      console.log(`${String(i + 1).padStart(2)}. ${f.path}  ${f.score.toFixed(2)}`)
      console.log(`    ${f.reasons.join("; ")}`)
    }
    if (res.edges.length) {
      console.log("")
      console.log("Edges among these files:")
      for (const e of res.edges.slice(0, 25)) console.log(`- ${e.from} -> ${e.to} [${e.kind}${e.kind === "cochange" ? ` x${e.weight}` : ""}]`)
    }
  } else if (cmd === "note") {
    const { owner, name } = repoArg(args)
    const sub = args._[1]
    const printNote = (n) =>
      console.log(`${n.id}  [${n.kind}] ${n.scope === "repo" ? "repo" : `#${n.scope.issue}`} ${n.author} ${String(n.updatedAt ?? n.at).slice(0, 10)}${n.files?.length ? `  files: ${n.files.join(", ")}` : ""}\n    ${n.text.replace(/\n/g, "\n    ")}`)
    if (sub === "add") {
      if (typeof args.text !== "string") {
        console.error("--text is required")
        process.exit(2)
      }
      const note = await memory.createNote(roots, owner, name, {
        scope: args.issue && args.issue !== "repo" ? { issue: Number(args.issue) } : "repo",
        kind: typeof args.kind === "string" ? args.kind : "fact",
        text: args.text,
        files: listArg(args.files),
        author: args.author === "human" ? "human" : "agent",
      })
      console.log("saved")
      printNote(note)
    } else if (sub === "list") {
      const notes = await memory.listNotes(roots, owner, name, { issue: args.issue === true ? undefined : args.issue })
      if (!notes.length) console.log("No notes.")
      for (const n of notes) printNote(n)
    } else if (sub === "edit" || sub === "delete") {
      if (typeof args.id !== "string") {
        console.error("--id is required")
        process.exit(2)
      }
      const patch = {}
      if (typeof args.text === "string") patch.text = args.text
      if (typeof args.kind === "string") patch.kind = args.kind
      if (typeof args.files === "string") patch.files = listArg(args.files)
      const note = sub === "edit" ? await memory.editNote(roots, owner, name, args.id, patch) : await memory.removeNote(roots, owner, name, args.id)
      console.log(sub === "edit" ? "updated" : "deleted")
      printNote(note)
    } else {
      console.log(USAGE)
      process.exit(2)
    }
  } else if (cmd === "issues") {
    const { owner, name } = repoArg(args)
    const list = await memory.listIssues(roots, owner, name)
    if (!list.length) console.log("No issues with memory yet.")
    for (const i of list) {
      const q = i.queue ? `, queue ${i.queue.position ?? "-"}/${i.queue.total}` : ""
      console.log(`#${i.number} [${i.state}${q}] ${i.title ?? "(no title)"}  notes ${i.notes}, changes ${i.changes}`)
    }
  } else if (cmd === "sync") {
    const target = args.repo ? repoArg(args) : {}
    const res = await memory.syncMemory(roots, {
      ...target,
      embedTimeoutMs: 60_000,
      forceGraph: Boolean(args["rebuild-graph"]),
    })
    for (const r of res.repos) {
      const g = r.graph
        ? `graph ${String(r.graph.head).slice(0, 7)}: ${r.graph.files} files, ${r.graph.importEdges} imports, ${r.graph.linkEdges} links, ${r.graph.cochangeEdges} co-change pairs (${r.graph.buildMs} ms build)`
        : "no clone, no graph"
      console.log(`${r.repo}: ${r.entries} change(s) (+${r.added} new, ${r.updated} updated); index ${r.index.docs} docs, ${r.index.vectors} vectors; ${g}`)
    }
    console.log(`semantic: ${res.semantic ? `yes (${res.model})` : `no (${res.reason})`}`)
  } else {
    console.log(USAGE)
    process.exit(cmd ? 2 : 0)
  }
} catch (err) {
  console.error(`memory: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}
process.exit(0)
