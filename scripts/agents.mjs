#!/usr/bin/env node
// The manager's view of the agent terminals. Main runs this to see every
// agent, what job it has, what it is doing, and to talk to it.
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const pipeline = path.join(root, "pipeline")
const HOST = `http://127.0.0.1:${Number(process.env.WORKER_HOST_PORT) || 7757}`

const USAGE = `Usage:
  node scripts/agents.mjs list                      every terminal, its job and state
  node scripts/agents.mjs tail <id> [lines]         the last lines of a terminal's screen
  node scripts/agents.mjs send <id> <message...>    type a message to an idle agent
  node scripts/agents.mjs send <id> --now <msg...>  type it even if the agent is busy
  node scripts/agents.mjs interrupt <id>            stop what that agent is doing
  node scripts/agents.mjs restart <id>              restart its terminal (same conversation)
  node scripts/agents.mjs close <id>                close its terminal
  node scripts/agents.mjs run                       start an agent for every pending job`

const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return fallback
  }
}
const listJson = (dir) => {
  try {
    return readdirSync(path.join(pipeline, dir))
      .filter((n) => n.endsWith(".json"))
      .map((n) => ({ name: n, data: readJson(path.join(pipeline, dir, n), null) }))
      .filter((e) => e.data)
  } catch {
    return []
  }
}

async function host(route, init) {
  let res
  try {
    res = await fetch(HOST + route, init)
  } catch {
    throw new Error("The worker host is not running. Start it from the dashboard (Terminal page).")
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
  return body
}

const ago = (iso) => {
  if (!iso) return "-"
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000))
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`
}

// What job a terminal holds, and where that job stands, from the pipeline files.
function jobOf(taskId) {
  if (!taskId) return { job: "manager (you)", status: "" }
  const map = /^map__(.+?)__(.+)$/.exec(taskId)
  if (map) {
    const r = readJson(path.join(pipeline, "map-requests", `${map[1]}__${map[2]}.json`), null)
    return { job: `repo map ${map[1]}/${map[2]}`, status: r?.status ?? "no request" }
  }
  const pr = /^pr__(.+)$/.exec(taskId)
  if (pr) {
    const open = listJson("pr-feedback").some((e) => e.name === `${pr[1]}.json`)
    return { job: `PR comment ${pr[1].split("__").slice(1).join("#")}`, status: open ? "open" : "handled" }
  }
  const q = readJson(path.join(pipeline, "queue", `${taskId}.json`), null)
  const [owner, name, n] = taskId.split("__")
  return { job: `issue ${owner}/${name}#${n}${q?.issueTitle ? ` (${q.issueTitle})` : ""}`, status: q?.status ?? "not queued" }
}

function openQuestionsFor(taskId) {
  return listJson("questions").filter(
    (e) => e.data.status === "open" && (e.data.taskId ?? null) === (taskId ?? null),
  ).length
}

async function list() {
  const terms = await host("/sessions")
  const rows = terms.map((t) => {
    const { job, status } = jobOf(t.taskId)
    const busy = t.agent && Date.now() - Date.parse(t.lastOutputAt) < 5000
    return {
      id: t.id,
      job,
      status,
      agent: !t.agent ? "not running" : busy ? "working" : "idle",
      lastOutput: ago(t.lastOutputAt),
      questions: openQuestionsFor(t.taskId),
      error: t.error ?? "",
    }
  })
  for (const r of rows) {
    console.log(
      `${r.id}\n  job: ${r.job}${r.status ? ` [${r.status}]` : ""}\n  agent: ${r.agent}, last output ${r.lastOutput}` +
        (r.questions ? `, ${r.questions} open question(s) for the user` : "") +
        (r.error ? `\n  error: ${r.error}` : ""),
    )
  }
  const pending = [
    ...listJson("queue").filter((e) => e.data.status === "selected" && !terms.some((t) => t.taskId === e.data.taskId)).map((e) => `issue ${e.data.taskId}`),
    ...listJson("map-requests").filter((e) => e.data.status === "requested").map((e) => `map ${e.data.repo?.owner}/${e.data.repo?.name}`),
    ...listJson("pr-feedback").map((e) => `PR comment ${e.name.replace(/\.json$/, "")}`),
  ]
  console.log(pending.length ? `\nWaiting for an agent: ${pending.join("; ")}` : "\nNo job is waiting for an agent.")
}

const [cmd, id, ...rest] = process.argv.slice(2)
const need = () => {
  if (!id) throw new Error(`${cmd} needs a terminal id; see: node scripts/agents.mjs list`)
  return encodeURIComponent(id)
}

try {
  if (cmd === "list") await list()
  else if (cmd === "tail") {
    const { text } = await host(`/sessions/${need()}/tail?lines=${Number(rest[0]) || 40}`)
    console.log(text)
  } else if (cmd === "send") {
    const force = rest[0] === "--now"
    const text = (force ? rest.slice(1) : rest).join(" ")
    if (id === "main") throw new Error("main is you; send messages to the agent terminals.")
    await host(`/sessions/${need()}/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, force }),
    })
    console.log(`Sent to ${id}.`)
  } else if (cmd === "interrupt" || cmd === "restart" || cmd === "close") {
    if (id === "main") throw new Error("main is you; manage the agent terminals.")
    await host(`/sessions/${need()}/${cmd}`, { method: "POST" })
    console.log(`${cmd}: ${id}`)
  } else if (cmd === "run") {
    writeFileSync(path.join(pipeline, "schedule-trigger.json"), JSON.stringify({ at: new Date().toISOString(), source: "main" }))
    console.log("Asked the dashboard to start an agent for every pending job.")
  } else {
    console.log(USAGE)
    process.exit(cmd ? 2 : 0)
  }
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
