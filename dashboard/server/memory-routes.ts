import { readBody, sendJson, type RouteContext } from "./pipeline"
import {
  createNote,
  editNote,
  getIssueScope,
  listIssues,
  listNotes,
  removeNote,
  trackIssue,
  writeIssueContext,
  getMemory,
  getNeighbors,
  graphView,
  listGraphFiles,
  rankIssueFiles,
  searchMemory,
  syncMemory,
} from "./memory/index.mjs"

const NAME = /^[A-Za-z0-9_.-]+$/

// Read-only issue fetch with the dashboard's token; the result is cached in
// pipeline/memory/<repo>/issues/<n>.json so each issue is fetched once.
function issueFetcher(token: string | null) {
  if (!token) return undefined
  return async (owner: string, name: string, number: number) => {
    const res = await fetch(`https://api.github.com/repos/${owner}/${name}/issues/${number}`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "user-agent": "contrib-console",
        "x-github-api-version": "2022-11-28",
      },
    })
    if (!res.ok) return null
    return (await res.json()) as { title?: string; body?: string | null; labels?: unknown[] }
  }
}

function repoFrom(ctx: RouteContext, source?: { owner?: unknown; repo?: unknown }) {
  const owner = String(source?.owner ?? ctx.query.get("owner") ?? "")
  const name = String(source?.repo ?? ctx.query.get("repo") ?? "")
  if (!NAME.test(owner) || !NAME.test(name)) return null
  return { owner, name }
}

// Local memory layer: remembered review changes, the clone's file graph, and
// hybrid (keyword + local embedding) search over both.
export async function handleMemoryRoutes(ctx: RouteContext): Promise<boolean> {
  const { route, method, res } = ctx
  if (route !== "/memory" && !route.startsWith("/memory/")) return false
  const roots = { pipelineRoot: ctx.pipelineRoot, reposRoot: ctx.reposRoot }

  if (method === "POST" && route !== "/memory/sync") {
    const body = ((await readBody(ctx.req)) ?? {}) as Record<string, unknown>
    const target = repoFrom(ctx, { owner: body.owner, repo: body.repo })
    if (!target) {
      sendJson(res, 400, { error: "owner and repo are required" })
      return true
    }
    try {
      if (route === "/memory/notes") {
        sendJson(
          res,
          200,
          await createNote(roots, target.owner, target.name, {
            scope: body.scope as "repo" | { issue: number } | undefined,
            kind: body.kind as string | undefined,
            text: body.text as string | undefined,
            files: body.files as string[] | undefined,
            author: body.author === "agent" ? "agent" : "human",
          }),
        )
        return true
      }
      if (route === "/memory/notes/update" || route === "/memory/notes/delete") {
        const id = String(body.id ?? "")
        if (!/^n_[a-z0-9_]+$/.test(id)) {
          sendJson(res, 400, { error: "a valid note id is required" })
          return true
        }
        const note =
          route === "/memory/notes/update"
            ? await editNote(roots, target.owner, target.name, id, {
                text: body.text as string | undefined,
                kind: body.kind as string | undefined,
                files: body.files as string[] | undefined,
              })
            : await removeNote(roots, target.owner, target.name, id)
        sendJson(res, 200, note)
        return true
      }
      const issue = Number(body.issue)
      if (!Number.isInteger(issue) || issue <= 0) {
        sendJson(res, 400, { error: "issue must be a positive issue number" })
        return true
      }
      if (route === "/memory/issues/track") {
        sendJson(res, 200, await trackIssue(roots, target.owner, target.name, issue, issueFetcher(ctx.githubToken)))
        return true
      }
      if (route === "/memory/issue-context") {
        sendJson(res, 200, { path: await writeIssueContext(roots, target.owner, target.name, issue) })
        return true
      }
    } catch (err) {
      sendJson(res, 400, { error: (err as Error).message })
      return true
    }
    return false
  }

  if (route === "/memory/sync" && method === "POST") {
    const body = ((await readBody(ctx.req)) ?? {}) as { owner?: string; repo?: string }
    const target = body.owner || body.repo ? repoFrom(ctx, body) : null
    if ((body.owner || body.repo) && !target) {
      sendJson(res, 400, { error: "owner and repo must be plain names" })
      return true
    }
    const result = await syncMemory(roots, {
      ...(target ?? {}),
      embedTimeoutMs: 20_000,
    })
    sendJson(res, 200, result)
    return true
  }

  if (method !== "GET") return false
  const target = repoFrom(ctx)
  if (!target) {
    sendJson(res, 400, { error: "owner and repo are required" })
    return true
  }

  if (route === "/memory") {
    sendJson(res, 200, await getMemory(roots, target.owner, target.name))
    return true
  }
  if (route === "/memory/search") {
    const q = (ctx.query.get("q") ?? "").trim()
    if (!q) {
      sendJson(res, 400, { error: "q is required" })
      return true
    }
    const k = Math.max(1, Math.min(30, Number(ctx.query.get("k")) || 10))
    sendJson(res, 200, await searchMemory(roots, target.owner, target.name, q, { k }))
    return true
  }
  if (route === "/memory/issues") {
    sendJson(res, 200, await listIssues(roots, target.owner, target.name))
    return true
  }
  if (route === "/memory/issue") {
    const issue = Number(ctx.query.get("issue"))
    if (!Number.isInteger(issue) || issue <= 0) {
      sendJson(res, 400, { error: "issue must be a positive issue number" })
      return true
    }
    sendJson(res, 200, await getIssueScope(roots, target.owner, target.name, issue, { fetchIssue: issueFetcher(ctx.githubToken) }))
    return true
  }
  if (route === "/memory/notes") {
    const issue = ctx.query.get("issue")
    sendJson(res, 200, await listNotes(roots, target.owner, target.name, { issue: issue ?? undefined }))
    return true
  }
  if (route === "/memory/issue-files") {
    const issue = Number(ctx.query.get("issue"))
    if (!Number.isInteger(issue) || issue <= 0) {
      sendJson(res, 400, { error: "issue must be a positive issue number" })
      return true
    }
    const limit = Math.max(1, Math.min(40, Number(ctx.query.get("limit")) || 15))
    sendJson(
      res,
      200,
      await rankIssueFiles(roots, target.owner, target.name, issue, {
        limit,
        fetchIssue: issueFetcher(ctx.githubToken),
      }),
    )
    return true
  }
  if (route === "/memory/graph") {
    const rawLimit = ctx.query.get("limit")
    const limit =
      rawLimit === "all" || rawLimit === "0"
        ? 0
        : Math.max(1, Math.min(2000, Number(rawLimit) || 300))
    sendJson(res, 200, await graphView(roots, target.owner, target.name, { limit }))
    return true
  }
  if (route === "/memory/neighbors") {
    const filePath = (ctx.query.get("path") ?? "").trim()
    if (!filePath) {
      sendJson(res, 200, await listGraphFiles(roots, target.owner, target.name))
      return true
    }
    if (filePath.includes("..")) {
      sendJson(res, 400, { error: "path must stay inside the repo" })
      return true
    }
    sendJson(res, 200, await getNeighbors(roots, target.owner, target.name, filePath))
    return true
  }
  return false
}
