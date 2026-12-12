import { createRequire } from "node:module"
import { appendMessage, writeFileAtomic, writeJsonAtomic } from "./fsx.mjs"
import { execFile } from "node:child_process"
import { readFileSync, readdirSync, mkdirSync } from "node:fs"
import path from "node:path"
import { agentEnv, agentFor, buildAgentCommand, conversationFile, listChildren, readJson } from "./agent-command.mjs"
import { createQuestionWatcher } from "./terminal-questions.mjs"

const require = createRequire(import.meta.url)
const { spawn } = require("node-pty")

const MAX_BUFFER = 200_000
const SHELL = process.platform === "win32" ? "powershell.exe" : "bash"
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const LIMIT_RE = /(usage limit|rate limit|limit reached|out of (credits|quota)|quota exceeded|too many requests|\b429\b)/i
const CONTINUE_PROMPT =
  "You were restarted because your previous process exited unexpectedly in the middle of a run. Check git status and the pipeline files for this task, then continue the run per WORKER.md from where you stopped. Do not redo finished work and do not push."
// Bytes a terminal sends by itself, not keys a person pressed: focus in/out,
// cursor position and device attribute replies, colour query answers.
const SYNTHETIC = /^(?:\x1b\[[IO]|\x1b\[\??[\d;]*[cRn]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))+$/
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").replace(/\x1b[()][AB0]/g, "")

// One terminal per agent session: "main" always exists, and parallel runs get
// one session per task. Each session owns its PTY, its replay buffer, its
// question watcher and its agent conversation id, and the list survives a host
// restart (pipeline/terminal-sessions.json), relaunching each agent with resume.
export function createSessions({ root }) {
  const listPath = path.join(root, "pipeline", "terminal-sessions.json")
  const pidsPath = path.join(root, "pipeline", "terminal-pids.json")
  const questionsDir = path.join(root, "pipeline", "questions")
  const sessions = new Map()
  const listeners = new Set()
  let shuttingDown = false

  const readConfig = () => readJson(path.join(root, "pipeline", "schedule.json"), {})
  const readControl = () => readJson(path.join(root, "pipeline", "worker-control.json"), { paused: false })

  function persist() {
    const list = [...sessions.values()].map((s) => ({
      id: s.id,
      label: s.label,
      taskId: s.taskId,
      createdAt: s.createdAt,
      launch: s.launch,
    }))
    try {
      mkdirSync(path.dirname(listPath), { recursive: true })
      writeFileAtomic(listPath, JSON.stringify(list, null, 2))
    } catch {
      // retried on the next change
    }
  }

  function emit(id, data) {
    for (const fn of listeners) fn(id, data)
  }

  // Shell process ids this host started, so a host that crashed can clean up
  // the shells (and agents) it left behind on the next start.
  function savePids() {
    const pids = [...sessions.values()].map((x) => x.pty?.pid).filter(Boolean)
    try {
      writeJsonAtomic(pidsPath, { hostPid: process.pid, pids })
    } catch {
      // retried on the next spawn
    }
  }

  function spawnPty(s, cols, rows, keep = false) {
    if (!keep) {
      s.chunks = []
      s.size = 0
    }
    s.cols = cols || s.cols || 100
    s.rows = rows || s.rows || 30
    s.questions.reset(s.cols, s.rows)
    const pty = spawn(SHELL, [], { name: "xterm-color", cols: s.cols, rows: s.rows, cwd: root, env: agentEnv() })
    pty.onData((data) => {
      // A resize makes full-screen programs redraw; that is not the agent working.
      if (Date.now() - s.resizedAt > 4000) s.lastActivity = Date.now()
      s.questions.feed(data)
      s.chunks.push(data)
      s.size += data.length
      while (s.size > MAX_BUFFER && s.chunks.length > 1) s.size -= s.chunks.shift().length
      emit(s.id, data)
    })
    pty.onExit(({ exitCode }) => {
      if (s.pty !== pty) return
      s.pty = null
      s.agentProc = null
      if (s.closed || shuttingDown) return
      // The shell died on its own: open a new one in its place, keeping the
      // scrollback, and let the agent watchdog take it from there.
      s.shellRestarts += 1
      s.events.push({ at: new Date().toISOString(), text: `Shell exited (code ${exitCode}); reopened.` })
      const note = `\r\n\x1b[33m[shell exited with code ${exitCode}; reopening]\x1b[0m\r\n`
      s.chunks.push(note)
      s.size += note.length
      emit(s.id, note)
      setTimeout(() => {
        if (!s.closed && !s.pty && sessions.get(s.id) === s) spawnPty(s, s.cols, s.rows, true)
      }, Math.min(30000, 1000 * 2 ** Math.min(5, s.shellRestarts - 1)))
    })
    s.pty = pty
    s.agentProc = null
    s.startedAt = Date.now()
    s.launchedAt = 0
    s.hadAgent = false
    savePids()
    setTimeout(() => autoLaunch(s, pty), 2500)
    return pty
  }

  async function autoLaunch(s, pty) {
    if (s.pty !== pty) return
    const kids = await listChildren(pty.pid)
    if (kids && kids.length) return
    const cfg = readConfig()
    if (readControl().paused) return
    if (s.launch === false) return
    if (s.id === "main" && cfg.autoLaunch === false) return
    if (s.launchedAt) return
    launchAgent(s)
  }

  // Types the agent's launch line once per shell; later calls are no-ops while
  // that launch is still starting up.
  function launchAgent(s) {
    const pty = ensure(s)
    if (s.agentProc || (s.launchedAt && Date.now() - s.launchedAt < 40000)) return false
    const cmd = buildAgentCommand(root, readConfig(), s.id)
    if (!cmd) return false
    s.launchedAt = Date.now()
    pty.write(cmd + "\r")
    return true
  }

  function ensure(s) {
    if (!s.pty) spawnPty(s)
    return s.pty
  }

  function make({ id, label, taskId = null, createdAt, launch = true }) {
    const s = {
      id,
      label,
      taskId,
      launch,
      createdAt: createdAt || new Date().toISOString(),
      pty: null,
      chunks: [],
      size: 0,
      cols: 100,
      rows: 30,
      lastActivity: Date.now(),
      lastInputAt: 0,
      resizedAt: 0,
      agentProc: null,
      hadAgent: false,
      startedAt: Date.now(),
      closed: false,
      shellRestarts: 0,
      agentCrashes: [],
      recovering: false,
      gaveUp: false,
      events: [],
    }
    s.questions = createQuestionWatcher({
      root,
      session: { id, taskId, isMain: id === "main" },
      ownsTask: (t) => owner(t) === id,
      write: (data) => ensure(s).write(data),
      getIdleMs: () => Date.now() - s.lastActivity,
      isAgentRunning: () => s.agentProc !== null,
      // The agent's saved conversation, to check a typed answer reached it.
      transcript: () => {
        const file = conversationFile(root, readConfig(), id)
        if (!file) return null
        try {
          return readFileSync(file, "utf8")
        } catch {
          return null
        }
      },
    })
    sessions.set(id, s)
    return s
  }

  // The session that answers for a task: its own one if open, else main.
  // A job's answers go only to that job's terminal; with none open they wait
  // until the scheduler opens it. Main, the manager, owns only general ones.
  function owner(taskId) {
    if (!taskId) return "main"
    for (const s of sessions.values()) if (s.taskId === taskId) return s.id
    return null
  }

  function create({ label, taskId = null, launch = true, cols, rows } = {}) {
    if (taskId) {
      const existing = [...sessions.values()].find((s) => s.taskId === taskId)
      if (existing) {
        ensure(existing)
        return existing
      }
    }
    let n = sessions.size + 1
    let id = taskId ? `task-${taskId}` : `term-${n}`
    while (sessions.has(id)) id = `term-${++n}`
    const s = make({ id, label: label || (taskId ? taskLabel(taskId) : `Terminal ${n}`), taskId, launch })
    spawnPty(s, cols, rows)
    persist()
    return s
  }

  function close(id) {
    if (id === "main") return false
    const s = sessions.get(id)
    if (!s) return false
    s.closed = true
    try {
      s.pty?.kill()
    } catch {
      // already gone
    }
    s.questions.dispose()
    sessions.delete(id)
    persist()
    emit(id, null)
    return true
  }

  function restart(id, cols, rows) {
    const s = sessions.get(id)
    if (!s) return null
    try {
      s.pty?.kill()
    } catch {
      // already gone
    }
    s.pty = null
    s.gaveUp = false
    s.agentCrashes = []
    spawnPty(s, cols, rows)
    return s
  }

  // A previous host that crashed can leave its shells and agents running; stop
  // exactly those (by the ids it recorded) so resumed agents do not collide.
  const leftover = readJson(pidsPath, { pids: [] })
  if (leftover.hostPid && leftover.hostPid !== process.pid && Array.isArray(leftover.pids)) {
    for (const pid of leftover.pids) {
      if (!Number.isInteger(pid)) continue
      if (process.platform === "win32") execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {})
      else {
        try {
          process.kill(pid)
        } catch {
          // already gone
        }
      }
    }
  }

  // Restore the saved sessions, or start with just main.
  const saved = readJson(listPath, [])
  if (!saved.some((x) => x.id === "main")) saved.unshift({ id: "main", label: "Main" })
  for (const x of saved) {
    if (!x || !x.id) continue
    make({ id: x.id, label: x.id === "main" ? "Main" : x.label, taskId: x.taskId ?? null, createdAt: x.createdAt, launch: x.launch !== false })
  }
  for (const s of sessions.values()) spawnPty(s)
  persist()

  // Which process in each shell is the agent; refreshed every few seconds.
  let probing = false
  async function probe() {
    if (probing) return
    probing = true
    try {
      const want = agentFor(readConfig().agentCommand)
      for (const s of sessions.values()) {
        if (!s.pty) {
          s.agentProc = null
          continue
        }
        const kids = await listChildren(s.pty.pid)
        if (kids === null || !s.pty) continue
        const prev = s.agentProc
        s.agentProc = (want && kids.find((k) => want.match.test(k.name))) || kids[0] || null
        if (s.agentProc) s.hadAgent = true
        if (prev && !s.agentProc) onAgentExit(s)
      }
      countQuestions()
    } finally {
      probing = false
    }
  }
  // The agent process went away. Decide whether that was on purpose; if not and
  // a run was in progress, start it again on the same conversation and tell it
  // to continue. Three tries in 15 minutes, then it stops and says so.
  function onAgentExit(s) {
    const control = readControl()
    const run = control.runs?.[s.id]
    const why = (() => {
      if (shuttingDown || s.closed) return "closed"
      if (Date.now() - s.lastInputAt < 20000) return "typed"
      if (control.paused) return "paused"
      if (LIMIT_RE.test(tail(s, 30))) return "limit"
      return "crash"
    })()
    if (why === "limit") {
      s.events.push({ at: new Date().toISOString(), text: "Agent stopped at a usage or rate limit." })
      appendMessage(root, `${s.label}: the agent stopped at a usage or rate limit. It will not be restarted automatically; start a run again once the limit resets.`, s.taskId ?? "worker")
      return
    }
    if (why !== "crash") return
    const now = Date.now()
    s.agentCrashes = s.agentCrashes.filter((t) => now - t < 15 * 60000)
    s.agentCrashes.push(now)
    if (s.agentCrashes.length > 3) {
      s.gaveUp = true
      s.events.push({ at: new Date().toISOString(), text: "Agent kept exiting; automatic restarts stopped." })
      appendMessage(root, `${s.label}: the agent exited ${s.agentCrashes.length} times in 15 minutes, so automatic restarts stopped. Check that terminal, then use Restart.`, s.taskId ?? "worker")
      return
    }
    const wait = 5000 * 2 ** (s.agentCrashes.length - 1)
    s.recovering = true
    s.events.push({ at: new Date().toISOString(), text: `Agent exited unexpectedly; restarting in ${wait / 1000}s.` })
    const active = Boolean(run && !run.limitHitAt && now - new Date(run.startedAt).getTime() < 3 * 3600000)
    setTimeout(() => recover(s, active), wait)
  }

  async function recover(s, continueRun) {
    try {
      if (s.closed || shuttingDown || readControl().paused) return
      ensure(s)
      s.launchedAt = 0
      if (!launchAgent(s)) return
      const start = Date.now()
      while (Date.now() - start < 40000) {
        await delay(1000)
        if (s.agentProc && Date.now() - s.lastActivity > 1500) break
      }
      if (!s.agentProc) {
        s.events.push({ at: new Date().toISOString(), text: "Restart attempt did not bring the agent back." })
        return
      }
      if (continueRun) {
        await delay(500)
        s.pty?.write(CONTINUE_PROMPT)
        await delay(800)
        s.pty?.write("\r")
      }
      s.lastRecoveryAt = new Date().toISOString()
      s.events.push({ at: s.lastRecoveryAt, text: continueRun ? "Agent restarted and asked to continue the run." : "Agent restarted." })
      appendMessage(root, `${s.label}: the agent exited unexpectedly and was restarted${continueRun ? " on the same conversation, then asked to continue the run" : ""}.`, s.taskId ?? "worker")
    } finally {
      s.recovering = false
    }
  }

  function tail(s, lines) {
    return stripAnsi(s.chunks.slice(-40).join("")).split(/\r?\n/).slice(-lines).join("\n")
  }

  // Open questions per terminal, for the tab badges.
  function countQuestions() {
    const counts = new Map()
    let names = []
    try {
      names = readdirSync(questionsDir).filter((n) => n.endsWith(".json"))
    } catch {
      names = []
    }
    for (const n of names) {
      const q = readJson(path.join(questionsDir, n), null)
      if (!q || q.status !== "open") continue
      const id = q.source === "terminal" ? (q.session ?? "main") : owner(q.taskId ?? null)
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    for (const s of sessions.values()) s.openQuestions = counts.get(s.id) ?? 0
  }

  setInterval(probe, 3000)
  probe()

  function stateOf(s) {
    if (!s.pty) return "off"
    if (!s.agentProc) return "no agent"
    return Date.now() - s.lastActivity < 8000 ? "running" : "idle"
  }

  function errorOf(s) {
    const lines = stripAnsi(s.chunks.slice(-60).join("")).split(/\r?\n/).slice(-40).join("\n")
    if (!s.agentProc && /is not recognized as (the name of a cmdlet|an internal or external command)|command not found/i.test(lines)) {
      return "The agent command was not found. Check the agent CLI in Settings, or install it."
    }
    if (/\b(session expired|login expired|please run \/login|not logged in)\b/i.test(lines)) {
      return "The agent CLI is signed out. Sign in inside the terminal."
    }
    if (/\b(invalid api key|401 unauthorized|authentication_error)\b/i.test(lines)) {
      return "The agent CLI rejected its credentials. Sign in again inside the terminal."
    }
    if (s.gaveUp) return "The agent kept exiting, so automatic restarts stopped. Use Restart once the cause is fixed."
    if (LIMIT_RE.test(lines.split(/\n/).slice(-15).join("\n"))) return "The agent hit a usage or rate limit."
    if (/Session ID [0-9a-f-]+ is already in use/i.test(lines) && !s.agentProc) {
      return "The agent's conversation id is already in use by another process."
    }
    return null
  }

  function summary(s) {
    return {
      id: s.id,
      label: s.label,
      taskId: s.taskId,
      state: stateOf(s),
      agent: s.agentProc ? { name: s.agentProc.name, pid: s.agentProc.pid } : null,
      error: errorOf(s),
      lastOutputAt: new Date(s.lastActivity).toISOString(),
      createdAt: s.createdAt,
      openQuestions: s.openQuestions ?? 0,
      runStartedAt: readControl().runs?.[s.id]?.startedAt ?? null,
      runLimitHitAt: readControl().runs?.[s.id]?.limitHitAt ?? null,
      recovering: s.recovering,
      lastRecoveryAt: s.lastRecoveryAt ?? null,
      restarts: s.agentCrashes.length + s.shellRestarts,
      events: s.events.slice(-5),
    }
  }

  return {
    get: (id) => sessions.get(id) ?? null,
    main: () => sessions.get("main"),
    all: () => [...sessions.values()],
    list: () => [...sessions.values()].map(summary),
    tail: (id, lines = 40) => {
      const s = sessions.get(id)
      return s ? tail(s, lines) : null
    },
    owner,
    create,
    close,
    restart,
    ensure,
    write: (id, data) => {
      const s = sessions.get(id)
      if (s) ensure(s).write(data)
    },
    // Keys typed by a person in the browser. Remembered so an agent the person
    // exits on purpose is not restarted by the watchdog.
    input: (id, data) => {
      const s = sessions.get(id)
      if (!s) return
      // Automatic replies make the program redraw, which is not the agent working.
      if (SYNTHETIC.test(data)) s.resizedAt = Date.now()
      else s.lastInputAt = Date.now()
      ensure(s).write(data)
    },
    shutdown: () => {
      shuttingDown = true
      for (const s of sessions.values()) {
        try {
          s.pty?.kill()
        } catch {
          // already gone
        }
      }
    },
    resize: (id, cols, rows) => {
      const s = sessions.get(id)
      if (!s || !cols || !rows) return
      if (s.cols !== cols || s.rows !== rows) s.resizedAt = Date.now()
      s.cols = cols
      s.rows = rows
      ensure(s).resize(cols, rows)
      s.questions.resize(cols, rows)
    },
    launchAgent: (id) => {
      const s = sessions.get(id)
      return s ? launchAgent(s) : false
    },
    replay: (id) => sessions.get(id)?.chunks.join("") ?? "",
    idleMs: (id) => Date.now() - (sessions.get(id)?.lastActivity ?? 0),
    agentRunning: (id) => Boolean(sessions.get(id)?.agentProc),
    onData: (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    summary,
    stateOf,
    errorOf,
  }
}

function taskLabel(taskId) {
  const parts = String(taskId).split("__")
  return parts.length >= 3 ? `${parts[1]}#${parts.slice(2).join("__")}` : String(taskId)
}

export function readText(file) {
  try {
    return readFileSync(file, "utf8")
  } catch {
    return ""
  }
}
