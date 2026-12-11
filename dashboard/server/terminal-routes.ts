import { readBody, sendJson, type RouteContext } from "./pipeline"

const HOST = `http://127.0.0.1:${Number(process.env.WORKER_HOST_PORT) || 7757}`

// Terminal sessions live in the worker host; these routes forward to its small
// local HTTP API so the browser only ever talks to the dashboard for changes.
async function forward(path: string, method: string, body?: unknown) {
  const res = await fetch(`${HOST}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5000),
  })
  return { status: res.status, data: await res.json().catch(() => ({})) }
}

export async function handleTerminalRoutes(ctx: RouteContext): Promise<boolean> {
  const { route, method, req, res } = ctx
  if (!route.startsWith("/terminals")) return false
  try {
    if (route === "/terminals" && method === "GET") {
      const r = await forward("/sessions", "GET")
      sendJson(res, r.status, r.data)
      return true
    }
    if (route === "/terminals" && method === "POST") {
      const body = (await readBody(req)) as { taskId?: unknown; label?: unknown; launch?: unknown }
      const r = await forward("/sessions", "POST", {
        taskId: typeof body.taskId === "string" ? body.taskId : undefined,
        label: typeof body.label === "string" ? body.label : undefined,
        launch: body.launch !== false,
      })
      sendJson(res, r.status, r.data)
      return true
    }
    const m = /^\/terminals\/([\w.-]+)\/(restart|close|interrupt)$/.exec(route)
    if (m && method === "POST") {
      const r = await forward(`/sessions/${encodeURIComponent(m[1])}/${m[2]}`, "POST")
      sendJson(res, r.status, r.data)
      return true
    }
  } catch {
    sendJson(res, 503, { error: "The terminal host is not running. Start it with npm run worker." })
    return true
  }
  return false
}
