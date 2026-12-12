import { createRequire } from "node:module"
import { writeFileAtomic } from "./fsx.mjs"
import { readFileSync, promises as fsPromises } from "node:fs"
import { createServer } from "node:http"
import { exec } from "node:child_process"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import util from "node:util"
import { startScheduler } from "./worker-schedule.mjs"
import { agentEnv, agentFor } from "./agent-command.mjs"
import { createSessions } from "./terminal-sessions.mjs"

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").replace(/\x1b[()][AB0]/g, "")
const require = createRequire(import.meta.url)
const { WebSocketServer } = require("ws")

// Standalone worker host. It owns the terminal sessions (one PowerShell each:
// "main", plus one per task when runs go parallel) and runs as its own
// process, independent of the dashboard dev server. Browsers connect straight
// to this port with ?session=<id>; on (re)connect the session's recent output is
// replayed to rebuild the screen, then streamed live. Plain HTTP on the same
// port lists, creates, restarts and closes sessions.
const PORT = Number(process.env.WORKER_HOST_PORT) || 7757
const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, "..", "..")
const statusPath = process.env.WORKER_STATUS_PATH || path.join(root, "pipeline", "worker-status.json")

function readScheduleConfig() {
  try {
    return JSON.parse(readFileSync(path.join(root, "pipeline", "schedule.json"), "utf8"))
  } catch {
    return {}
  }
}

// A crash ends the process: the supervisor starts a fresh host, which restores
// the terminals and resumes each agent. Logged first so the cause is visible.
process.on("uncaughtException", (err) => {
  console.error(`[worker-host] crashed: ${err.stack || err.message}`)
  process.exit(1)
})
process.on("unhandledRejection", (err) => {
  console.error(`[worker-host] unhandled rejection: ${err?.stack || err}`)
})
function shutdown() {
  sessions.shutdown()
  setTimeout(() => process.exit(0), 300)
}
process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)

const sessions = createSessions({ root })
const clients = new Map() // ws -> session id
// Several browsers can show one terminal at different sizes. Only the one you
// last typed in (or opened most recently) sets the size, so they do not fight
// and make the agent redraw over and over.
const sizer = new Map() // session id -> ws

sessions.onData((id, data) => {
  for (const [ws, sid] of clients) {
    if (sid !== id || ws.readyState !== 1) continue
    if (data === null) ws.close(4000, "session closed")
    else ws.send(data)
  }
})

function extractTokensAndCost(text) {
  const clean = stripAnsi(text)
  const inputMatches = [...clean.matchAll(/(\d[\d,.]*k?)\s*input\s*(?:tokens?)?/gi)]
  const outputMatches = [...clean.matchAll(/(\d[\d,.]*k?)\s*output\s*(?:tokens?)?/gi)]
  const costMatches = [...clean.matchAll(/\$([0-9]+(?:\.[0-9]+)?)/gi)]
  
  let totalInput = 0
  let totalOutput = 0
  let totalCost = 0
  
  function parseTokenCount(str) {
    str = str.toLowerCase().replace(/,/g, "").trim()
    if (str.endsWith("k")) return parseFloat(str) * 1000
    if (str.endsWith("m")) return parseFloat(str) * 1000000
    return parseFloat(str) || 0
  }
  
  if (inputMatches.length > 0) {
    const lastInput = inputMatches[inputMatches.length - 1][1]
    totalInput = parseTokenCount(lastInput)
  }
  if (outputMatches.length > 0) {
    const lastOutput = outputMatches[outputMatches.length - 1][1]
    totalOutput = parseTokenCount(lastOutput)
  }
  if (costMatches.length > 0) {
    const lastCost = costMatches[costMatches.length - 1][1]
    totalCost = parseFloat(lastCost) || 0
  }
  
  return { inputTokens: totalInput, outputTokens: totalOutput, cost: totalCost }
}


function readSupervisor() {
  try {
    const s = JSON.parse(readFileSync(path.join(root, "pipeline", "worker-supervisor.json"), "utf8"))
    return { restarts: s.restarts ?? 0, lastCrash: s.crashes?.at(-1) ?? null, supervised: s.hostPid === process.pid }
  } catch {
    return { restarts: 0, lastCrash: null, supervised: false }
  }
}

// Heartbeat for the dashboard. The overall state follows the busiest session;
// each session's own state is listed too.
function writeStatus() {
  const list = sessions.list().map((s) => ({ ...s, clients: [...clients.values()].filter((v) => v === s.id).length }))
  const main = list.find((s) => s.id === "main")
  const rank = { running: 3, idle: 2, "no agent": 1, off: 0 }
  const top = list.reduce((a, b) => (rank[b.state] > rank[a.state] ? b : a), main)
  const state = top.state === "no agent" ? "shell" : top.state
  const usage = extractTokensAndCost(sessions.replay("main"))
  try {
    writeFileAtomic(
      statusPath,
      JSON.stringify(
        {
          state,
          error: list.map((s) => s.error && (s.id === "main" ? s.error : `${s.label}: ${s.error}`)).find(Boolean) ?? null,
          agent: main.agent,
          lastOutputAt: main.lastOutputAt,
          shell: process.platform === "win32" ? "powershell" : "bash",
          cwd: root,
          sessions: list,
          supervisor: readSupervisor(),
          lastBeat: new Date().toISOString(),
          activeClients: clients.size,
        },
        null,
        2,
      ),
    )
    writeFileAtomic(
      path.join(root, "pipeline", "worker-session-usage.json"),
      JSON.stringify({ ...usage, lastUpdated: new Date().toISOString() }, null, 2),
    )
  } catch {
    // pipeline dir not ready yet; the next tick retries
  }
}
setInterval(writeStatus, 2000)
writeStatus()

startScheduler({ root, sessions })

function sendJson(res, code, body) {
  res.writeHead(code, { "content-type": "application/json" })
  res.end(JSON.stringify(body))
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = ""
    req.on("data", (c) => (raw += c))
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        resolve({})
      }
    })
  })
}

// Only the local dashboard server talks to this API (it proxies /api/terminals).
const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1")
  const parts = url.pathname.split("/").filter(Boolean)
  if (parts[0] !== "sessions") return sendJson(res, 404, { error: "not found" })
  if (req.method === "GET" && parts.length === 1) return sendJson(res, 200, sessions.list())
  if (req.method === "POST" && parts.length === 1) {
    const body = await readBody(req)
    const taskId = typeof body.taskId === "string" && /^[\w.-]+$/.test(body.taskId) ? body.taskId : null
    const label = typeof body.label === "string" ? body.label.slice(0, 60) : undefined
    const s = sessions.create({ taskId, label, launch: body.launch !== false })
    return sendJson(res, 200, sessions.summary(s))
  }
  const id = decodeURIComponent(parts[1] || "")
  const s = sessions.get(id)
  if (!s) return sendJson(res, 404, { error: "no such terminal" })
  if (req.method === "POST" && parts[2] === "restart") {
    sessions.restart(id)
    return sendJson(res, 200, sessions.summary(s))
  }
  if (req.method === "POST" && parts[2] === "close") {
    if (!sessions.close(id)) return sendJson(res, 400, { error: "The main terminal cannot be closed." })
    return sendJson(res, 200, { ok: true })
  }
  if (req.method === "GET" && parts[2] === "tail") {
    const lines = Math.max(1, Math.min(400, Number(url.searchParams.get("lines")) || 40))
    return sendJson(res, 200, { id, text: sessions.tail(id, lines) ?? "" })
  }
  // The manager agent in Main talks to the other agents through this. A busy
  // agent is never typed over unless the caller insists.
  if (req.method === "POST" && parts[2] === "send") {
    const body = await readBody(req)
    const text = typeof body.text === "string" ? body.text.replace(/\s*\n\s*/g, " ").trim().slice(0, 4000) : ""
    if (!text) return sendJson(res, 400, { error: "text is required" })
    if (!sessions.agentRunning(id)) return sendJson(res, 409, { error: "No agent is running in that terminal." })
    if (!body.force && sessions.idleMs(id) < 5000) return sendJson(res, 409, { error: "That agent is busy; try again when it is idle, or send with force." })
    sessions.write(id, text)
    await new Promise((r) => setTimeout(r, 800))
    sessions.write(id, "\r")
    return sendJson(res, 200, { ok: true })
  }
  if (req.method === "POST" && parts[2] === "interrupt") {
    const key = readScheduleConfig().interruptKey === "ctrl+c" ? "\x03" : "\x1b"
    sessions.write(id, key)
    return sendJson(res, 200, { ok: true })
  }
  sendJson(res, 404, { error: "not found" })
})

const wss = new WebSocketServer({ server })
server.on("error", (err) => {
  console.error(`[worker-host] ${err.message}`)
  process.exit(1)
})
server.listen(PORT, "127.0.0.1", () => console.log(`[worker-host] http+ws://127.0.0.1:${PORT} cwd=${root}`))

wss.on("connection", (ws, req) => {
  const url = new URL(req.url || "/", "http://127.0.0.1")
  const id = url.searchParams.get("session") || "main"
  const s = sessions.get(id)
  if (!s) {
    ws.close(4004, "no such terminal")
    return
  }
  clients.set(ws, id)
  sizer.set(id, ws)
  sessions.ensure(s)
  const replay = sessions.replay(id)
  if (replay) ws.send(replay)
  ws.on("message", (raw) => {
    let msg
    try {
      msg = JSON.parse(raw.toString())
    } catch {
      return
    }
    if (msg.type === "input" && typeof msg.data === "string") {
      sessions.input(id, msg.data)
      sizer.set(id, ws)
    } else if (msg.type === "resize" && msg.cols && msg.rows) {
      if (sizer.get(id) === ws) sessions.resize(id, msg.cols, msg.rows)
      ws.lastSize = [msg.cols, msg.rows]
    }
    else if (msg.type === "restart") sessions.restart(id, msg.cols, msg.rows)
  })
  ws.on("close", () => {
    clients.delete(ws)
    if (sizer.get(id) === ws) {
      // Hand sizing to another window still showing this terminal.
      const next = [...clients].reverse().find(([c, sid]) => sid === id && c !== ws)?.[0]
      if (next) {
        sizer.set(id, next)
        if (next.lastSize) sessions.resize(id, next.lastSize[0], next.lastSize[1])
      } else sizer.delete(id)
    }
  })
})

const execAsync = util.promisify(exec)
const statsPath = path.join(root, "pipeline", "usage-stats.json")
const historyPath = path.join(root, "pipeline", "usage-history.json")

async function scrapeUsageStats() {
  try {
    await fsPromises.mkdir(path.join(root, "pipeline"), { recursive: true })

    // Read session IDs map
    let claudeSessionId = ""
    let agySessionId = ""
    try {
      const raw = await fsPromises.readFile(path.join(root, "pipeline", "worker-session.json"), "utf8")
      const parsed = JSON.parse(raw)
      claudeSessionId = parsed.claude || ""
      agySessionId = parsed.agy || ""
    } catch {
      // ignore
    }

    async function scrapeAgent(type, sessionId) {
      let command = ""
      // Never reuse the worker's own session id here: a second process on the
      // same session would collide with the live agent.
      void sessionId
      command = type === "claude" ? 'claude -p "/usage"' : 'agy -p "/usage"'
      if (agentFor(readScheduleConfig().agentCommand)?.id !== type) return null

      let stdout = ""
      try {
        // Run from a folder of its own so this one-shot conversation is not
        // filed with the project's and mistaken for the worker's latest run.
        const cwd = path.join(os.tmpdir(), "contrib-console-usage")
        await fsPromises.mkdir(cwd, { recursive: true })
        const res = await execAsync(command, {
          cwd,
          timeout: 20000, windowsHide: true,
          env: agentEnv()
        })
        stdout = res.stdout
      } catch (err) {
        stdout = err.stdout || ""
      }

      if (!stdout) return null

      const sessionMatch = /Current session:\s*(\d+)%\s*used/i.exec(stdout)
      const weeklyMatch = /Current week \(all models\):\s*(\d+)%\s*used\s*·\s*resets\s*([^\n]+)/i.exec(stdout)
      const last24hMatch = /Last 24h\s*·\s*(\d+)\s*requests\s*·\s*(\d+)\s*session/i.exec(stdout)
      const last7dMatch = /Last 7d\s*·\s*(\d+)\s*requests\s*·\s*(\d+)\s*session/i.exec(stdout)
      
      const modelUsageRegex = /Current week \(([^)]+)\):\s*(\d+)%\s*used/gi
      let modelMatch
      const models = {}
      while ((modelMatch = modelUsageRegex.exec(stdout)) !== null) {
        const modelName = modelMatch[1].trim()
        const percent = parseInt(modelMatch[2], 10)
        if (modelName.toLowerCase() !== "all models") {
          models[modelName] = percent
        }
      }

      return {
        sessionUsedPercent: sessionMatch ? parseInt(sessionMatch[1], 10) : 0,
        weeklyUsedPercent: weeklyMatch ? parseInt(weeklyMatch[1], 10) : 0,
        weeklyResets: weeklyMatch ? weeklyMatch[2].trim() : "",
        last24hRequests: last24hMatch ? parseInt(last24hMatch[1], 10) : 0,
        last24hSessions: last24hMatch ? parseInt(last24hMatch[2], 10) : 0,
        last7dRequests: last7dMatch ? parseInt(last7dMatch[1], 10) : 0,
        last7dSessions: last7dMatch ? parseInt(last7dMatch[2], 10) : 0,
        models,
        lastUpdated: new Date().toISOString()
      }
    }

    const claudeStats = await scrapeAgent("claude", claudeSessionId)
    const agyStats = await scrapeAgent("agy", agySessionId)

    let existing = {}
    try {
      const rawStats = await fsPromises.readFile(statsPath, "utf8")
      existing = JSON.parse(rawStats)
    } catch {
      existing = {}
    }

    const stats = {
      claude: claudeStats || existing.claude || null,
      agy: agyStats || existing.agy || null,
      lastUpdated: new Date().toISOString()
    }
    
    await fsPromises.writeFile(statsPath, JSON.stringify(stats, null, 2), "utf8")
    
    let history = []
    try {
      const rawHistory = await fsPromises.readFile(historyPath, "utf8")
      history = JSON.parse(rawHistory)
    } catch {
      history = []
    }
    
    const lastEntry = history[history.length - 1]
    const minute = new Date().getMinutes()
    
    if (
      !lastEntry ||
      new Date(lastEntry.timestamp).getMinutes() !== minute ||
      (claudeStats && lastEntry.claude?.last24hRequests !== claudeStats.last24hRequests) ||
      (agyStats && lastEntry.agy?.last24hRequests !== agyStats.last24hRequests)
    ) {
      history.push({
        timestamp: stats.lastUpdated,
        claude: claudeStats ? {
          last24hRequests: claudeStats.last24hRequests,
          sessionUsedPercent: claudeStats.sessionUsedPercent,
          weeklyUsedPercent: claudeStats.weeklyUsedPercent
        } : (lastEntry?.claude || null),
        agy: agyStats ? {
          last24hRequests: agyStats.last24hRequests,
          sessionUsedPercent: agyStats.sessionUsedPercent,
          weeklyUsedPercent: agyStats.weeklyUsedPercent
        } : (lastEntry?.agy || null)
      })
      if (history.length > 100) {
        history.shift()
      }
      await fsPromises.writeFile(historyPath, JSON.stringify(history, null, 2), "utf8")
    }
  } catch (err) {
    // Ignore execution errors when CLI might not be authenticated yet
  }
}

// Checking usage starts a separate one-shot agent process, which shows up as its
// own short conversation. Do it at most every 30 minutes, and not on every host
// restart if a recent result exists.
const USAGE_EVERY = 30 * 60 * 1000
async function maybeScrapeUsage() {
  try {
    const stat = await fsPromises.stat(statsPath)
    if (Date.now() - stat.mtimeMs < USAGE_EVERY) return
  } catch {
    // no stats yet
  }
  await scrapeUsageStats()
}
setTimeout(maybeScrapeUsage, 60 * 1000)
setInterval(maybeScrapeUsage, 5 * 60 * 1000)
