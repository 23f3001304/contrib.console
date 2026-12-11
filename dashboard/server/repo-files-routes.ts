import path from "node:path"
import { promises as fs } from "node:fs"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { sendJson, type RouteContext } from "./pipeline"

const execFileAsync = promisify(execFile)
const SAFE = /^[A-Za-z0-9._-]{1,100}$/
const MAX_FILES = 5000
const MAX_BYTES = 400_000

function cloneDir(ctx: RouteContext): string | null {
  const owner = ctx.query.get("owner") ?? ""
  const name = ctx.query.get("repo") ?? ""
  if (!SAFE.test(owner) || !SAFE.test(name)) return null
  return path.join(ctx.reposRoot, `${owner}__${name}`)
}

// Read-only browsing of a local clone: the tracked file list and one file's text.
export async function handleRepoFileRoutes(ctx: RouteContext): Promise<boolean> {
  const { route, method, res, query } = ctx

  if (route === "/repo-files" && method === "GET") {
    const dir = cloneDir(ctx)
    if (!dir) {
      sendJson(res, 400, { error: "owner and repo are required" })
      return true
    }
    try {
      await fs.access(dir)
    } catch {
      sendJson(res, 200, { cloned: false, files: [], truncated: false })
      return true
    }
    const { stdout } = await execFileAsync("git", ["-C", dir, "ls-files", "-z"], {
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    })
    const all = stdout.split("\0").filter(Boolean)
    sendJson(res, 200, { cloned: true, files: all.slice(0, MAX_FILES), truncated: all.length > MAX_FILES })
    return true
  }

  if (route === "/repo-file" && method === "GET") {
    const dir = cloneDir(ctx)
    const rel = query.get("path") ?? ""
    if (!dir || !rel) {
      sendJson(res, 400, { error: "owner, repo and path are required" })
      return true
    }
    const full = path.resolve(dir, rel)
    const inside = path.relative(dir, full)
    if (!inside || inside.startsWith("..") || path.isAbsolute(inside) || inside.split(path.sep)[0] === ".git") {
      sendJson(res, 400, { error: "path is outside the clone" })
      return true
    }
    let stat
    try {
      stat = await fs.stat(full)
    } catch {
      sendJson(res, 404, { error: "file not found in the clone" })
      return true
    }
    if (!stat.isFile()) {
      sendJson(res, 400, { error: "not a file" })
      return true
    }
    const handle = await fs.open(full, "r")
    try {
      const size = Math.min(stat.size, MAX_BYTES)
      const buf = Buffer.alloc(size)
      await handle.read(buf, 0, size, 0)
      const binary = buf.subarray(0, Math.min(size, 8000)).includes(0)
      sendJson(res, 200, {
        path: rel.replace(/\\/g, "/"),
        size: stat.size,
        binary,
        truncated: stat.size > MAX_BYTES,
        text: binary ? "" : buf.toString("utf8"),
      })
    } finally {
      await handle.close()
    }
    return true
  }

  return false
}
