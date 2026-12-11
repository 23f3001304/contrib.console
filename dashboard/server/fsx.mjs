import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import path from "node:path"

// Writes a file so readers never see half of it: write a temp file next to it,
// then rename over the target. Windows can refuse the rename for a moment while
// another process has the file open, so it retries briefly.
export function writeFileAtomic(file, text) {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, text)
  for (let i = 0; i < 8; i++) {
    try {
      renameSync(tmp, file)
      return
    } catch (err) {
      if (i === 7 || !["EPERM", "EACCES", "EBUSY"].includes(err.code)) {
        try {
          unlinkSync(tmp)
        } catch {
          // already gone
        }
        throw err
      }
      const until = Date.now() + 15 * (i + 1)
      while (Date.now() < until) {
        // short spin: the reader closes the file within milliseconds
      }
    }
  }
}

export function writeJsonAtomic(file, data) {
  writeFileAtomic(file, JSON.stringify(data, null, 2))
}

// Adds a dashboard message (pipeline/messages.json), the feed the worker and
// the host use to tell the human what happened.
export function appendMessage(root, text, taskId = "worker") {
  const file = path.join(root, "pipeline", "messages.json")
  let list = []
  try {
    list = JSON.parse(readFileSync(file, "utf8"))
    if (!Array.isArray(list)) list = []
  } catch {
    list = []
  }
  list.push({ taskId, at: new Date().toISOString(), text })
  try {
    writeJsonAtomic(file, list)
  } catch {
    // messages are best effort
  }
}
