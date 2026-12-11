import { useState } from "react"
import { Pause, Play, Square } from "lucide-react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { useSchedule, useWorkerAction, useWorkerControl } from "@/lib/bus/hooks"
import { ago } from "@/lib/time"

export function WorkerControls() {
  const control = useWorkerControl()
  const schedule = useSchedule()
  const action = useWorkerAction()
  const [confirmStop, setConfirmStop] = useState(false)
  const paused = control.data?.paused === true
  const started = control.data?.runStartedAt
  const max = schedule.data?.maxMinutes ?? 0

  const run = (a: "pause" | "resume" | "stop") =>
    action.mutate(a, {
      onSuccess: () =>
        toast.success(
          a === "pause" ? "Paused. Working agents were interrupted." : a === "resume" ? "Resumed" : "Stopped. Task terminals closed, main restarted.",
        ),
      onError: (err) => toast.error((err as Error).message),
    })

  return (
    <div className="flex items-center gap-3">
      <span className="hidden text-xs text-muted-foreground lg:inline">
        {paused
          ? `Paused ${ago(control.data?.pausedAt)}`
          : started
            ? `Last run started ${ago(started)}${max ? `, limit ${max} min` : ""}`
            : max
              ? `Runs stop after ${max} min`
              : "No time limit"}
      </span>
      {paused ? (
        <Button size="sm" variant="outline" disabled={action.isPending} onClick={() => run("resume")}>
          <Play /> Resume
        </Button>
      ) : (
        <Button size="sm" variant="outline" disabled={action.isPending} onClick={() => run("pause")}>
          <Pause /> Pause
        </Button>
      )}
      <Button
        size="sm"
        variant="outline"
        className="text-destructive hover:text-destructive"
        disabled={action.isPending}
        onClick={() => setConfirmStop(true)}
      >
        <Square /> Stop
      </Button>
      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title="Stop every agent?"
        confirmLabel="Stop all"
        destructive
        onConfirm={() => run("stop")}
      >
        Every agent is interrupted, task terminals close and the main terminal restarts. Changes not yet committed are
        lost, and no new run starts until you resume.
      </ConfirmDialog>
    </div>
  )
}
