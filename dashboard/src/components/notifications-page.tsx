import { useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { cn } from "@/lib/utils"
import { ago, clampToNow, dateTime } from "@/lib/time"
import { Button } from "@/components/ui/button"
import { PageHeader, SectionHeading } from "@/components/page-header"
import { useQuestions } from "@/lib/bus/hooks"
import { OpenQuestion } from "@/components/questions-panel"
import { inScope, ScopeRail, useScope } from "@/components/scope"
import { ICON, clearActivity, markAllRead, useActivity, type Activity, type Kind } from "@/components/notifications"

type Filter = "all" | "unread" | Kind

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "question", label: "Questions" },
  { id: "review", label: "Reviews" },
  { id: "message", label: "Messages" },
  { id: "error", label: "Problems" },
]

function dayBucket(iso: string): string {
  const t = clampToNow(iso)
  const now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (t >= start) return "Today"
  if (t >= start - 86_400_000) return "Yesterday"
  if (t >= start - 6 * 86_400_000) return "This week"
  return "Older"
}

export function NotificationsPage() {
  const items = useActivity()
  const questions = useQuestions()
  const navigate = useNavigate()
  const [filter, setFilter] = useState<Filter>("all")
  const [scope] = useScope()
  const unread = items.some((i) => !i.read)
  useEffect(() => {
    if (!unread) return
    const t = setTimeout(markAllRead, 2000)
    return () => clearTimeout(t)
  }, [unread])
  const taskOf = (i: Activity) => i.taskId ?? /^[rm]:([^:]+):/.exec(i.id)?.[1] ?? null
  const scoped = items.filter((i) => inScope(scope, taskOf(i)))
  const open = (questions.data ?? []).filter((q) => q.status === "open" && inScope(scope, q.taskId))

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: scoped.length, unread: 0, question: 0, review: 0, message: 0, error: 0 }
    for (const i of scoped) {
      c[i.kind] += 1
      if (!i.read) c.unread += 1
    }
    return c
  }, [scoped])

  const shown = scoped
    .filter((i) => (filter === "all" ? true : filter === "unread" ? !i.read : i.kind === filter))
    .sort((a, b) => clampToNow(b.at) - clampToNow(a.at))

  const groups = useMemo(() => {
    const out: { label: string; rows: Activity[] }[] = []
    for (const i of shown) {
      const label = dayBucket(i.at)
      const g = out.at(-1)
      if (g && g.label === label) g.rows.push(i)
      else out.push({ label, rows: [i] })
    }
    return out
  }, [shown])

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Notifications"
        description="Everything the worker and the pipeline told you, newest first. Questions that still need an answer stay pinned at the top."
        actions={
          <>
            <Button size="sm" variant="outline" onClick={markAllRead} disabled={!counts.unread}>
              Mark all read
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => clearActivity(filter === "all" || filter === "unread" || filter === "question" ? undefined : filter)}
              disabled={!shown.length}
            >
              Clear {filter === "all" || filter === "unread" ? "activity" : FILTERS.find((f) => f.id === filter)?.label.toLowerCase()}
            </Button>
          </>
        }
      />

      {open.length > 0 && (
        <section className="space-y-2">
          <SectionHeading count={open.length}>Waiting on you</SectionHeading>
          <div className="@container">
          <div className="grid gap-3 @3xl:grid-cols-2">
            {open.map((q) => (
              <OpenQuestion key={q.id} question={q} compact />
            ))}
          </div>
          </div>
        </section>
      )}

      <div className="@container">
      <section className="grid gap-6 @2xl:grid-cols-[220px_minmax(0,1fr)]">
        <div className="min-w-0 space-y-5 @2xl:sticky @2xl:top-4 @2xl:self-start">
        <nav aria-label="Filter notifications" className="flex flex-row flex-wrap gap-1 @2xl:flex-col">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              aria-current={filter === f.id}
              className={cn(
                "flex items-center justify-between rounded-md px-2.5 py-1.5 text-left text-sm text-muted-foreground hover:bg-muted hover:text-foreground",
                filter === f.id && "bg-muted font-medium text-foreground",
              )}
            >
              {f.label}
              <span className="ml-3 text-xs tabular-nums">{counts[f.id] || ""}</span>
            </button>
          ))}
        </nav>
        <div>
          <h3 className="mb-1 px-2 text-xs font-medium text-muted-foreground">Repositories</h3>
          <ScopeRail label="repos" entries={items.map((i) => ({ taskId: taskOf(i), attention: !i.read }))} />
        </div>
        </div>

        <div className="min-w-0">
          {groups.length === 0 ? (
            <p className="rounded-md border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
              Nothing here. New reviews, worker messages and problems will appear as they happen.
            </p>
          ) : (
            groups.map((g) => (
              <div key={g.label} className="mb-5">
                <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{g.label}</h3>
                <ul className="stagger divide-y rounded-md border">
                  {g.rows.map((i) => {
                    const Icon = ICON[i.kind]
                    return (
                      <li key={i.id}>
                        <button onClick={() => navigate(i.href)} className="flex w-full gap-3 px-3 py-2.5 text-left hover:bg-muted/60">
                          <Icon
                            className={cn("mt-0.5 size-4 shrink-0", i.kind === "error" ? "text-destructive" : "text-muted-foreground")}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-baseline gap-2">
                              {!i.read && <span className="size-1.5 shrink-0 translate-y-[-1px] rounded-full bg-primary" aria-label="unread" />}
                              <span className={cn("truncate text-sm", !i.read && "font-medium")} title={i.title}>{i.title}</span>
                              <span className="ml-auto shrink-0 text-xs text-muted-foreground" title={dateTime(i.at)}>{ago(i.at)}</span>
                            </span>
                            <span className="line-clamp-2 text-[13px] text-muted-foreground">{i.detail}</span>
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))
          )}
        </div>
      </section>
      </div>
    </div>
  )
}
