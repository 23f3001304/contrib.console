import { useMemo } from "react"
import { useQueue } from "@/lib/bus/hooks"
import type { WorkerStatus } from "@/lib/bus/client"
import type { QueueItem } from "@/lib/bus/types"

export type WorkerTone = "success" | "warning" | "muted" | "danger"

export interface WorkerStateView {
  key: "running" | "idle" | "no agent" | "off" | "error"
  label: string
  tone: WorkerTone
  pulse: boolean
  hint: string
}

const DOT: Record<WorkerTone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  muted: "bg-muted-foreground/50",
  danger: "bg-danger",
}

export function workerState(status?: WorkerStatus | null): WorkerStateView {
  if (status?.error) {
    return { key: "error", label: "Terminal host error", tone: "danger", pulse: false, hint: status.error }
  }
  switch (status?.state) {
    case "running":
      return { key: "running", label: "Agent working", tone: "success", pulse: true, hint: "The agent is producing output in the terminal." }
    case "idle":
      return { key: "idle", label: "Agent waiting", tone: "warning", pulse: false, hint: "The agent is open in the terminal and waiting for input." }
    case "no agent":
      return { key: "no agent", label: "No agent running", tone: "muted", pulse: false, hint: "The terminal is open but no agent is running in it." }
    default:
      return { key: "off", label: "Terminal host off", tone: "muted", pulse: false, hint: "The terminal host is not running." }
  }
}

export function workerDotClass(view: WorkerStateView): string {
  return `${DOT[view.tone]}${view.pulse ? " pulse-dot text-success" : ""}`
}

export function useCurrentTask(): QueueItem | undefined {
  const queue = useQueue()
  return useMemo(
    () => (queue.data ?? []).find((t) => t.status === "in-progress" || t.status === "cloning"),
    [queue.data],
  )
}
