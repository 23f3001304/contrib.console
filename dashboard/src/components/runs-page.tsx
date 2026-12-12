import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Link, useParams, useSearchParams } from "react-router-dom"
import {
  ArrowLeft,
  Bot,
  Brain,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  FilePen,
  FileText,
  GitCommitHorizontal,
  Globe,
  Info,
  Loader2,
  MessageCircleQuestion,
  MessageSquareText,
  Search,
  SquareTerminal,
  User,
  Wrench,
  type LucideIcon,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { ago } from "@/lib/time"
import { EmptyNote } from "@/components/empty-note"
import { PageHeader } from "@/components/page-header"
import { inRepoScope, inScope, parseTaskId, ScopeRail, useScope, type Scope } from "@/components/scope"
import { useLiveRun, useRun, useRuns } from "@/lib/bus/hooks"
import type { LiveRun, RunDetail, RunFile, RunStep, RunSummary, RunTurn, StepKind } from "@/lib/bus/client"

const KIND: Record<StepKind, { icon: LucideIcon; name: string; bar: string }> = {
  command: { icon: SquareTerminal, name: "Commands", bar: "bg-chart-1" },
  message: { icon: MessageSquareText, name: "Messages", bar: "bg-chart-2" },
  read: { icon: FileText, name: "Reads", bar: "bg-chart-3" },
  search: { icon: Search, name: "Searches", bar: "bg-chart-4" },
  fetch: { icon: Globe, name: "Fetches", bar: "bg-brand/50" },
  edit: { icon: FilePen, name: "Edits", bar: "bg-success" },
  commit: { icon: GitCommitHorizontal, name: "Commits", bar: "bg-success/50" },
  ask: { icon: MessageCircleQuestion, name: "Questions", bar: "bg-warning" },
  subagent: { icon: Bot, name: "Subagents", bar: "bg-foreground/85" },
  thinking: { icon: Brain, name: "Thinking", bar: "bg-muted-foreground/30" },
  prompt: { icon: User, name: "Prompts", bar: "bg-muted-foreground/30" },
  note: { icon: Info, name: "Notes", bar: "bg-muted-foreground/30" },
  other: { icon: Wrench, name: "Other", bar: "bg-muted-foreground/30" },
  error: { icon: CircleAlert, name: "Errors", bar: "bg-danger" },
}

function clock(iso?: string | null): string {
  if (!iso) return ""
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })
}

function dur(ms?: number | null): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms)) return ""
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`
  return `${Math.floor(ms / 3_600_000)}h ${Math.round((ms % 3_600_000) / 60_000)}m`
}

function span(run: RunSummary): number {
  return Math.max(0, Date.parse(run.endedAt) - Date.parse(run.startedAt))
}

function compact(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

function dayBucket(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (d.getTime() >= start) return "Today"
  if (d.getTime() >= start - 86_400_000) return "Yesterday"
  if (d.getTime() >= start - 6 * 86_400_000) return "This week"
  return "Older"
}

type RunStatus = "live" | "waiting" | "finished"

// The list endpoint knows liveness from the transcript; the live endpoint also
// sees open questions and terminal output, so it wins for the run it names.
function statusOf(run: RunSummary, live?: LiveRun): RunStatus {
  if (live && live.id === run.id && live.state === "waiting") return "waiting"
  if (run.waiting) return "waiting"
  if (run.live || (live && live.id === run.id && live.state === "working")) return "live"
  return "finished"
}

function runInScope(scope: Scope, run: RunSummary): boolean {
  if (!scope.repo) return true
  if (run.taskIds.length) return run.taskIds.some((t) => inScope(scope, t))
  return (run.repos ?? []).some((r) => inRepoScope(scope, r, null))
}

function taskLabel(taskId: string): string {
  const t = parseTaskId(taskId)
  return t ? `${t.repo}#${t.issue}` : taskId
}

function useQueryString(): string {
  const [params] = useSearchParams()
  const qs = params.toString()
  return qs ? `?${qs}` : ""
}

export function RunsPage() {
  const params = useParams()
  const id = params.id ?? null
  const runs = useRuns()
  const liveRun = useLiveRun()
  const all = useMemo(() => runs.data ?? [], [runs.data])
  const live = liveRun.data

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b px-6 py-4">
        <PageHeader
          className="border-b-0 pb-0"
          title="Runs"
          description="Every stretch of agent work, step by step: what it read, ran, asked and changed, and how long each step took."
        />
      </div>
      <div className="flex min-h-0 flex-1">
        <aside className="w-[232px] shrink-0 overflow-y-auto border-r px-2 py-3">
          <ScopeRail
            label="runs"
            entries={all.map((r) => ({
              taskId: r.taskIds[0] ?? null,
              repo: r.taskIds.length ? null : (r.repos?.[0] ?? null),
              attention: statusOf(r, live) !== "finished",
            }))}
          />
        </aside>
        <RunList
          runs={all}
          live={live}
          loading={runs.isLoading}
          error={runs.isError ? (runs.error as Error).message : null}
          selectedId={id}
        />
        {id && (
          <section className="min-w-0 flex-1 overflow-y-auto">
            <div key={id} className="fade-in px-6 pb-10 pt-4">
              <RunDetailView id={id} />
            </div>
          </section>
        )}
      </div>
    </div>
  )
}

type RunFilter = "all" | "live" | "waiting" | "finished" | "errors"

const RUN_FILTERS: { id: RunFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "live", label: "Live" },
  { id: "waiting", label: "Waiting" },
  { id: "finished", label: "Finished" },
  { id: "errors", label: "With errors" },
]

function FilterRow<T extends string>({
  label,
  options,
  value,
  counts,
  onChange,
}: {
  label: string
  options: { id: T; label: string }[]
  value: T
  counts: Record<T, number>
  onChange: (id: T) => void
}) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-1">
      {options.map((f) => (
        <button
          key={f.id}
          type="button"
          onClick={() => onChange(f.id)}
          aria-current={value === f.id}
          className={cn(
            "flex items-center rounded-md px-2.5 py-1.5 text-left text-sm text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground",
            value === f.id && "bg-muted font-medium text-foreground",
          )}
        >
          {f.label}
          <span key={counts[f.id]} className="count-pop ml-2 text-xs tabular-nums">
            {counts[f.id] || ""}
          </span>
        </button>
      ))}
    </nav>
  )
}

function RunList({
  runs: all,
  live,
  loading,
  error,
  selectedId,
}: {
  runs: RunSummary[]
  live?: LiveRun
  loading: boolean
  error: string | null
  selectedId: string | null
}) {
  const [scope] = useScope()
  const qs = useQueryString()
  const [filter, setFilter] = useState<RunFilter>("all")
  const compact = Boolean(selectedId)

  const scoped = all.filter((r) => runInScope(scope, r))
  const counts: Record<RunFilter, number> = { all: scoped.length, live: 0, waiting: 0, finished: 0, errors: 0 }
  for (const r of scoped) {
    counts[statusOf(r, live)] += 1
    if (r.errors > 0) counts.errors += 1
  }
  const shown = scoped.filter((r) =>
    filter === "all" ? true : filter === "errors" ? r.errors > 0 : statusOf(r, live) === filter,
  )
  const groups: { label: string; rows: RunSummary[] }[] = []
  for (const r of shown) {
    const label = dayBucket(r.endedAt)
    const g = groups.at(-1)
    if (g && g.label === label) g.rows.push(r)
    else groups.push({ label, rows: [r] })
  }

  return (
    <div
      className={cn(
        "min-h-0 flex-col",
        compact ? "hidden w-[400px] shrink-0 border-r 2xl:flex" : "flex min-w-0 flex-1",
      )}
    >
      <div className={cn("shrink-0 border-b py-2.5", compact ? "px-3" : "px-6")}>
        <div className={cn(!compact && "max-w-4xl")}>
          <FilterRow label="Filter runs" options={RUN_FILTERS} value={filter} counts={counts} onChange={setFilter} />
        </div>
      </div>
      <div className={cn("min-h-0 flex-1 overflow-y-auto py-4", compact ? "px-3" : "px-6")}>
        <div key={`${scope.repo}#${scope.issue}#${filter}`} className={cn("fade-in space-y-5", !compact && "max-w-4xl")}>
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading runs…</p>
          ) : error ? (
            <EmptyNote>{error}</EmptyNote>
          ) : groups.length === 0 ? (
            <EmptyNote>
              {all.length === 0
                ? "No runs yet. Each time the agent works, its run shows up here."
                : scope.repo
                  ? `No runs for this ${scope.issue ? "issue" : "repository"}${filter === "all" ? "" : " with this filter"}.`
                  : "No runs match this filter."}
            </EmptyNote>
          ) : (
            groups.map((g) => (
              <div key={g.label}>
                <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{g.label}</h3>
                <ul className="stagger divide-y rounded-md border">
                  {g.rows.map((r) => (
                    <RunRow
                      key={r.id}
                      run={r}
                      status={statusOf(r, live)}
                      qs={qs}
                      active={r.id === selectedId}
                      compact={compact}
                    />
                  ))}
                </ul>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

function LivePill({ status }: { status: RunStatus }) {
  if (status === "finished") return null
  const waiting = status === "waiting"
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 text-2xs font-medium leading-4",
        waiting ? "border-warning/40 text-warning" : "border-success/40 text-success",
      )}
    >
      <span className={cn("pulse-dot size-1.5 rounded-full", waiting ? "bg-warning text-warning" : "bg-success text-success")} />
      {waiting ? "Waiting" : "Live"}
    </span>
  )
}

function Dot() {
  return <span aria-hidden className="text-muted-foreground/60">·</span>
}

function StatusIcon({ run, status }: { run: RunSummary; status: RunStatus }) {
  if (status === "live") return <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-success" />
  if (status === "waiting") return <MessageCircleQuestion className="mt-0.5 size-4 shrink-0 text-warning" />
  if (run.errors > 0) return <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" />
  return <CircleCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
}

function RunRow({
  run,
  status,
  qs,
  active,
  compact,
}: {
  run: RunSummary
  status: RunStatus
  qs: string
  active: boolean
  compact: boolean
}) {
  return (
    <li>
      <Link
        to={`/runs/${run.id}${qs}`}
        aria-current={active ? "page" : undefined}
        className={cn(
          "relative flex w-full gap-3 px-3 py-2.5 text-left outline-none transition-colors duration-150 focus-visible:bg-muted/60",
          active ? "bg-accent" : "hover:bg-muted/60",
        )}
      >
        {active && <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-r bg-brand" />}
        <StatusIcon run={run} status={status} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 truncate text-sm font-medium" title={run.title}>
              {run.title}
            </span>
            <LivePill status={status} />
            <span className="ml-auto shrink-0 text-xs text-muted-foreground" title={new Date(run.endedAt).toLocaleString()}>
              {ago(run.endedAt)}
            </span>
          </span>
          <span className="tnum mt-0.5 flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-xs text-muted-foreground">
            <span className="font-mono">{dur(span(run)) || "0s"}</span>
            <Dot />
            <span>{plural(run.steps, "step")}</span>
            <Dot />
            <span>
              {plural(run.filesEdited.length, "file")}
              {!compact && " changed"}
            </span>
            {run.errors > 0 && (
              <>
                <Dot />
                <span className="text-danger">{run.errors} failed</span>
              </>
            )}
            {run.taskIds.slice(0, compact ? 1 : 2).map((t) => (
              <span key={t} className="shrink-0 rounded border px-1 font-mono text-2xs leading-4" title={t}>
                {taskLabel(t)}
              </span>
            ))}
            {run.taskIds.length === 0 &&
              (run.repos ?? []).slice(0, 1).map((r) => (
                <span key={r} className="shrink-0 rounded border px-1 font-mono text-2xs leading-4" title={r}>
                  {r.split("/")[1]}
                </span>
              ))}
            {!compact && <span className="ml-auto shrink-0 truncate font-mono text-2xs">{run.agent}</span>}
          </span>
        </span>
      </Link>
    </li>
  )
}

function scrollParent(el: HTMLElement | null): HTMLElement | null {
  let p = el?.parentElement ?? null
  while (p) {
    const oy = getComputedStyle(p).overflowY
    if (oy === "auto" || oy === "scroll") return p
    p = p.parentElement
  }
  return null
}

type KindFilter = "all" | "files" | "commands" | "web" | "questions" | "errors"

const KIND_FILTERS: { id: KindFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "files", label: "Files" },
  { id: "commands", label: "Commands" },
  { id: "web", label: "Web" },
  { id: "questions", label: "Questions" },
  { id: "errors", label: "Errors" },
]

function isWeb(s: RunStep): boolean {
  return s.kind === "fetch" || (s.kind === "search" && s.label.startsWith("Search the web"))
}

function matches(s: RunStep, f: KindFilter): boolean {
  switch (f) {
    case "all":
      return true
    case "files":
      return s.kind === "read" || s.kind === "edit" || s.kind === "commit" || (s.kind === "search" && !isWeb(s))
    case "commands":
      return s.kind === "command"
    case "web":
      return isWeb(s)
    case "questions":
      return s.kind === "ask"
    case "errors":
      return s.ok === false || s.kind === "error"
  }
}

function filterSteps(steps: RunStep[], f: KindFilter): RunStep[] {
  if (f === "all") return steps
  const out: RunStep[] = []
  for (const s of steps) {
    const kids = s.children ? filterSteps(s.children, f) : []
    if (matches(s, f) || kids.length) out.push({ ...s, children: kids.length ? kids : undefined })
  }
  return out
}

function countKinds(turns: RunTurn[]): Record<KindFilter, number> {
  const c: Record<KindFilter, number> = { all: 0, files: 0, commands: 0, web: 0, questions: 0, errors: 0 }
  const walk = (steps: RunStep[]) => {
    for (const s of steps) {
      if (s.kind !== "thinking" && s.kind !== "prompt") c.all += 1
      for (const f of KIND_FILTERS) if (f.id !== "all" && matches(s, f.id)) c[f.id] += 1
      if (s.children) walk(s.children)
    }
  }
  for (const t of turns) walk(t.steps)
  return c
}

function RunDetailView({ id }: { id: string }) {
  const run = useRun(id)
  const liveRun = useLiveRun()
  const qs = useQueryString()
  const [kind, setKind] = useState<KindFilter>("all")
  const endRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const d = run.data
  const status = d ? statusOf(d, liveRun.data) : "finished"
  const live = liveRun.data && liveRun.data.id === id && liveRun.data.state !== "idle" ? liveRun.data : null
  const following = Boolean(d && status !== "finished")
  const stepTotal = d ? d.turns.reduce((n, t) => n + t.steps.length, 0) : 0
  const kindCounts = useMemo(() => (d ? countKinds(d.turns) : null), [d])
  const loaded = Boolean(d)

  useEffect(() => {
    const scroller = scrollParent(endRef.current)
    if (!scroller) return
    const onScroll = () => {
      stick.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 64
    }
    scroller.addEventListener("scroll", onScroll, { passive: true })
    return () => scroller.removeEventListener("scroll", onScroll)
  }, [loaded])

  useEffect(() => {
    if (!following || !stick.current) return
    const scroller = scrollParent(endRef.current)
    if (scroller) scroller.scrollTop = scroller.scrollHeight
  }, [following, stepTotal, live?.state])

  const back = (
    <Link
      to={`/runs${qs}`}
      className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground 2xl:hidden"
    >
      <ArrowLeft className="size-3.5" /> All runs
    </Link>
  )

  if (run.isLoading) {
    return (
      <div className="space-y-4">
        {back}
        <p className="text-sm text-muted-foreground">Loading run…</p>
      </div>
    )
  }
  if (run.isError || !d || !kindCounts) {
    return (
      <div className="space-y-4">
        {back}
        <EmptyNote>{run.error ? (run.error as Error).message : "Run not found."}</EmptyNote>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {back}
      <header className="flex items-start gap-4 border-b pb-4">
        <div className="min-w-0 flex-1">
          <h1 className="flex min-w-0 items-center gap-2 text-xl font-semibold text-foreground">
            <span className="truncate" title={d.title}>
              {d.title}
            </span>
            <LivePill status={status} />
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            <span title={new Date(d.startedAt).toLocaleString()}>Started {ago(d.startedAt)}</span>
            {d.taskIds.length > 0 ? (
              d.taskIds.map((t) => {
                const ref = parseTaskId(t)
                return ref ? (
                  <Link
                    key={t}
                    to={`/runs?repo=${encodeURIComponent(`${ref.owner}/${ref.repo}`)}&issue=${ref.issue}`}
                    className="rounded border px-1.5 font-mono text-xs leading-5 hover:border-brand hover:text-brand"
                    title={`Show runs for ${ref.owner}/${ref.repo}#${ref.issue}`}
                  >
                    {ref.owner}/{ref.repo}#{ref.issue}
                  </Link>
                ) : (
                  <span key={t} className="rounded border px-1.5 font-mono text-xs leading-5">
                    {t}
                  </span>
                )
              })
            ) : d.repos?.length ? (
              d.repos.map((r) => (
                <Link
                  key={r}
                  to={`/runs?repo=${encodeURIComponent(r)}`}
                  className="rounded border px-1.5 font-mono text-xs leading-5 hover:border-brand hover:text-brand"
                  title={`Show runs for ${r}`}
                >
                  {r}
                </Link>
              ))
            ) : (
              <span className="text-xs">not tied to an issue</span>
            )}
          </p>
        </div>
        <span
          className="mt-1 shrink-0 rounded border px-1.5 font-mono text-2xs leading-[18px] text-muted-foreground"
          title={
            d.dataSource === "transcript"
              ? "Built from the agent's own session records: every step, with timings and tokens."
              : "Built from what the dashboard observed: terminal activity, commits and pipeline files."
          }
        >
          source: {d.sourceLabel}
        </span>
      </header>
      <Overview run={d} />
      <div className="space-y-2">
        <FilterRow label="Filter steps" options={KIND_FILTERS} value={kind} counts={kindCounts} onChange={setKind} />
        <Timeline run={d} live={live} filter={kind} />
      </div>
      <div ref={endRef} />
    </div>
  )
}

function Stat({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return (
    <div className="min-w-0" title={title}>
      <dt className="text-2xs text-muted-foreground">{label}</dt>
      <dd className="tnum mt-0.5 truncate font-mono text-[13px] text-foreground">{children}</dd>
    </div>
  )
}

function Overview({ run }: { run: RunDetail }) {
  const t = run.tokens
  const totalIn = t ? t.input + t.cacheRead + t.cacheWrite : 0
  return (
    <div className="space-y-5">
      <dl className="flex flex-wrap gap-x-8 gap-y-3">
        <Stat label="Started" title={new Date(run.startedAt).toLocaleString()}>
          {clock(run.startedAt)}
        </Stat>
        <Stat label="Duration">{dur(span(run)) || "0s"}</Stat>
        <Stat label="Steps">{run.steps}</Stat>
        <Stat label="Prompts">{run.prompts}</Stat>
        <Stat label="Failed">
          <span className={cn(run.errors > 0 && "text-danger")}>{run.errors}</span>
        </Stat>
        {t && (
          <>
            <Stat
              label="Tokens in"
              title={`${totalIn.toLocaleString()} input tokens: ${t.input.toLocaleString()} new, ${t.cacheRead.toLocaleString()} read from cache, ${t.cacheWrite.toLocaleString()} written to cache`}
            >
              {compact(totalIn)}
            </Stat>
            <Stat label="Tokens out" title={`${t.output.toLocaleString()} output tokens`}>
              {compact(t.output)}
            </Stat>
            <Stat label="From cache">{totalIn ? `${Math.round((t.cacheRead / totalIn) * 100)}%` : "0%"}</Stat>
          </>
        )}
        <Stat label="Agent">{run.agent}</Stat>
      </dl>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <ActivityMix run={run} />
        <FilesTouched files={run.files} />
      </div>
    </div>
  )
}

function SubHeading({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-2 flex items-baseline gap-2">
      <h2 className="text-xs font-semibold text-foreground">{children}</h2>
      {aside && <span className="tnum text-2xs text-muted-foreground">{aside}</span>}
    </div>
  )
}

function ActivityMix({ run }: { run: RunDetail }) {
  const entries = (Object.entries(run.stepCounts) as [StepKind, number][])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
  const total = entries.reduce((n, [, c]) => n + c, 0)
  return (
    <div className="min-w-0">
      <SubHeading aside={plural(total, "step")}>Activity</SubHeading>
      {total === 0 ? (
        <p className="text-[13px] text-muted-foreground">No steps recorded.</p>
      ) : (
        <>
          <div className="flex h-1.5 gap-px overflow-hidden rounded-full" role="img" aria-label="Steps by kind">
            {entries.map(([kind, n]) => (
              <span key={kind} className={KIND[kind].bar} style={{ flexGrow: n }} title={`${KIND[kind].name}: ${n}`} />
            ))}
          </div>
          <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1">
            {entries.map(([kind, n]) => (
              <li key={kind} className="flex items-center gap-1.5 text-xs">
                <span className={cn("size-2 rounded-[2px]", KIND[kind].bar)} />
                <span className="text-foreground">{KIND[kind].name}</span>
                <span className="tnum font-mono text-2xs text-muted-foreground">{n}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function repoLink(file: RunFile): string | null {
  if (!file.repo) return null
  const [owner, name] = file.repo.split("/")
  if (!owner || !name) return null
  return `/repo/${owner}/${name}?tab=files&path=${encodeURIComponent(file.path)}`
}

function Delta({ added, removed }: { added?: number; removed?: number }) {
  if (!added && !removed) return null
  return (
    <span className="tnum shrink-0 font-mono text-2xs">
      <span className="text-success">+{added ?? 0}</span> <span className="text-danger">−{removed ?? 0}</span>
    </span>
  )
}

function FilesTouched({ files }: { files: RunFile[] }) {
  const [all, setAll] = useState(false)
  const shown = all ? files : files.slice(0, 8)
  return (
    <div className="min-w-0">
      <SubHeading aside={plural(files.length, "file")}>Files touched</SubHeading>
      {files.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">No files read or changed.</p>
      ) : (
        <div className="text-xs">
          <div className="grid grid-cols-[minmax(0,1fr)_44px_76px] gap-x-3 border-b pb-1 text-2xs text-muted-foreground">
            <span>Path</span>
            <span className="text-right">Reads</span>
            <span className="text-right">Changes</span>
          </div>
          <ul>
            {shown.map((f) => {
              const href = repoLink(f)
              const short = f.repo?.split("/")[1]
              const name = (
                <>
                  {short && <span className="text-muted-foreground">{short}/</span>}
                  {f.path}
                </>
              )
              const full = f.repo ? `${f.repo}: ${f.path}` : f.path
              return (
                <li key={`${f.repo ?? ""}:${f.path}`} className="grid h-6 grid-cols-[minmax(0,1fr)_44px_76px] items-center gap-x-3">
                  {href ? (
                    <Link
                      to={href}
                      className="min-w-0 truncate font-mono hover:text-brand hover:underline"
                      title={`Open ${full} in the repo's files`}
                    >
                      {name}
                    </Link>
                  ) : (
                    <span className="min-w-0 truncate font-mono" title={full}>
                      {name}
                    </span>
                  )}
                  <span className="tnum text-right font-mono text-2xs text-muted-foreground">{f.reads || "–"}</span>
                  <span className="text-right">
                    {f.edits ? (
                      <Delta added={f.added} removed={f.removed} />
                    ) : (
                      <span className="text-2xs text-muted-foreground">–</span>
                    )}
                  </span>
                </li>
              )
            })}
          </ul>
          {files.length > 8 && (
            <button
              type="button"
              onClick={() => setAll((v) => !v)}
              className="mt-1 text-2xs text-muted-foreground hover:text-foreground"
            >
              {all ? "Show fewer" : `Show all ${files.length}`}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function maxDuration(turns: RunTurn[]): number {
  let max = 0
  const walk = (steps: RunStep[]) => {
    for (const s of steps) {
      if (s.durationMs && s.kind !== "ask") max = Math.max(max, s.durationMs)
      if (s.children) walk(s.children)
    }
  }
  for (const t of turns) walk(t.steps)
  return max
}

// Thinking is shown as a small mark on the step it led to, not as its own row;
// a trailing thought with nothing after it keeps its row.
function foldThinking(steps: RunStep[]): { step: RunStep; thoughtMs?: number }[] {
  const out: { step: RunStep; thoughtMs?: number }[] = []
  let pending: number | undefined
  steps.forEach((step, i) => {
    if (step.kind === "thinking" && i < steps.length - 1) {
      pending = (pending ?? 0) + (step.durationMs ?? 0)
      return
    }
    out.push({ step, thoughtMs: pending })
    pending = undefined
  })
  return out
}

function turnSpan(turn: RunTurn): number {
  const first = turn.prompt?.at ?? turn.steps[0]?.at
  const lastStep = turn.steps.at(-1)
  const last = lastStep?.endAt ?? lastStep?.at
  return first && last ? Math.max(0, Date.parse(last) - Date.parse(first)) : 0
}

function Timeline({ run, live, filter }: { run: RunDetail; live: LiveRun | null; filter: KindFilter }) {
  const max = useMemo(() => maxDuration(run.turns), [run.turns])
  const turns = run.turns
    .map((turn, i) => ({ turn, index: i + 1, steps: filterSteps(turn.steps, filter) }))
    .filter((t) => filter === "all" || t.steps.length > 0)
  return (
    <section aria-label="Timeline">
      {turns.length === 0 && (
        <p className="py-6 text-center text-sm text-muted-foreground">No steps of this kind in this run.</p>
      )}
      {turns.map(({ turn, index, steps }) => (
        <div key={turn.prompt?.id ?? `turn-${index}`} className="mb-2">
          <TurnHeader turn={turn} index={index} count={steps.filter((s) => s.kind !== "thinking").length} />
          <ol className="stagger pt-1">
            {(filter === "all" ? foldThinking(steps) : steps.map((step) => ({ step, thoughtMs: undefined }))).map(
              ({ step, thoughtMs }) => (
                <StepRow key={step.id} step={step} max={max} thoughtMs={thoughtMs} />
              ),
            )}
          </ol>
        </div>
      ))}
      {live && filter === "all" && (
        <div className="fade-in mt-1 grid h-7 grid-cols-[12px_56px_16px_minmax(0,1fr)] items-center gap-x-2.5 px-2 text-[13px]">
          <span />
          <span className="tnum font-mono text-2xs text-muted-foreground">{clock(live.since)}</span>
          {live.state === "waiting" ? (
            <MessageCircleQuestion className="size-3.5 text-warning" />
          ) : (
            <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
          )}
          {live.state === "waiting" ? (
            <Link to="/questions" className="truncate text-brand hover:underline">
              Waiting for your answer
            </Link>
          ) : (
            <span className="truncate text-muted-foreground">Working…</span>
          )}
        </div>
      )}
    </section>
  )
}

function TurnHeader({ turn, index, count }: { turn: RunTurn; index: number; count: number }) {
  const [open, setOpen] = useState(false)
  const prompt = turn.prompt
  const text = prompt ? (prompt.preview ?? prompt.label) : ""
  const long = text.length > 140 || text.includes("\n")
  return (
    <>
      <div className="sticky top-0 z-10 -mx-2 grid h-8 grid-cols-[12px_56px_16px_minmax(0,1fr)_auto] items-center gap-x-2.5 border-b bg-background px-2">
        <span className="flex justify-center text-muted-foreground">
          {prompt && long && (
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              aria-label={open ? "Hide the full prompt" : "Show the full prompt"}
              className="rounded hover:text-foreground"
            >
              <ChevronRight className={cn("size-3 transition-transform duration-150", open && "rotate-90")} />
            </button>
          )}
        </span>
        <span className="tnum font-mono text-2xs text-muted-foreground">{clock(prompt?.at ?? turn.steps[0]?.at)}</span>
        <User className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 text-xs font-semibold text-foreground">Turn {index}</span>
          <span className="min-w-0 truncate text-[13px] text-foreground" title={text || undefined}>
            {prompt ? prompt.label : <span className="text-muted-foreground">Observed activity</span>}
          </span>
        </span>
        <span className="tnum shrink-0 text-2xs text-muted-foreground">
          {plural(count, "step")}
          {turnSpan(turn) > 0 && ` · ${dur(turnSpan(turn))}`}
        </span>
      </div>
      {open && prompt && (
        <p className="fade-in ml-[90px] mt-1.5 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-[5px] bg-muted/60 px-3 py-2 text-[13px] leading-5">
          {text}
        </p>
      )}
    </>
  )
}

function DurationBar({ step, max }: { step: RunStep; max: number }) {
  const ms = step.durationMs
  if (ms === undefined || ms === null) return <span />
  const pct = max > 0 ? Math.min(100, Math.max(4, Math.sqrt(Math.min(ms, max) / max) * 100)) : 4
  const failed = step.ok === false
  return (
    <span
      className="flex items-center justify-end gap-2"
      title={`${dur(ms)}${step.tokensOut ? ` · ${step.tokensOut.toLocaleString()} output tokens` : ""}`}
    >
      <span className="tnum font-mono text-2xs text-muted-foreground">{dur(ms)}</span>
      <span className="h-1 w-10 shrink-0 overflow-hidden rounded-full bg-muted">
        <span
          className={cn("block h-full rounded-full", failed ? "bg-danger/70" : "bg-muted-foreground/45")}
          style={{ width: `${pct}%` }}
        />
      </span>
    </span>
  )
}

function stepTitle(step: RunStep): string {
  return [step.label, step.detail, step.target].filter(Boolean).join("\n")
}

function StepRow({
  step,
  max,
  nested = false,
  thoughtMs,
}: {
  step: RunStep
  max: number
  nested?: boolean
  thoughtMs?: number
}) {
  const [open, setOpen] = useState(false)
  const meta = KIND[step.kind] ?? KIND.other
  const Icon = meta.icon
  const failed = step.ok === false || step.kind === "error"
  const expandable = Boolean(step.preview)
  const mono = step.kind === "command"
  const muted = step.kind === "thinking" || step.kind === "note"
  const showTarget = step.target && step.kind !== "fetch" && !step.label.includes(step.target)
  const label = step.kind === "prompt" ? `You: ${step.label}` : step.kind === "thinking" ? "Thinking" : step.label

  return (
    <li>
      <div
        role={expandable ? "button" : undefined}
        tabIndex={expandable ? 0 : undefined}
        aria-expanded={expandable ? open : undefined}
        onClick={expandable ? () => setOpen((v) => !v) : undefined}
        onKeyDown={
          expandable
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault()
                  setOpen((v) => !v)
                }
              }
            : undefined
        }
        title={stepTitle(step)}
        className={cn(
          "relative grid h-7 grid-cols-[12px_56px_16px_minmax(0,1fr)_auto_96px] items-center gap-x-2.5 rounded-[5px] px-2 outline-none transition-colors duration-150",
          expandable && "cursor-pointer hover:bg-muted/60 focus-visible:ring-1 focus-visible:ring-ring",
        )}
      >
        {failed && <span className="absolute inset-y-1 left-0 w-0.5 rounded-full bg-danger" />}
        <span className="flex justify-center text-muted-foreground">
          {expandable && <ChevronRight className={cn("size-3 transition-transform duration-150", open && "rotate-90")} />}
        </span>
        <span className="tnum font-mono text-2xs text-muted-foreground">{clock(step.at)}</span>
        <Icon
          className={cn(
            "size-3.5",
            failed ? "text-danger" : step.kind === "ask" ? "text-warning" : "text-muted-foreground",
          )}
          strokeWidth={1.75}
        />
        <span className="flex min-w-0 items-baseline gap-2">
          <span
            className={cn(
              "min-w-0 truncate",
              mono ? "font-mono text-xs" : "text-[13px]",
              muted ? "text-muted-foreground" : "text-foreground",
              failed && "text-danger",
            )}
          >
            {label}
          </span>
          {step.detail && !nested && (
            <span className="min-w-0 shrink-[4] truncate text-xs text-muted-foreground">{step.detail}</span>
          )}
        </span>
        <span className={cn("flex min-w-0 items-center justify-end gap-2", nested ? "max-w-[140px]" : "max-w-[220px]")}>
          {thoughtMs !== undefined && (
            <span
              className="tnum flex shrink-0 items-center gap-1 font-mono text-2xs text-muted-foreground/80"
              title={`Thought for ${dur(thoughtMs)} before this step`}
            >
              <Brain className="size-3" strokeWidth={1.75} />
              {dur(thoughtMs)}
            </span>
          )}
          {showTarget && <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">{step.target}</span>}
          <Delta added={step.added} removed={step.removed} />
        </span>
        <DurationBar step={step} max={max} />
      </div>
      {open && step.preview && <Preview step={step} />}
      {step.children && step.children.length > 0 && (
        <ol className="mb-1 ml-[106px] border-l pl-1">
          {foldThinking(step.children).map(({ step: c, thoughtMs: t }) => (
            <StepRow key={c.id} step={c} max={max} thoughtMs={t} nested />
          ))}
        </ol>
      )}
    </li>
  )
}

function Preview({ step }: { step: RunStep }) {
  const text = step.preview ?? ""
  const prose = step.kind === "message" || step.kind === "prompt" || step.kind === "note"
  const diff = step.kind === "edit" && /^[+-] /m.test(text)
  return (
    <div className="fade-in mb-1.5 ml-[114px] mr-2">
      {prose ? (
        <p className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-[5px] border bg-sunken px-3 py-2 text-[13px] leading-5">
          {text}
        </p>
      ) : (
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-[5px] border bg-sunken px-3 py-2 font-mono text-xs leading-[18px] text-foreground/90">
          {diff
            ? text.split("\n").map((line, i) => (
                <span
                  key={i}
                  className={cn("block", line.startsWith("+ ") && "text-success", line.startsWith("- ") && "text-danger")}
                >
                  {line || " "}
                </span>
              ))
            : text}
        </pre>
      )}
    </div>
  )
}
