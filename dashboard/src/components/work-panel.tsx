import { Link } from "react-router-dom"
import { useState } from "react"
import { toast } from "sonner"
import {
  X,
  FileCheck,
  CheckCircle2,
  ArrowUp,
  ArrowDown,
  ExternalLink,
  ChevronRight,
  GripVertical,
  CircleDot,
  ListTodo,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { EmptyNote } from "@/components/empty-note"
import { PageHeader, SectionHeading } from "@/components/page-header"
import {
  useDequeue,
  useQueue,
  useReorderQueue,
  useMessages,
  useWorkerStatus
} from "@/lib/bus/hooks"
import { cn } from "@/lib/utils"
import { clockTime } from "@/lib/time"
import { workerDotClass, workerState } from "@/lib/worker-state"

export function WorkPanel() {
  const queue = useQueue()
  const dequeue = useDequeue()
  const reorder = useReorderQueue()
  const messages = useMessages()
  const workerStatus = useWorkerStatus()
  
  const queued = queue.data ?? []
  const msgList = messages.data ?? []
  const view = workerState(workerStatus.data)

  // Drag-and-drop state for queue reordering
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null)
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null)

  // Categorize tasks based on actual implementation states
  const activeTask = queued.find(
    (t) => t.status === "in-progress" || t.status === "cloning"
  )
  const backlog = queued.filter((t) => t.status === "selected")
  const reviewsNeeded = queued.filter(
    (t) => t.status === "awaiting-review" || t.status === "changes-requested"
  )
  const completed = queued.filter(
    (t) => t.status === "approved" || t.status === "pushed" || t.status === "pr-open"
  )

  // Get active task logs
  const activeLogs = activeTask
    ? msgList.filter((m) => m.taskId === activeTask.taskId).slice(-3)
    : []

  // Move item in array helper
  function moveItem(fromIndex: number, toIndex: number) {
    if (toIndex < 0 || toIndex >= backlog.length) return
    const reorderedBacklog = [...backlog]
    const [movedItem] = reorderedBacklog.splice(fromIndex, 1)
    reorderedBacklog.splice(toIndex, 0, movedItem)

    // Construct final queue list preserving active, reviews, completed tasks
    const activeTasks = queued.filter((t) => t.status !== "selected")
    const newQueueIds = [
      ...activeTasks.map((t) => t.taskId),
      ...reorderedBacklog.map((t) => t.taskId)
    ]

    reorder.mutate(newQueueIds, {
      onError: (err) => toast.error(`Failed to reorder: ${err.message}`),
    })
  }

  // HTML5 Drag-and-drop handlers for vertical queue reordering
  function handleDragStart(index: number) {
    setDraggedIndex(index)
  }

  function handleDragOver(e: React.DragEvent, index: number) {
    e.preventDefault()
    setDragOverIndex(index)
  }

  function handleDrop(index: number) {
    if (draggedIndex !== null && draggedIndex !== index) {
      moveItem(draggedIndex, index)
    }
    setDraggedIndex(null)
    setDragOverIndex(null)
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Work queue"
        description="What the worker is doing now, what it takes next, and what is waiting on you."
      />

      <div className="@container">
      <div className="grid grid-cols-1 gap-6 @3xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-6">
          <section className="space-y-2">
            <SectionHeading
              icon={<CircleDot />}
              actions={
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground" title={view.hint}>
                  <span className={cn("size-[7px] shrink-0 rounded-full", workerDotClass(view))} />
                  {view.label}
                </span>
              }
            >
              Current task
            </SectionHeading>
            <div className="rounded-md border bg-card">
            {activeTask ? (
              <div className="space-y-3 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link
                      to={`/repo/${activeTask.repo.owner}/${activeTask.repo.name}`}
                      className="font-mono text-xs text-muted-foreground hover:text-brand"
                    >
                      {activeTask.repo.owner}/{activeTask.repo.name}
                    </Link>
                    <a
                      href={activeTask.issueUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-0.5 block text-base font-semibold hover:text-brand"
                    >
                      <span className="font-mono font-normal text-muted-foreground">
                        #{activeTask.issueNumber}
                      </span>{" "}
                      {activeTask.issueTitle}
                    </a>
                  </div>
                  <StatusPill status={activeTask.status} />
                </div>

                <div className="rounded-md border bg-sunken">
                  <p className="border-b px-3 py-1.5 text-xs font-medium text-muted-foreground">
                    Latest messages
                  </p>
                  {activeLogs.length > 0 ? (
                    <div className="space-y-0.5 px-3 py-2">
                      {activeLogs.map((log, idx) => (
                        <div key={idx} className="truncate font-mono text-xs text-foreground/85">
                          <span className="tnum mr-2 text-muted-foreground">
                            {clockTime(log.at)}
                          </span>
                          {log.text}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="px-3 py-2 font-mono text-xs text-muted-foreground">
                      Setting up the task environment...
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <div className="px-3 py-8 text-center">
                <p className="text-sm text-foreground">Nothing running.</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Queue an issue from Pick issue and the worker takes it on its next run.
                </p>
              </div>
            )}
            </div>
          </section>

          <section className="space-y-2">
            <SectionHeading icon={<ListTodo />} count={backlog.length}>Backlog</SectionHeading>

            {backlog.length === 0 ? (
              <EmptyNote>Nothing queued. Pick an issue to add it here.</EmptyNote>
            ) : (
              <div className="stagger divide-y overflow-hidden rounded-md border bg-card">
                {backlog.map((item, idx) => {
                  const isDragging = draggedIndex === idx
                  const isOver = dragOverIndex === idx

                  return (
                    <div
                      key={item.taskId}
                      draggable
                      onDragStart={() => handleDragStart(idx)}
                      onDragOver={(e) => handleDragOver(e, idx)}
                      onDrop={() => handleDrop(idx)}
                      className={cn(
                        "group flex items-center gap-2 px-2 py-2 transition-colors",
                        isDragging && "opacity-40",
                        isOver ? "bg-brand/10" : "hover:bg-accent/40",
                      )}
                    >
                      <div className="cursor-grab p-1 text-muted-foreground/60 hover:text-muted-foreground active:cursor-grabbing">
                        <GripVertical className="size-4 shrink-0" />
                      </div>
                      <span className="tnum w-5 shrink-0 text-right font-mono text-xs text-muted-foreground">
                        {idx + 1}
                      </span>

                      <div className="min-w-0 flex-1">
                        <a
                          href={item.issueUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="block truncate text-sm font-medium hover:text-brand"
                        >
                          <span className="mr-1 font-mono font-normal text-muted-foreground">
                            #{item.issueNumber}
                          </span>
                          {item.issueTitle}
                        </a>
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Link
                            to={`/repo/${item.repo.owner}/${item.repo.name}`}
                            className="max-w-[220px] truncate font-mono hover:text-brand"
                          >
                            {item.repo.owner}/{item.repo.name}
                          </Link>
                          <span aria-hidden>·</span>
                          <span className="tnum">
                            queued{" "}
                            {new Date(item.selectedAt).toLocaleDateString(undefined, {
                              month: "short",
                              day: "numeric",
                            })}
                          </span>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100">
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          className="text-muted-foreground"
                          disabled={idx === 0}
                          onClick={() => moveItem(idx, idx - 1)}
                          title="Move up"
                        >
                          <ArrowUp className="size-3.5" />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          className="text-muted-foreground"
                          disabled={idx === backlog.length - 1}
                          onClick={() => moveItem(idx, idx + 1)}
                          title="Move down"
                        >
                          <ArrowDown className="size-3.5" />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          className="text-muted-foreground hover:text-danger"
                          disabled={dequeue.isPending}
                          onClick={() =>
                            dequeue.mutate(item.taskId, {
                              onSuccess: () => toast.success("Dequeued"),
                              onError: (err) => toast.error(err.message),
                            })
                          }
                          title="Dequeue"
                        >
                          <X className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </div>

        <div className="min-w-0 space-y-6">
          <section className="space-y-2">
            <SectionHeading icon={<FileCheck />} count={reviewsNeeded.length}>
              Waiting on you
            </SectionHeading>
            {reviewsNeeded.length === 0 ? (
              <p className="rounded-md border border-dashed px-3 py-4 text-xs text-muted-foreground">
                Nothing to review.
              </p>
            ) : (
              <div className="divide-y overflow-hidden rounded-md border bg-card">
                {reviewsNeeded.map((item) => (
                  <div key={item.taskId} className="space-y-1.5 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <Link
                        to={`/repo/${item.repo.owner}/${item.repo.name}`}
                        className="truncate font-mono text-xs text-muted-foreground hover:text-brand"
                      >
                        {item.repo.owner}/{item.repo.name}
                      </Link>
                      <StatusPill status={item.status} />
                    </div>
                    <a
                      href={item.issueUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="line-clamp-2 text-sm font-medium hover:text-brand"
                    >
                      <span className="font-mono font-normal text-muted-foreground">
                        #{item.issueNumber}
                      </span>{" "}
                      {item.issueTitle}
                    </a>
                    <Link
                      to="/reviews"
                      className="inline-flex items-center gap-0.5 text-xs font-medium text-brand hover:underline"
                    >
                      Review commits <ChevronRight className="size-3" />
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="space-y-2">
            <SectionHeading icon={<CheckCircle2 />} count={completed.length}>
              Done
            </SectionHeading>
            {completed.length === 0 ? (
              <p className="rounded-md border border-dashed px-3 py-4 text-xs text-muted-foreground">
                Nothing shipped yet.
              </p>
            ) : (
              <div className="divide-y overflow-hidden rounded-md border bg-card">
                {completed.map((item) => (
                  <div key={item.taskId} className="space-y-1.5 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <Link
                        to={`/repo/${item.repo.owner}/${item.repo.name}`}
                        className="truncate font-mono text-xs text-muted-foreground hover:text-brand"
                      >
                        {item.repo.owner}/{item.repo.name}
                      </Link>
                      <StatusPill status={item.status} />
                    </div>
                    <p className="line-clamp-2 text-sm text-muted-foreground">
                      <span className="font-mono">#{item.issueNumber}</span> {item.issueTitle}
                    </p>
                    <Link
                      to="/pulls"
                      className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"
                    >
                      Pull request <ExternalLink className="size-3" />
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
      </div>
    </div>
  )
}

function StatusPill({ status }: { status: string }) {
  const tone =
    status === "approved" || status === "pushed" || status === "pr-open"
      ? "bg-success"
      : status === "changes-requested"
        ? "bg-warning"
        : status === "awaiting-review"
          ? "bg-brand"
          : status === "in-progress" || status === "cloning"
            ? "bg-success"
            : "bg-muted-foreground/60"
  return (
    <span className="inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full border px-2 text-2xs text-muted-foreground">
      <span className={cn("size-1.5 rounded-full", tone)} />
      {status.replace(/-/g, " ")}
    </span>
  )
}
