import path from "node:path"
import { promises as fs } from "node:fs"
import type { AgentQuestion } from "../src/lib/bus/types"
import { readBody, sendJson, type RouteContext } from "./pipeline"

const SAFE_ID = /^[A-Za-z0-9._-]{1,120}$/

async function listQuestions(dir: string): Promise<AgentQuestion[]> {
  let names: string[]
  try {
    names = await fs.readdir(dir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return []
    throw err
  }
  const out: AgentQuestion[] = []
  for (const name of names) {
    if (!name.endsWith(".json")) continue
    try {
      const raw = JSON.parse(await fs.readFile(path.join(dir, name), "utf8")) as AgentQuestion
      out.push({
        ...raw,
        id: raw.id || name.slice(0, -5),
        source: raw.source || "agent",
        status: raw.status || "open",
        suggestion: raw.suggestion || raw.suggestedAnswer,
      })
    } catch {
      continue
    }
  }
  const rank = (q: AgentQuestion) => (q.status === "open" ? 0 : 1)
  out.sort((a, b) => rank(a) - rank(b) || (a.askedAt < b.askedAt ? 1 : -1))
  return out
}

// Questions the worker needs answered. The worker host delivers each answer to
// the agent; answered questions stay on disk as standing decisions.
export async function handleQuestionRoutes(ctx: RouteContext): Promise<boolean> {
  const { route, method, req, res, pipeline } = ctx

  if (route === "/plans" && method === "GET") {
    const taskId = ctx.query.get("taskId") ?? ""
    if (!SAFE_ID.test(taskId)) {
      sendJson(res, 400, { error: "invalid taskId" })
      return true
    }
    const file = pipeline.resolveInPipeline(path.join("plans", `${taskId}.md`))
    try {
      const [markdown, stat] = await Promise.all([fs.readFile(file, "utf8"), fs.stat(file)])
      sendJson(res, 200, { taskId, path: `pipeline/plans/${taskId}.md`, markdown, updatedAt: stat.mtime.toISOString() })
    } catch {
      sendJson(res, 404, { error: "no plan for this task" })
    }
    return true
  }

  if (route === "/questions" && method === "GET") {
    sendJson(res, 200, await listQuestions(pipeline.resolveInPipeline("questions")))
    return true
  }

  if ((route === "/questions/answer" || route === "/questions/dismiss") && method === "POST") {
    const body = (await readBody(req)) as { id?: string; answer?: string }
    if (!body.id || !SAFE_ID.test(body.id)) {
      sendJson(res, 400, { error: "a valid question id is required" })
      return true
    }
    const rel = `questions/${body.id}.json`
    const question = await pipeline.readJson<AgentQuestion | null>(rel, null)
    if (!question) {
      sendJson(res, 404, { error: "question not found" })
      return true
    }
    if (route === "/questions/dismiss") {
      question.status = "closed"
      question.note = "dismissed in the dashboard"
    } else {
      const answer = (body.answer ?? "").trim()
      if (!answer) {
        sendJson(res, 400, { error: "answer is required" })
        return true
      }
      if (question.kind === "menu" && !question.freeText && !(question.options ?? []).includes(answer)) {
        sendJson(res, 400, { error: "answer must be one of the options" })
        return true
      }
      question.status = "answered"
      question.answer = answer
      question.answeredAt = new Date().toISOString()
      delete question.deliveredAt
      delete question.appliedAt
    }
    await pipeline.writeJson(rel, question)
    sendJson(res, 200, question)
    return true
  }

  return false
}
