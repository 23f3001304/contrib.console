import { createRequire } from "node:module"
import { writeFileAtomic } from "./fsx.mjs"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync } from "node:fs"
import path from "node:path"

const require = createRequire(import.meta.url)
const { Terminal } = require("@xterm/headless")

const RULE = /^\s*[─━═-]{12,}\s*$/
const MENU_HINT = /enter to (confirm|select|submit)|esc to (cancel|go back)|↑\/↓|to navigate/i
const SELECTOR = /^(\s*)([❯›>])\s+(\S.*)$/
const TOOL_LINE = /^\s*●\s+[A-Z][\w-]*\(/
const SPINNER = /^\s*[✻✽✶✳✢·*]\s+\S/
const UP = "\x1b[A"
const DOWN = "\x1b[B"
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function keyOf(kind, question, options) {
  return createHash("sha1").update(`${kind}\n${question}\n${options.join("\n")}`).digest("hex").slice(0, 12)
}

const YES_NO = /^(do|does|did|should|shall|is|are|was|were|can|could|will|would|have|has|may|want)\b/i

// Pulls discrete choices out of a free-text question: a numbered or bulleted
// list just before the question, "A or B?", or a yes/no question.
export function choicesFrom(text, question) {
  const lines = text.split("\n").map((l) => l.trim())
  const listed = []
  for (const l of lines) {
    const m = /^(?:\(?([0-9]{1,2}|[a-dA-D])[.)]|[-*•])\s+(.{2,140})$/.exec(l)
    if (m) listed.push(m[2].replace(/[*_`]/g, "").replace(/\s*[:.]\s*$/, "").trim())
  }
  if (listed.length >= 2 && listed.length <= 6) return listed
  const last = question.split(/(?<=[.!?])\s+/).filter((x) => x.includes("?")).pop() ?? ""
  const body = last.replace(/\?\s*$/, "").trim()
  const at = body.toLowerCase().lastIndexOf(" or ")
  if (at > 0) {
    const left = body.slice(0, at).split(/\s*,\s*/)
    left[0] = left[0].replace(/^.*?\b(?:want|prefer|use|pick|choose|between|keep|go with|look at|target|be)\s+/i, "")
    const parts = left.concat(body.slice(at + 4)).map((x) => x.replace(/^(the|a|an)\s+/i, "").trim()).filter((x) => x.length >= 2 && x.length <= 60)
    if (parts.length >= 2 && parts.length <= 5 && !YES_NO.test(parts[0])) return parts
  }
  if (YES_NO.test(last.trim())) return ["Yes", "No"]
  return []
}

function firstTextCol(text) {
  const m = /\S/.exec(text)
  return m ? m.index : -1
}

// Watches the worker's terminal through a headless xterm screen. When the agent
// stops on a question, it is written to pipeline/questions so the dashboard can
// answer it; answers are typed back into the terminal or sent as a prompt.
export function createQuestionWatcher({ root, write, getIdleMs, isAgentRunning, session = { id: "main", taskId: null, isMain: true }, ownsTask = () => true, transcript = () => null }) {
  // A terminal question belongs to the session whose screen showed it; older
  // files without a session belong to main.
  const mine = (q) => (q.session ?? "main") === session.id
  const dir = path.join(root, "pipeline", "questions")
  const digestPath = path.join(root, "pipeline", "answers.md")
  let term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true, scrollback: 2000 })
  let missing = 0
  let delivering = false
  const misses = new Map()

  function screen() {
    const b = term.buffer.active
    const out = []
    for (let y = b.viewportY; y < b.viewportY + term.rows; y++) {
      const line = b.getLine(y)
      if (!line) {
        out.push({ text: "", dim: false })
        continue
      }
      let any = false
      let allDim = true
      for (let x = 0; x < line.length; x++) {
        const cell = line.getCell(x)
        const ch = cell?.getChars()
        if (ch && ch.trim()) {
          any = true
          if (!cell.isDim()) allDim = false
        }
      }
      out.push({ text: line.translateToString(true), dim: any && allDim })
    }
    return out
  }

  function detectMenu(lines) {
    let hint = -1
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 25); i--) {
      if (MENU_HINT.test(lines[i].text)) {
        hint = i
        break
      }
    }
    if (hint < 0) return null
    let sel = -1
    for (let i = hint - 1; i >= Math.max(0, hint - 20); i--) {
      if (SELECTOR.test(lines[i].text) && !RULE.test(lines[i].text)) {
        sel = i
        break
      }
    }
    if (sel < 0) return null
    const m = SELECTOR.exec(lines[sel].text)
    const rest = lines[sel].text.slice(m[1].length + 1)
    const textCol = m[1].length + 1 + (rest.length - rest.trimStart().length)
    const isOption = (i) => {
      const t = lines[i].text
      if (!t.trim()) return false
      if (SELECTOR.test(t)) return true
      return firstTextCol(t) === textCol
    }
    let start = sel
    while (start - 1 >= 0 && isOption(start - 1)) start--
    let end = sel
    while (end + 1 < hint && (isOption(end + 1) || (lines[end + 1].text.trim() && firstTextCol(lines[end + 1].text) > textCol))) end++
    const rows = []
    let selectedRow = 0
    for (let i = start; i <= end; i++) {
      const t = lines[i].text
      const sm = SELECTOR.exec(t)
      if (!sm && firstTextCol(t) !== textCol) continue
      if (sm) selectedRow = rows.length
      rows.push((sm ? sm[3] : t.trim()).replace(/^\d+[.)]\s+/, "").trim())
    }
    const freeTextRow = rows.findIndex((r) => /^type something/i.test(r))
    const options = rows.filter((r) => !/^(type something|chat about this)/i.test(r))
    if (options.length < 2) return null
    const selectedIndex = Math.max(0, options.indexOf(rows[selectedRow]))
    const qLines = []
    for (let i = start - 1; i >= 0 && qLines.length < 10; i--) {
      const t = lines[i].text
      if (RULE.test(t)) break
      if (!t.trim()) {
        if (qLines.length && !lines[i - 1]?.text.trim()) break
        qLines.unshift("")
        continue
      }
      qLines.unshift(t.trim())
    }
    const question = qLines.filter((l) => !/^\s*(\[[ x]\]|☐|☒|□)\s/.test(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim()
    if (!question) return null
    return { kind: "menu", question, options, selectedIndex, rows, selectedRow, freeText: freeTextRow >= 0, freeTextRow }
  }

  function detectText(lines) {
    let bottomRule = -1
    let topRule = -1
    for (let i = lines.length - 1; i >= 0; i--) {
      if (RULE.test(lines[i].text)) {
        if (bottomRule < 0) bottomRule = i
        else {
          topRule = i
          break
        }
      }
    }
    if (topRule < 0) return null
    const input = lines.slice(topRule + 1, bottomRule)
    const typed = input.some((l) => {
      const t = l.text.replace(/^\s*>\s?/, "").trim()
      return t && !l.dim
    })
    if (typed) return null
    const hint = input
      .map((l) => l.text.replace(/^\s*>\s?/, "").trim())
      .filter(Boolean)
      .join(" ")
      .trim()
    const suggestion = hint && !/^try "/i.test(hint) ? hint : undefined
    let head = -1
    for (let i = topRule - 1; i >= 0; i--) {
      const t = lines[i].text
      if (/^\s*●\s/.test(t)) {
        if (TOOL_LINE.test(t)) return null
        head = i
        break
      }
    }
    if (head < 0) return null
    const body = []
    for (let i = head; i < topRule; i++) {
      const t = lines[i].text
      if (i > head && (SPINNER.test(t) || /^\s*●\s/.test(t) || /^\s*>\s/.test(t))) break
      body.push(i === head ? t.replace(/^\s*●\s/, "") : t.trim())
    }
    const text = body.join("\n").replace(/([^\n])\n(?=[a-z0-9(])/g, "$1 ").replace(/\n{3,}/g, "\n\n").trim()
    const tail = text.split("\n").filter((l) => l.trim()).slice(-3)
    if (!tail.some((l) => /\?["')\]]*\s*$/.test(l))) return null
    const paras = text.split(/\n\s*\n/)
    const question = text.length <= 500 ? text : paras.filter((p) => /\?/.test(p)).slice(-2).join("\n\n") || paras.at(-1)
    return { kind: "text", question, context: text.length > 500 ? text : undefined, options: [], choices: choicesFrom(text, question), suggestion }
  }

  function detect() {
    const lines = screen()
    return detectMenu(lines) ?? detectText(lines)
  }

  function readAll() {
    let names = []
    try {
      names = readdirSync(dir)
    } catch {
      return []
    }
    const out = []
    for (const name of names) {
      if (!name.endsWith(".json")) continue
      try {
        out.push({ file: path.join(dir, name), q: JSON.parse(readFileSync(path.join(dir, name), "utf8")) })
      } catch {
        // half-written file, next scan picks it up
      }
    }
    return out
  }

  function save(file, q) {
    mkdirSync(dir, { recursive: true })
    writeFileAtomic(file, JSON.stringify(q, null, 2))
  }

  function writeDigest(all) {
    const answered = all
      .map((e) => e.q)
      .filter((q) => q.answer && (q.status === "answered" || q.deliveredAt))
      .sort((a, b) => ((a.answeredAt || "") < (b.answeredAt || "") ? -1 : 1))
    const body = answered.length
      ? answered
          .map((q) => `- **Q** (${q.taskId || "general"}, ${(q.answeredAt || "").slice(0, 10)}): ${q.question.replace(/\s+/g, " ").slice(0, 400)}\n  **A:** ${q.answer.replace(/\s+/g, " ")}`)
          .join("\n")
      : "No answers yet."
    const text = `# Answers from the human\n\nDecisions given in the dashboard. Treat them as standing instructions in this and later runs, and do not ask them again.\n\n${body}\n`
    let prev = ""
    try {
      prev = readFileSync(digestPath, "utf8")
    } catch {
      // first write
    }
    if (prev !== text) {
      try {
        writeFileAtomic(digestPath, text)
      } catch {
        // pipeline dir missing; the setup step creates it
      }
    }
  }

  // An answer typed into a job's agent whose conversation was then lost (the
  // process restarted before it was saved, or the answer went elsewhere) is
  // marked delivered but was never acted on. If the job's saved conversation
  // has no delivery prompt naming it, send it again.
  const LOST_AFTER_MS = 90_000
  const RECENT_MS = 3 * 24 * 3600_000
  const heard = new Set()
  function redeliverLost(all) {
    if (!session.taskId || !isAgentRunning() || getIdleMs() < 5000) return
    const candidates = all.filter((e) => {
      const q = e.q
      if (q.source === "terminal" || q.status !== "answered" || !q.deliveredAt || heard.has(q.id)) return false
      if (String(q.taskId ?? "").replace(/^plan-/, "") !== session.taskId || (q.redelivered ?? 0) >= 2) return false
      const age = Date.now() - Date.parse(q.deliveredAt)
      return age > LOST_AFTER_MS && age < RECENT_MS
    })
    if (!candidates.length) return
    const text = transcript()
    if (text === null) return
    for (const e of candidates) {
      const q = e.q
      const said = new RegExp(`in the dashboard \\([^)]*\\b${q.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text)
      if (said) {
        heard.add(q.id)
        continue
      }
      q.redelivered = (q.redelivered ?? 0) + 1
      delete q.deliveredAt
      delete q.appliedAt
      save(e.file, q)
    }
  }

  async function deliver(all, current, idle) {
    redeliverLost(all)
    const pending = all.filter((e) => e.q.status === "answered" && !e.q.deliveredAt)
    if (!pending.length) return
    const now = new Date().toISOString()
    for (const e of pending.filter((p) => p.q.source === "terminal" && mine(p.q))) {
      const q = e.q
      const shown = current && keyOf(current.kind, current.question, current.options) === q.key
      if (!shown) {
        if (!idle) continue
        const n = (misses.get(q.id) ?? 0) + 1
        misses.set(q.id, n)
        if (n < 3) continue
        misses.delete(q.id)
        q.status = "closed"
        q.note = "the prompt was no longer on the terminal screen"
        save(e.file, q)
        continue
      }
      misses.delete(q.id)
      if (q.kind === "menu") {
        const custom = !q.options.includes(q.answer)
        const target = custom ? current.freeTextRow : current.rows.indexOf(q.answer)
        if (target < 0) continue
        const diff = target - current.selectedRow
        for (let i = 0; i < Math.abs(diff); i++) {
          write(diff > 0 ? DOWN : UP)
          await delay(120)
        }
        await delay(200)
        write("\r")
        if (custom) {
          await delay(700)
          write(q.answer.replace(/\s*\n\s*/g, " "))
          await delay(800)
          write("\r")
        }
      } else {
        write(q.answer.replace(/\s*\n\s*/g, " "))
        await delay(800)
        write("\r")
      }
      q.deliveredAt = now
      save(e.file, q)
      return
    }
    const agentAnswers = pending.filter((p) => p.q.source !== "terminal" && ownsTask(p.q.taskId ?? null))
    if (!agentAnswers.length || getIdleMs() < 5000 || (current && current.kind === "menu")) return
    if (!isAgentRunning()) return
    const ids = agentAnswers.map((e) => e.q.id)
    const prompt =
      `I answered ${ids.length === 1 ? "a question" : `${ids.length} questions`} in the dashboard (${ids.join(", ")}). ` +
      `Read each file in pipeline/questions with that id, set appliedAt on it, and continue the run per WORKER.md from where you stopped, following the answers. ` +
      `pipeline/answers.md lists every answer so far. Do not push.`
    write(prompt)
    await delay(800)
    write("\r")
    for (const e of agentAnswers) {
      e.q.deliveredAt = now
      save(e.file, e.q)
    }
  }

  async function scan() {
    if (delivering) return
    delivering = true
    try {
      const all = readAll()
      const idle = getIdleMs() >= 4000
      const current = idle ? detect() : null
      const openTerminal = all.filter((e) => e.q.source === "terminal" && e.q.status === "open" && mine(e.q))
      if (current) {
        missing = 0
        const key = keyOf(current.kind, current.question, current.options)
        const recent = (e) =>
          e.q.status === "open" ||
          (e.q.status === "answered" && (!e.q.deliveredAt || Date.now() - new Date(e.q.deliveredAt).getTime() < 60_000))
        if (!all.some((e) => e.q.source === "terminal" && mine(e.q) && e.q.key === key && recent(e))) {
          const at = new Date()
          const id = `t-${at.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14)}-${key.slice(0, 6)}${session.isMain ? "" : `-${session.id.replace(/[^a-z0-9]/gi, "").slice(-8)}`}`
          save(path.join(dir, `${id}.json`), {
            id,
            key,
            source: "terminal",
            kind: current.kind,
            question: current.question,
            context: current.context,
            options: current.kind === "menu" ? current.options : current.choices,
            selectedIndex: current.selectedIndex,
            freeText: current.kind === "menu" ? current.freeText : true,
            suggestion: current.suggestion,
            taskId: session.taskId ?? null,
            session: session.id,
            askedAt: at.toISOString(),
            status: "open",
          })
        }
        for (const e of openTerminal) {
          if (e.q.key === key && current.suggestion && e.q.suggestion !== current.suggestion) {
            e.q.suggestion = current.suggestion
            save(e.file, e.q)
          }
          if (e.q.key !== key && e.q.status === "open") {
            e.q.status = "closed"
            e.q.note = "answered in the terminal"
            save(e.file, e.q)
          }
        }
      } else if (openTerminal.length) {
        missing += 1
        if (missing >= 3) {
          for (const e of openTerminal) {
            e.q.status = "closed"
            e.q.note = "answered in the terminal"
            save(e.file, e.q)
          }
          missing = 0
        }
      }
      await deliver(readAll(), current, idle)
      if (session.isMain) writeDigest(readAll())
    } catch (err) {
      console.error(`[questions] ${err.message}`)
    } finally {
      delivering = false
    }
  }

  const timer = setInterval(scan, 2000)

  return {
    dispose() {
      clearInterval(timer)
      term.dispose()
    },
    feed(data) {
      term.write(data)
    },
    resize(cols, rows) {
      if (cols > 0 && rows > 0) term.resize(cols, rows)
    },
    reset(cols, rows) {
      term.dispose()
      term = new Terminal({ cols: cols || 80, rows: rows || 24, allowProposedApi: true, scrollback: 2000 })
    },
  }
}
