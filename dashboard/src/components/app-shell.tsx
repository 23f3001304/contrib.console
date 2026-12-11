import { Link, Outlet, useLocation } from "react-router-dom"
import { CircleAlert, MessageCircleQuestion } from "lucide-react"
import { cn } from "@/lib/utils"
import { AppSidebar } from "@/components/app-sidebar"
import { NotificationCenter, toggleNotifications } from "@/components/notifications"
import {
  useOpenQuestionCount,
  useRateLimit,
  useWorkerStatus,
} from "@/lib/bus/hooks"
import { useCurrentTask, workerDotClass, workerState } from "@/lib/worker-state"

export function AppShell() {
  const location = useLocation()
  const worker = useWorkerStatus()
  const openQuestions = useOpenQuestionCount()

  const path = location.pathname
  const fullBleed = path === "/terminal" || path === "/runs" || path.startsWith("/runs/")
  const wide = path === "/work"

  return (
    <div className="flex h-svh flex-col overflow-hidden bg-background text-foreground">
      <div className="flex min-h-0 flex-1">
        <AppSidebar />

        <main className="flex min-w-0 flex-1 flex-col">
          {worker.data?.error && (
            <div className="flex shrink-0 items-center gap-2 border-b border-danger/25 bg-danger/[0.06] px-6 py-2 text-sm">
              <CircleAlert className="size-4 shrink-0 text-danger" />
              <span className="min-w-0 flex-1 truncate text-foreground" title={worker.data.error}>
                <span className="font-medium text-danger">Worker error:</span>{" "}
                {worker.data.error}
              </span>
              {path !== "/terminal" && (
                <Link
                  to="/terminal"
                  className="shrink-0 font-medium text-brand hover:underline"
                >
                  Open terminal
                </Link>
              )}
            </div>
          )}
          <div
            className={cn(
              "min-h-0 flex-1",
              fullBleed ? "overflow-hidden" : "overflow-y-auto",
            )}
          >
            <div
              key={path.split("/").slice(0, 2).join("/")}
              className={cn(
                "page-in",
                fullBleed
                  ? "h-full"
                  : wide
                    ? "mx-auto w-full max-w-[1280px] px-8 pb-12 pt-6"
                    : "mx-auto w-full max-w-[960px] px-8 pb-12 pt-6",
              )}
            >
              <Outlet />
            </div>
          </div>
        </main>
        <NotificationCenter />
      </div>
      <StatusBar openQuestions={openQuestions} />
    </div>
  )
}

function StatusBar({ openQuestions }: { openQuestions: number }) {
  const rate = useRateLimit()
  const worker = useWorkerStatus()
  const task = useCurrentTask()
  const connected = Boolean(rate.data) && !rate.isError
  const view = workerState(worker.data)
  const taskLabel = task ? `#${task.issueNumber} ${task.issueTitle}` : null

  return (
    <footer className="flex h-6 shrink-0 items-stretch border-t border-sidebar-border bg-statusbar text-2xs text-statusbar-foreground">
      <Link
        to="/terminal"
        className="flex min-w-0 items-center gap-1.5 px-3 hover:bg-foreground/[0.06]"
        title={taskLabel ? `${view.hint} Current task: ${taskLabel}` : view.hint}
      >
        <span className={cn("size-[7px] shrink-0 rounded-full", workerDotClass(view))} />
        <span className="shrink-0">{view.label}</span>
        {taskLabel && (
          <span className="min-w-0 truncate">
            <span aria-hidden className="mx-1">·</span>
            {taskLabel}
          </span>
        )}
      </Link>
      {openQuestions > 0 && (
        <button
          type="button"
          onClick={() => toggleNotifications()}
          className="flex items-center gap-1.5 bg-primary px-3 font-medium text-primary-foreground hover:bg-primary/90"
        >
          <MessageCircleQuestion className="size-3.5" />
          <span className="tnum">
            {openQuestions} {openQuestions === 1 ? "question" : "questions"} waiting
          </span>
        </button>
      )}
      <div className="ml-auto flex items-stretch">
        <span className="flex items-center gap-1.5 px-3">
          <span
            className={cn(
              "size-[7px] rounded-full",
              connected ? "bg-success" : "bg-danger",
            )}
          />
          {connected ? "GitHub token" : "No GitHub token"}
        </span>
        {rate.data && (
          <span className="tnum flex items-center gap-3 border-l border-sidebar-border px-3 font-mono">
            <span>
              core {rate.data.core.remaining}/{rate.data.core.limit}
            </span>
            <span>
              search {rate.data.search.remaining}/{rate.data.search.limit}
            </span>
          </span>
        )}
      </div>
    </footer>
  )
}
