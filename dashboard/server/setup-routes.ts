import path from "node:path"
import { promises as fs } from "node:fs"
import { DEFAULT_PREFERENCES, DEFAULT_SCHEDULE } from "../src/lib/bus/defaults"
import type { Preferences } from "../src/lib/bus/types"
import { readBody, sendJson, type RouteContext } from "./pipeline"

const RULES = `# Global contribution rules

These rules apply to every commit in every repo. The git hooks from
\`scripts/validate.mjs\` reject a commit that breaks rules 1 to 4.

1. At most 50 changed lines per commit (CONTRIB_MAX_LINES).
2. At most 2 changed files per commit (CONTRIB_MAX_FILES).
3. No em dash or en dash in the diff or the commit message.
4. No AI attribution: no Co-Authored-By trailer, no "Generated with" footer,
   no mention of an agent or model in code, comments or messages.
5. Follow the target repo's own CONTRIBUTING guide, style and tests.
6. Work locally only: never push, fetch, fork or open a pull request.
`

const AGENT_NOTE = `# Worker instructions

You are the contribution worker for this folder. Follow WORKER.md in this
folder for every run. My answers to your earlier questions are standing
decisions:

@pipeline/answers.md
`

const ANSWERS = `# Answers from the human

Decisions given in the dashboard. Treat them as standing instructions in this and later runs, and do not ask them again.

No answers yet.
`

export interface SetupItem {
  id: string
  label: string
  path: string
  ok: boolean
  detail: string
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

async function writeIfMissing(p: string, text: string): Promise<boolean> {
  if (await exists(p)) return false
  await fs.mkdir(path.dirname(p), { recursive: true })
  await fs.writeFile(p, text, "utf8")
  return true
}

async function status(root: string, pipelineRoot: string) {
  const prefsPath = path.join(pipelineRoot, "preferences.json")
  const prefs = await fs
    .readFile(prefsPath, "utf8")
    .then((raw) => JSON.parse(raw) as Preferences)
    .catch(() => null)
  const identity = Boolean(prefs?.git?.name?.trim() && prefs?.git?.email?.trim())
  const rel = (p: string) => path.relative(root, p).replace(/\\/g, "/") || "."
  const items: SetupItem[] = []
  const add = async (id: string, label: string, p: string, detail: string) =>
    items.push({ id, label, path: rel(p), ok: await exists(p), detail })

  await add("pipeline", "Pipeline folder", pipelineRoot, "The shared folder where the dashboard and the worker leave tasks, reviews and messages for each other.")
  await add("worker", "Worker runbook", path.join(root, "WORKER.md"), "What the agent does on each run.")
  await add("agentNote", "Agent memory file", path.join(root, "CLAUDE.md"), "Loaded by Claude Code on every start; points at WORKER.md and your answers.")
  await add("rules", "Commit rules", path.join(pipelineRoot, "rules", "global.md"), "The limits the git hooks enforce.")
  await add("schedule", "Worker schedule", path.join(pipelineRoot, "schedule.json"), "Agent command, prompt and run times.")
  await add("answers", "Answers digest", path.join(pipelineRoot, "answers.md"), "Every answer you gave, read at the start of each run.")
  items.push({
    id: "preferences",
    label: "Preferences and git identity",
    path: rel(prefsPath),
    ok: Boolean(prefs) && identity,
    detail: !prefs
      ? "Missing. Holds languages, topics and the commit identity."
      : identity
        ? `Commits as ${prefs.git.name}.`
        : "Present, but the git name or email is empty.",
  })
  return { root, ready: items.every((i) => i.ok), items }
}

// Checks and creates the files a fresh checkout needs before the worker can run.
// Existing files are never overwritten.
export async function handleSetupRoutes(ctx: RouteContext): Promise<boolean> {
  const { route, method, req, res, pipelineRoot } = ctx
  const root = path.resolve(pipelineRoot, "..")

  if (route === "/setup" && method === "GET") {
    sendJson(res, 200, await status(root, pipelineRoot))
    return true
  }

  if (route === "/setup/init" && method === "POST") {
    const body = (await readBody(req)) as { gitName?: string; gitEmail?: string }
    const created: string[] = []
    const note = (p: string, made: boolean) => made && created.push(path.relative(root, p).replace(/\\/g, "/"))

    await fs.mkdir(path.join(pipelineRoot, "questions"), { recursive: true })
    const template = await fs.readFile(path.join(root, "dashboard", "server", "templates", "WORKER.md"), "utf8")
    const worker = template
      .replaceAll("{{ROOT}}", root)
      .replaceAll("{{ROOT_POSIX}}", root.replace(/\\/g, "/"))
      .replaceAll("{{FOLDER}}", path.basename(root))
    note(path.join(root, "WORKER.md"), await writeIfMissing(path.join(root, "WORKER.md"), worker))
    note(path.join(root, "CLAUDE.md"), await writeIfMissing(path.join(root, "CLAUDE.md"), AGENT_NOTE))
    note(path.join(root, "AGENTS.md"), await writeIfMissing(path.join(root, "AGENTS.md"), AGENT_NOTE.replace("@pipeline/answers.md", "Read pipeline/answers.md.")))
    note(path.join(pipelineRoot, "rules", "global.md"), await writeIfMissing(path.join(pipelineRoot, "rules", "global.md"), RULES))
    note(path.join(pipelineRoot, "schedule.json"), await writeIfMissing(path.join(pipelineRoot, "schedule.json"), JSON.stringify(DEFAULT_SCHEDULE, null, 2)))
    note(path.join(pipelineRoot, "answers.md"), await writeIfMissing(path.join(pipelineRoot, "answers.md"), ANSWERS))

    const prefsPath = path.join(pipelineRoot, "preferences.json")
    let prefs: Preferences
    try {
      prefs = JSON.parse(await fs.readFile(prefsPath, "utf8")) as Preferences
    } catch {
      prefs = structuredClone(DEFAULT_PREFERENCES)
      created.push("pipeline/preferences.json")
    }
    prefs.git = prefs.git ?? { name: "", email: "" }
    if (!prefs.git.name?.trim() && body.gitName?.trim()) prefs.git.name = body.gitName.trim()
    if (!prefs.git.email?.trim() && body.gitEmail?.trim()) prefs.git.email = body.gitEmail.trim()
    await fs.writeFile(prefsPath, JSON.stringify(prefs, null, 2), "utf8")

    sendJson(res, 200, { created, ...(await status(root, pipelineRoot)) })
    return true
  }

  return false
}
