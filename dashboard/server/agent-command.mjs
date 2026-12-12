import { existsSync, readFileSync, mkdirSync } from "node:fs"
import { writeFileAtomic } from "./fsx.mjs"
import os from "node:os"
import path from "node:path"
import crypto from "node:crypto"
import { exec } from "node:child_process"

// Known agent CLIs. Only flags that each CLI documents are added; anything not
// listed here runs exactly as typed. `resume` adds a stable conversation id so
// a restarted terminal continues the same agent session where the CLI supports it.
export const AGENTS = [
  {
    id: "claude",
    match: /\bclaude(\.exe)?\b/i,
    bypass: "--permission-mode bypassPermissions",
    // --session-id only creates a conversation; an existing one needs --resume.
    resume: (id, root) => (existsSync(claudeTranscript(root, id)) ? `--resume ${id}` : `--session-id ${id}`),
  },
  { id: "agy", match: /\bagy(\.exe)?\b/i, bypass: "--dangerously-skip-permissions --sandbox", resume: (id) => `--conversation ${id}` },
  { id: "codex", match: /\bcodex(\.exe)?\b/i, bypass: "--full-auto" },
  { id: "gemini", match: /\bgemini(\.exe)?\b/i, bypass: "--yolo" },
  { id: "aider", match: /\baider(\.exe)?\b/i, bypass: "--yes-always" },
]

// When the dashboard was started from inside another Claude Code session, its
// session markers would leak into every agent terminal: each agent would then
// think it is that session's child (no saved transcripts, so no resume and no
// Runs detail). Agents get the environment without them.
const PARENT_SESSION_VAR = /^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_.*|CLAUDE_PREVIEW_.*|MCP_SERVER_CONNECTION_BATCH_SIZE|MCP_CONNECTION_NONBLOCKING)$/

export function agentEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !PARENT_SESSION_VAR.test(k)))
}

export function agentFor(cmd) {
  return AGENTS.find((a) => a.match.test(cmd || "")) ?? null
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return fallback
  }
}

function claudeTranscript(root, id) {
  const slug = path.resolve(root).replace(/[^a-zA-Z0-9]/g, "-")
  return path.join(os.homedir(), ".claude", "projects", slug, `${id}.jsonl`)
}

// The saved transcript of a terminal's agent conversation, where the CLI keeps
// one we can find (Claude Code); null otherwise.
export function conversationFile(root, cfg, sessionId) {
  const agent = agentFor(cfg.agentCommand)
  if (agent?.id !== "claude") return null
  const id = sessionConversation(root, agent.id, sessionId, false)
  return id ? claudeTranscript(root, id) : null
}

// The agent conversation id for one terminal session. Main keeps the top-level
// keys ({claude: id}) that other readers use; other sessions live under "sessions".
export function sessionConversation(root, agentId, sessionId = "main", create = true) {
  const file = path.join(root, "pipeline", "worker-session.json")
  const map = readJson(file, {})
  const slot = sessionId === "main" ? map : ((map.sessions ??= {})[sessionId] ??= {})
  if (!slot[agentId] && create) {
    slot[agentId] = crypto.randomUUID()
    try {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileAtomic(file, JSON.stringify(map, null, 2))
    } catch {
      // the id is still used for this launch
    }
  }
  return slot[agentId] ?? null
}

// Builds the launch line from pipeline/schedule.json, the same way for the
// scheduler and for each terminal's auto-start.
export const MANAGER_PROMPT =
  "You are the contrib.console manager in the Main terminal. You do not do job work yourself: every issue, map request and PR comment runs in an agent terminal of its own. Read MANAGER.md before acting, and use node scripts/agents.mjs to see and manage the other agents."

// Main's agent is the manager. The first launch in that role starts a fresh
// conversation, so worker history from before does not blur the role; the
// old id is kept in worker-session.json.
function managerConversation(root, agentId) {
  const file = path.join(root, "pipeline", "worker-session.json")
  const map = readJson(file, {})
  if (map.mainRole === "manager" && map[agentId]) return
  if (map[agentId]) map[`${agentId}BeforeManager`] = map[agentId]
  map[agentId] = crypto.randomUUID()
  map.mainRole = "manager"
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileAtomic(file, JSON.stringify(map, null, 2))
  } catch {
    // retried on the next launch
  }
}

export function buildAgentCommand(root, cfg, sessionId = "main") {
  const base = (cfg.agentCommand || "").trim()
  if (!base) return null
  const agent = agentFor(base)
  let cmd = base
  if (sessionId === "main" && agent?.id === "claude") {
    managerConversation(root, agent.id)
    if (!/--append-system-prompt/.test(cmd)) cmd += ` --append-system-prompt "${MANAGER_PROMPT}"`
  }
  if (agent && cfg.bypassPermissions !== false && agent.bypass) {
    const first = agent.bypass.split(" ")[0]
    if (!cmd.toLowerCase().includes(first.toLowerCase())) cmd += ` ${agent.bypass}`
  }
  if (agent?.resume) {
    const id = sessionConversation(root, agent.id, sessionId)
    const extra = agent.resume(id, root)
    if (!cmd.toLowerCase().includes(extra.split(" ")[0])) cmd += ` ${extra}`
  }
  return cmd
}

// Child processes of the terminal's shell. This is how the host knows an agent
// is running, for any CLI, without reading the screen.
const IGNORE = /^(conhost|openconsole|cmd|powershell|pwsh|wsl|bash|sh|zsh)(\.exe)?$/i

export function listChildren(pid) {
  return new Promise((resolve) => {
    if (!pid) return resolve([])
    const cmd =
      process.platform === "win32"
        ? `powershell -NoProfile -NonInteractive -Command "Get-CimInstance Win32_Process -Filter 'ParentProcessId=${Number(pid)}' | ForEach-Object { $_.ProcessId.ToString() + ' ' + $_.Name }"`
        : `ps -o pid=,comm= --ppid ${Number(pid)}`
    exec(cmd, { timeout: 8000, windowsHide: true }, (err, stdout) => {
      if (err && !stdout) return resolve(null)
      const out = String(stdout)
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          const [p, ...name] = l.split(/\s+/)
          return { pid: Number(p), name: name.join(" ") }
        })
        .filter((c) => c.pid && !IGNORE.test(path.basename(c.name)))
      resolve(out)
    })
  })
}
