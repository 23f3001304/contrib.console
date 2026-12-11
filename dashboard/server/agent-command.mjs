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
export function buildAgentCommand(root, cfg, sessionId = "main") {
  const base = (cfg.agentCommand || "").trim()
  if (!base) return null
  const agent = agentFor(base)
  let cmd = base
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
