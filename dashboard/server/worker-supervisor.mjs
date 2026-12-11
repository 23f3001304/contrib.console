import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { writeJsonAtomic } from "./fsx.mjs"

// Keeps the worker host running. If the host exits for any reason other than a
// clean shutdown, it is started again after a short wait that grows with each
// crash (1s, 2s, 4s ... up to 60s). A host that stayed up for 2 minutes counts as
// healthy again. If the port is already taken, another host is running, so the
// supervisor stops instead of fighting it. State goes to
// pipeline/worker-supervisor.json for the dashboard.
const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, "..", "..")
const statePath = path.join(root, "pipeline", "worker-supervisor.json")
const hostScript = path.join(here, "worker-host.mjs")

const state = {
  pid: process.pid,
  startedAt: new Date().toISOString(),
  hostPid: null,
  hostStartedAt: null,
  restarts: 0,
  crashes: [],
  status: "starting",
  nextStartAt: null,
}

function save() {
  try {
    writeJsonAtomic(statePath, state)
  } catch {
    // pipeline not ready; saved on the next change
  }
}

let child = null
let stopping = false
let delayMs = 1000
let timer = null

function start() {
  timer = null
  state.status = "running"
  state.nextStartAt = null
  state.hostStartedAt = new Date().toISOString()
  let tail = ""
  child = spawn(process.execPath, [hostScript], {
    cwd: root,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  })
  state.hostPid = child.pid
  save()
  const keep = (buf) => {
    tail = (tail + buf.toString()).slice(-4000)
  }
  child.stdout.on("data", (b) => {
    process.stdout.write(b)
    keep(b)
  })
  child.stderr.on("data", (b) => {
    process.stderr.write(b)
    keep(b)
  })
  const began = Date.now()
  child.on("exit", (code, signal) => {
    child = null
    state.hostPid = null
    if (stopping) return
    if (/EADDRINUSE/.test(tail)) {
      state.status = "port in use: another worker host is already running"
      save()
      console.error(`[supervisor] ${state.status}; not restarting`)
      process.exit(2)
    }
    if (Date.now() - began > 120_000) delayMs = 1000
    // node-pty's console helper prints "AttachConsole failed" when the host
    // dies under it. That is a symptom, not the cause, so leave it out.
    const lines = tail.trim().split(/\r?\n/)
    const helper = lines.findIndex((l) => /AttachConsole failed/.test(l))
    const kept = helper >= 0 ? lines.slice(0, helper).filter((l) => !/^Node\.js v/.test(l)) : lines
    const lastLines = (kept.length ? kept : lines).slice(-6).join("\n")
    state.crashes = [
      ...state.crashes.slice(-9),
      { at: new Date().toISOString(), code, signal, upFor: Math.round((Date.now() - began) / 1000), error: lastLines },
    ]
    state.restarts += 1
    state.status = "restarting"
    state.nextStartAt = new Date(Date.now() + delayMs).toISOString()
    save()
    console.error(`[supervisor] host exited (code ${code ?? signal}); restarting in ${delayMs / 1000}s`)
    timer = setTimeout(start, delayMs)
    delayMs = Math.min(delayMs * 2, 60_000)
  })
}

function shutdown() {
  stopping = true
  state.status = "stopped"
  save()
  if (timer) clearTimeout(timer)
  if (child) {
    child.once("exit", () => process.exit(0))
    child.kill()
    setTimeout(() => process.exit(0), 5000)
  } else process.exit(0)
}
process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)

try {
  const prev = JSON.parse(readFileSync(statePath, "utf8"))
  if (Array.isArray(prev.crashes)) state.crashes = prev.crashes.slice(-10)
} catch {
  // first start
}
start()
