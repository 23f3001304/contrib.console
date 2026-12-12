import { existsSync, readFileSync, readdirSync, unlinkSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { writeFileAtomic } from "./fsx.mjs"
import { buildAgentCommand, readJson as readJsonFile } from "./agent-command.mjs"
import path from "node:path"

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

const DEFAULT_PROMPT =
  "Start a worker run per WORKER.md: take the top approved or queued issue, make one small change (max 50 lines, max 2 files), write a commit review for me, then stop. Do not push. You are granted full permission to read/write/modify any file within the scoped directory by default. If you need any tool, pull and install it directly within the scoped directory (e.g., .tools/) and invoke its binary directly by path; do not run global installs or modify the system PATH."

const QUESTIONS_NOTE =
  " Read pipeline/answers.md first: it holds my answers to earlier questions, and they still apply. If you need a decision from me, write it to pipeline/questions per WORKER.md instead of only asking in the terminal."
const PLAN_NOTE =
  " Plan first: before you edit any file for a task, write pipeline/plans/<taskId>.md (goal, the files you will change and why, the approach, how you will check it, risks) and a question file in pipeline/questions with kind \"plan\", the taskId, planPath, question \"Approve the plan for <issue>?\" and options [\"Approve plan\", \"Revise plan\"], then stop and wait. Implement only after the answer approves it; if I ask for a revision, rewrite the plan and ask again. Skip this only when an approved plan for that task already exists and your change stays inside it."
const KEYS = { esc: "\x1b", "ctrl+c": "\x03" }

const RESUME_PROMPT =
  "A commit review was just answered in the dashboard. Apply the newest response in pipeline/responses now, per WORKER.md: if it is approve, continue toward the issue with the next small commit (or finish the task if that was the final commit); if it is changes-requested, make the requested change as one new small reviewed commit. Then write the new review and stop. Do not push."

const ACTIVE = ["selected", "cloning", "in-progress", "changes-requested"]
const DONE = ["approved", "pushed", "pr-open"]

// Drives scheduled and on-demand runs by typing into terminal sessions. With
// parallel runs off, everything goes to the main terminal. With them on, each
// queued task gets its own terminal and its own agent, up to maxParallel.
// Runs inside the worker host, so it works with no browser open.
export function startScheduler({ root, sessions }) {
  const lastCommand = new Map()
  const configPath = path.join(root, "pipeline", "schedule.json")
  const statePath = path.join(root, "pipeline", "schedule-state.json")
  const triggerPath = path.join(root, "pipeline", "schedule-trigger.json")
  const resumePath = path.join(root, "pipeline", "resume-trigger.json")
  // One file per answered review, so answering two reviews at once loses neither.
  const resumeDir = path.join(root, "pipeline", "resume")
  const controlPath = path.join(root, "pipeline", "worker-control.json")
  const messagesPath = path.join(root, "pipeline", "messages.json")
  const queueDir = path.join(root, "pipeline", "queue")
  const mapRequestDir = path.join(root, "pipeline", "map-requests")
  const prFeedbackDir = path.join(root, "pipeline", "pr-feedback")

  const readJson = (file, fallback) => {
    try {
      return JSON.parse(readFileSync(file, "utf8"))
    } catch {
      return fallback
    }
  }
  const state = readJson(statePath, { firedDay: {}, lastIntervalFire: null })
  const saveState = () => {
    try {
      writeFileAtomic(statePath, JSON.stringify(state, null, 2))
    } catch {
      // pipeline not ready; retried on the next tick
    }
  }
  const record = (patch) => {
    Object.assign(state, patch)
    saveState()
  }
  let busy = false

  const localDay = (d = new Date()) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  const tasks = () => {
    try {
      return readdirSync(queueDir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => readJson(path.join(queueDir, f), null))
        .filter((t) => t && t.taskId)
    } catch {
      return []
    }
  }
  const activeTasks = () =>
    tasks()
      .filter((t) => ACTIVE.includes(t.status))
      .sort((a, b) => String(a.selectedAt ?? "").localeCompare(String(b.selectedAt ?? "")))

  const worktreeOf = (taskId) => path.join(root, "repos", ".worktrees", taskId)
  const cloneOf = (taskId) => {
    const [owner, name] = taskId.split("__")
    return path.join(root, "repos", `${owner}__${name}`)
  }

  function taskNote(taskId) {
    const [owner, name] = taskId.split("__")
    const clone = `repos/${owner}__${name}`
    let p = ""
    {
      p += ` Work only on task ${taskId} (its queue file is pipeline/queue/${taskId}.json). Other agents are working on the other queued issues in their own terminals at the same time, often in the same repo: do not touch their branches, worktrees, plans or reviews.`
      p += ` The shared clone ${clone} must stay on the branch it is on: never check out, switch, reset or edit files there. Do all your work in a worktree of your own: git -C ${clone} worktree add ../.worktrees/${taskId} -b <your branch> <base branch> (drop -b if the branch already exists), then edit, lint, test and commit only inside repos/.worktrees/${taskId}. Commits there land on your branch in the shared repo, which is where I review and push from. If ${clone} does not exist yet, create the file ${clone}.cloning before cloning and delete it after; if that file already exists, another agent is cloning, so wait for it to disappear.`
    }
    return p
  }

  function promptFor(cfg, taskId, extra = "") {
    let p = (cfg.prompt && cfg.prompt.trim()) || DEFAULT_PROMPT
    if (taskId) p += taskNote(taskId) + extra
    if (cfg.planApproval !== false) p += PLAN_NOTE
    return p + QUESTIONS_NOTE
  }

  const readControl = () => readJson(controlPath, { paused: false })
  const saveControl = (c) => {
    try {
      writeFileAtomic(controlPath, JSON.stringify(c, null, 2))
    } catch {
      // retried on the next tick
    }
  }
  function note(text, taskId = "worker") {
    const list = readJson(messagesPath, [])
    list.push({ taskId, at: new Date().toISOString(), text })
    try {
      writeFileAtomic(messagesPath, JSON.stringify(list, null, 2))
    } catch {
      // messages are best effort
    }
  }
  async function interrupt(id, cfg) {
    const key = KEYS[cfg?.interruptKey] ?? KEYS.esc
    sessions.write(id, key)
    await delay(300)
    sessions.write(id, key)
  }
  function markRunStart(id, text) {
    const c = readControl()
    const runs = { ...(c.runs ?? {}), [id]: { startedAt: new Date().toISOString(), prompt: text.slice(0, 120) } }
    saveControl({ ...c, runs, runStartedAt: runs.main?.startedAt ?? c.runStartedAt, runPrompt: text.slice(0, 120), limitHitAt: undefined })
  }

  // Pause, stop and the per-run time limit, applied to every terminal.
  async function controls() {
    const control = readControl()
    const cfg = readJson(configPath, {})
    const all = sessions.all()
    if (control.stopRequestedAt && control.stopHandledAt !== control.stopRequestedAt) {
      for (const s of all) if (sessions.agentRunning(s.id)) await interrupt(s.id, cfg)
      await delay(800)
      for (const s of all) {
        if (s.id === "main") sessions.restart("main")
        else sessions.close(s.id)
      }
      saveControl({ ...readControl(), stopHandledAt: control.stopRequestedAt, pauseHandledAt: readControl().pausedAt, runStartedAt: undefined, runs: {} })
      note("Stopped from the dashboard. Task terminals were closed and the main terminal restarted; nothing new runs until you resume.")
      return true
    }
    if (control.paused && control.pausedAt && control.pauseHandledAt !== control.pausedAt) {
      const busyNow = all.filter((s) => sessions.agentRunning(s.id) && sessions.idleMs(s.id) < 5000)
      for (const s of busyNow) await interrupt(s.id, cfg)
      saveControl({ ...readControl(), pauseHandledAt: control.pausedAt })
      note(
        `Paused from the dashboard.${busyNow.length ? ` Interrupted: ${busyNow.map((s) => s.label).join(", ")}.` : ""} No scheduled or queued runs start until you resume.`,
      )
    }
    const max = Number(cfg.maxMinutes) || 0
    if (max > 0) {
      const runs = { ...(readControl().runs ?? {}) }
      let changed = false
      for (const [id, run] of Object.entries(runs)) {
        if (!sessions.get(id)) {
          delete runs[id]
          changed = true
          continue
        }
        if (run.limitHitAt) continue
        if ((Date.now() - new Date(run.startedAt).getTime()) / 60000 < max) continue
        if (sessions.idleMs(id) < 20000) {
          await interrupt(id, cfg)
          await delay(1500)
          await typePrompt(
            id,
            `Time limit of ${max} minutes reached for this run. Stop working on code now. Write a short message to pipeline/messages.json per WORKER.md saying what is done and what is left, then stop.`,
          )
          note(`Run in ${sessions.get(id).label} interrupted after the ${max} minute limit. The agent was asked to record its progress.`, sessions.get(id).taskId ?? "worker")
        }
        runs[id] = { ...run, limitHitAt: new Date().toISOString() }
        changed = true
      }
      if (changed) saveControl({ ...readControl(), runs, limitHitAt: runs.main?.limitHitAt ?? readControl().limitHitAt })
    }
    return control.paused === true
  }

  async function typePrompt(id, text) {
    sessions.write(id, text)
    await delay(800)
    sessions.write(id, "\r")
  }

  // Starts the configured agent in one terminal if none is running, waits until
  // its screen settles, then types the prompt. Never answers the agent's own prompts.
  async function launch(id, cfg, promptText) {
    const cmd = buildAgentCommand(root, cfg, id)
    if (!cmd) {
      note("No agent command is set in Settings > Automation, so the run did not start.")
      return false
    }
    const err = sessions.get(id) ? sessions.summary(sessions.get(id)).error : null
    if (err && /usage or rate limit|kept exiting/.test(err)) {
      note(`${sessions.get(id).label}: run not started. ${err}`, sessions.get(id).taskId ?? "worker")
      return false
    }
    markRunStart(id, promptText)
    if (sessions.agentRunning(id)) {
      const prev = lastCommand.get(id)
      if (prev && prev !== cmd) {
        sessions.restart(id)
        await delay(2500)
      } else {
        await typePrompt(id, promptText)
        lastCommand.set(id, cmd)
        return true
      }
    }
    // A fresh terminal starts its agent by itself after a moment; launchAgent
    // only types the command if that has not happened.
    const start = Date.now()
    await delay(3000)
    sessions.launchAgent(id)
    lastCommand.set(id, cmd)
    while (Date.now() - start < 35000) {
      await delay(700)
      if (sessions.agentRunning(id) && sessions.idleMs(id) > 1500) break
    }
    if (!sessions.agentRunning(id)) {
      note(`The agent did not start in ${sessions.get(id)?.label ?? id} after typing "${cfg.agentCommand}". Check that terminal for an error.`)
      return false
    }
    await delay(500)
    await typePrompt(id, promptText)
    return true
  }

  // One run: one short-lived agent per active task, each in its own terminal,
  // plus one per pending map request or PR comment. Main only coordinates.
  async function runAll(cfg, slot) {
    const side = await spawnSide(cfg, newWork().filter((i) => i.kind !== "task"))
    const work = activeTasks()
    if (work.length) {
      const limit = Math.max(1, Math.min(8, Number(cfg.maxParallel) || 3))
      // A task terminal whose agent is alive is mid-task (working, or waiting on
      // a plan, question or review): leave it alone and count it as a used slot.
      // A run that stopped at the time limit is not mid-task: Run now continues it.
      const runs = readControl().runs ?? {}
      const stopped = new Set(
        sessions
          .all()
          .filter((s) => s.taskId && runs[s.id]?.limitHitAt)
          .map((s) => s.taskId),
      )
      // Only terminals working on an active task use a slot; one waiting for a
      // review or a PR is parked and leaves its slot free.
      const activeIds = new Set(work.map((t) => t.taskId))
      const held = new Set(
        sessions
          .all()
          .filter((s) => s.taskId && activeIds.has(s.taskId) && sessions.agentRunning(s.id) && !stopped.has(s.taskId))
          .map((s) => s.taskId),
      )
      const fresh = work.filter((t) => !held.has(t.taskId)).slice(0, Math.max(0, limit - held.size))
      const results = await Promise.all(
        fresh.map(async (t) => {
          const s = sessions.create({ taskId: t.taskId })
          const more = stopped.has(t.taskId)
            ? " Your last run on this task stopped at the time limit. Your progress note is in pipeline/messages.json and your work is in your worktree: continue from there."
            : ""
          return (await launch(s.id, cfg, promptFor(cfg, t.taskId, more))) ? "started" : "failed"
        }),
      )
      const started = results.filter((r) => r === "started").length
      const waiting = work.length - held.size - fresh.length
      const result =
        `${started} started` +
        (held.size ? `, ${held.size} already running` : "") +
        (waiting > 0 ? `, ${waiting} waiting for a free terminal` : "")
      record({ lastRun: { at: new Date().toISOString(), slot, result: result + (side ? `, ${side} side jobs` : "") } })
      return started > 0 || held.size > 0 || side > 0
    }
    record({ lastRun: { at: new Date().toISOString(), slot, result: side ? `${side} side jobs started` : "nothing to do" } })
    return side > 0
  }

  // Task terminals close themselves once their task is finished and quiet.
  function tidy() {
    const byId = new Map(tasks().map((t) => [t.taskId, t]))
    // A map request being generated still belongs to its agent.
    const pendingSide = new Set(newWork().filter((i) => i.kind !== "task").map((i) => i.sideId))
    for (const e of listJson(mapRequestDir)) {
      const r = e.data.repo ?? {}
      if (e.data.status === "generating" && r.owner && r.name) pendingSide.add(`map__${r.owner}__${r.name}`)
    }
    const asking = new Set(
      listJson(path.join(root, "pipeline", "questions"))
        .filter((e) => e.data.status === "open" || (e.data.status === "answered" && !e.data.appliedAt))
        .map((e) => e.data.taskId),
    )
    let freed = false
    for (const s of sessions.all()) {
      if (s.id === "main" || !s.taskId) continue
      if (isSide(s.taskId)) {
        if (!pendingSide.has(s.taskId) && !asking.has(s.taskId) && sessions.idleMs(s.id) > 60000) {
          sessions.close(s.id)
          freed = true
        }
        continue
      }
      const t = byId.get(s.taskId)
      if ((!t || DONE.includes(t.status)) && sessions.idleMs(s.id) > 120000) {
        sessions.close(s.id)
        freed = true
        removeWorktree(s.taskId)
      }
    }
    return freed
  }

  // A finished task's worktree goes once its work is committed. The branch
  // stays in the shared clone, which is where pushes and PRs come from.
  function removeWorktree(taskId) {
    const dir = worktreeOf(taskId)
    if (!existsSync(dir)) return
    try {
      const dirty = execFileSync("git", ["-C", dir, "status", "--porcelain"], { encoding: "utf8", windowsHide: true }).trim()
      if (dirty) return
      execFileSync("git", ["-C", cloneOf(taskId), "worktree", "remove", dir], { windowsHide: true })
    } catch {
      // Left in place; nothing depends on it being gone.
    }
  }

  // Which terminal answers a task's review: its own terminal if it has one or
  // had one (its conversation is kept), otherwise main.
  function terminalForTask(taskId, cfg) {
    if (!taskId) return "main"
    const open = sessions.all().find((s) => s.taskId === taskId)
    if (open) return open.id
    void cfg
    return sessions.create({ taskId }).id
  }

  function pendingResumes() {
    const out = []
    let names = []
    try {
      names = readdirSync(resumeDir).filter((n) => n.endsWith(".json"))
    } catch {
      // none yet
    }
    for (const n of names) {
      const file = path.join(resumeDir, n)
      const r = readJson(file, null)
      if (r) out.push({ ...r, file })
    }
    const legacy = readJson(resumePath, null)
    if (legacy) out.push({ ...legacy, file: resumePath })
    return out.sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")))
  }

  // Work added in the dashboard since the last look: newly queued issues, map
  // requests and PR comments. Each item is keyed by its own timestamp, so it
  // starts a run once; queueing the same issue again counts as new.
  const listJson = (dir) => {
    try {
      return readdirSync(dir)
        .filter((n) => n.endsWith(".json"))
        .map((n) => ({ name: n, file: path.join(dir, n), data: readJson(path.join(dir, n), null) }))
        .filter((e) => e.data)
    } catch {
      return []
    }
  }
  function newWork() {
    const items = []
    for (const t of tasks()) {
      if (t.status === "selected") items.push({ key: `queue:${t.taskId}:${t.selectedAt ?? ""}`, kind: "task", taskId: t.taskId, label: `issue ${t.taskId}` })
    }
    for (const e of listJson(mapRequestDir)) {
      const r = e.data.repo ?? {}
      if (e.data.status === "requested" && r.owner && r.name) {
        items.push({
          key: `map:${r.owner}/${r.name}:${e.data.requestedAt ?? ""}`,
          kind: "map",
          sideId: `map__${r.owner}__${r.name}`,
          label: `map ${r.name}`,
          job: `build the repo map for ${r.owner}/${r.name}, requested in pipeline/map-requests/${e.name}, exactly as WORKER.md step 3 describes`,
        })
      }
    }
    for (const e of listJson(prFeedbackDir)) {
      const stem = e.name.replace(/\.json$/, "")
      items.push({
        key: `pr:${e.name}:${e.data.comment ? String(e.data.comment).length : 0}`,
        kind: "pr",
        sideId: `pr__${stem}`,
        label: `PR ${stem.split("__").slice(1).join("#")}`,
        job: `address the PR comment in pipeline/pr-feedback/${e.name} exactly as the Pull requests section of WORKER.md describes`,
      })
    }
    return items
  }
  const seen = () => (state.autoSeen ??= {})
  function markSeen(items) {
    const s = seen()
    const at = new Date().toISOString()
    for (const i of items) s[i.key] = at
    const keys = Object.keys(s)
    if (keys.length > 300) for (const k of keys.sort((a, b) => s[a].localeCompare(s[b])).slice(0, keys.length - 300)) delete s[k]
    saveState()
  }
  // The first look after the host starts only records what is already there,
  // so a restart does not replay old work.
  if (!state.autoSeen) markSeen(newWork())

  async function autoRun(cfg) {
    if (cfg.autoRun === false) return false
    const fresh = newWork().filter((i) => !seen()[i.key])
    if (!fresh.length) return false
    markSeen(fresh)
    busy = true
    try {
      await runAll(cfg, "new work")
    } finally {
      busy = false
    }
    return true
  }

  // An answer for a job whose terminal is closed waits for that job's agent:
  // open its terminal, where the agent resumes its own conversation and the
  // answer is typed in once it is idle. Main never takes a job's answer.
  function reopenForAnswers() {
    const waiting = listJson(path.join(root, "pipeline", "questions")).filter(
      (e) => e.data.taskId && e.data.source !== "terminal" && e.data.status === "answered" && !e.data.deliveredAt,
    )
    let opened = 0
    for (const e of waiting) {
      const taskId = e.data.taskId
      if (sessions.all().some((s) => s.taskId === taskId)) continue
      const id = String(taskId).replace(/^plan-/, "")
      if (id !== taskId && sessions.all().some((s) => s.taskId === id)) continue
      sessions.create({ taskId: id })
      note(`Opened a terminal for ${id} to hand it your answer (${e.data.id}).`, id)
      opened++
    }
    return opened
  }

  // Side jobs (map requests, PR comments) each get a short-lived agent of
  // their own, scoped to that one job. Returns how many were started.
  const isSide = (taskId) => /^(map|pr)__/.test(String(taskId ?? ""))
  function sidePrompt(i) {
    return (
      `You are a short-lived agent with one job: ${i.job}. Do only that: no queued issues, no reviews, no other repos. ` +
      `Any question or message you write must have "taskId": "${i.sideId}" so the answer comes back to you. ` +
      `When the job is done, stop. Do not push.` +
      QUESTIONS_NOTE
    )
  }
  async function spawnSide(cfg, items) {
    const jobs = []
    for (const i of items) {
      const open = sessions.all().find((s) => s.taskId === i.sideId)
      if (open && sessions.agentRunning(open.id)) continue
      const s = sessions.create({ taskId: i.sideId, label: i.label })
      jobs.push(launch(s.id, cfg, sidePrompt(i)))
    }
    return (await Promise.all(jobs)).filter(Boolean).length
  }

  function minutesSince(t, now) {
    const [h, m] = t.split(":").map(Number)
    return now.getHours() * 60 + now.getMinutes() - (h * 60 + m)
  }

  async function tick() {
    if (busy) return
    busy = true
    let paused = false
    let freed = false
    try {
      paused = await controls()
      freed = tidy()
      if (!paused) reopenForAnswers()
    } finally {
      busy = false
    }
    if (paused) return

    // A task terminal finished: give its slot to the next queued issue.
    if (freed) {
      const cfg = readJson(configPath, {})
      if (activeTasks().some((t) => !sessions.all().some((s) => s.taskId === t.taskId))) {
        busy = true
        try {
          await runAll(cfg, "freed slot")
        } finally {
          busy = false
        }
        return
      }
    }

    // Run now: a one-shot trigger written by the dashboard.
    const trigger = readJson(triggerPath, null)
    if (trigger) {
      try {
        unlinkSync(triggerPath)
      } catch {
        // already consumed
      }
      busy = true
      try {
        await runAll(readJson(configPath, {}), "manual")
      } finally {
        busy = false
      }
      return
    }

    // Reviews were answered: nudge the terminal that owns each task.
    const resumes = pendingResumes()
    if (resumes.length) {
      const cfg = readJson(configPath, {})
      busy = true
      try {
        const jobs = []
        for (const resume of resumes) {
          const id = terminalForTask(resume.taskId ?? null, cfg)
          // A busy terminal gets the answer on a later tick.
          if (sessions.agentRunning(id) && sessions.idleMs(id) < 5000) continue
          if (jobs.some((j) => j.id === id)) continue
          try {
            unlinkSync(resume.file)
          } catch {
            continue
          }
          const own = id !== "main" && resume.taskId ? taskNote(resume.taskId) : ""
          const text = RESUME_PROMPT + (resume.taskId ? ` The review is for task ${resume.taskId}.` : "") + own + QUESTIONS_NOTE
          jobs.push({ id, run: launch(id, cfg, text) })
        }
        const results = await Promise.all(jobs.map((j) => j.run))
        if (jobs.length) {
          const ok = results.filter(Boolean).length
          record({ lastRun: { at: new Date().toISOString(), slot: "review", result: `${ok} of ${jobs.length} continued` } })
        }
      } finally {
        busy = false
      }
      if (resumes.length) return
    }

    // New work: start a run without waiting for "run the worker".
    if (await autoRun(readJson(configPath, {}))) return

    const cfg = readJson(configPath, null)
    if (!cfg || !cfg.enabled) return
    const now = new Date()
    const today = localDay(now)

    let slot = null
    for (const t of cfg.times || []) {
      const since = minutesSince(t, now)
      if (since >= 0 && since <= 20 && state.firedDay[t] !== today) {
        slot = t
        break
      }
    }
    if (!slot && cfg.intervalMinutes > 0) {
      const last = state.lastIntervalFire ? new Date(state.lastIntervalFire).getTime() : 0
      if (Date.now() - last >= cfg.intervalMinutes * 60000) slot = "interval"
    }
    if (!slot) return

    const markFired = () => {
      if (slot === "interval") state.lastIntervalFire = new Date().toISOString()
      else state.firedDay[slot] = today
    }
    if (activeTasks().length === 0 && !newWork().some((i) => i.kind !== "task")) {
      markFired()
      record({ lastRun: { at: new Date().toISOString(), slot, result: "skipped: nothing queued" } })
      return
    }
    busy = true
    try {
      await runAll(cfg, slot)
      markFired()
      saveState()
    } finally {
      busy = false
    }
  }

  // Seed the interval clock so enabling does not fire instantly on host start.
  if (!state.lastIntervalFire) {
    state.lastIntervalFire = new Date().toISOString()
    saveState()
  }
  const timer = setInterval(() => {
    tick().catch((err) => console.error(`[scheduler] ${err.message}`))
  }, 3000)
  return () => clearInterval(timer)
}
