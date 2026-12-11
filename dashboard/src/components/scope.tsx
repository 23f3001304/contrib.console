import { useMemo, type ReactNode } from "react"
import { useSearchParams } from "react-router-dom"
import { ChevronRight } from "lucide-react"
import { cn } from "@/lib/utils"
import { useQueue } from "@/lib/bus/hooks"

export interface TaskRef {
  owner: string
  repo: string
  issue: number
}

export interface Scope {
  repo: string | null
  issue: number | null
}

const TASK_ID = /^(.+?)__(.+?)__(\d+)$/

// eslint-disable-next-line react-refresh/only-export-components
export function parseTaskId(taskId?: string | null): TaskRef | null {
  const m = taskId ? TASK_ID.exec(taskId) : null
  return m ? { owner: m[1], repo: m[2], issue: Number(m[3]) } : null
}

// eslint-disable-next-line react-refresh/only-export-components
export function useScope(): [Scope, (next: Scope) => void] {
  const [params, setParams] = useSearchParams()
  const scope: Scope = {
    repo: params.get("repo"),
    issue: params.get("issue") ? Number(params.get("issue")) : null,
  }
  const set = (next: Scope) => {
    const p = new URLSearchParams(params)
    if (next.repo) p.set("repo", next.repo)
    else p.delete("repo")
    if (next.repo && next.issue) p.set("issue", String(next.issue))
    else p.delete("issue")
    setParams(p, { replace: true })
  }
  return [scope, set]
}

// eslint-disable-next-line react-refresh/only-export-components
export function inScope(scope: Scope, taskId?: string | null): boolean {
  if (!scope.repo) return true
  const t = parseTaskId(taskId)
  if (!t || `${t.owner}/${t.repo}` !== scope.repo) return false
  return scope.issue ? t.issue === scope.issue : true
}

// For items that belong to a repo but may not map to an issue.
// eslint-disable-next-line react-refresh/only-export-components
export function inRepoScope(scope: Scope, repo: string, issue: number | null): boolean {
  if (!scope.repo) return true
  if (repo !== scope.repo) return false
  return scope.issue ? issue === scope.issue : true
}

export interface ScopeEntry {
  taskId?: string | null
  // owner/name, for entries that belong to a repo but not to an issue
  repo?: string | null
  attention?: boolean
}

interface RepoNode {
  repo: string
  count: number
  attention: number
  issues: { issue: number; count: number; attention: number }[]
}

export function ScopeRail({
  entries,
  label = "items",
  repos: seed = [],
}: {
  entries: ScopeEntry[]
  label?: string
  // owner/name of repos to list even when they have no entries yet
  repos?: string[]
}) {
  const [scope, setScope] = useScope()
  const queue = useQueue()
  const titles = useMemo(() => {
    const m = new Map<string, string>()
    for (const q of queue.data ?? []) m.set(q.taskId, q.issueTitle)
    return m
  }, [queue.data])

  const tree = useMemo(() => {
    const repos = new Map<string, RepoNode>()
    for (const r of seed) repos.set(r, { repo: r, count: 0, attention: 0, issues: [] })
    let other = 0
    for (const e of entries) {
      const t = parseTaskId(e.taskId)
      if (!t && e.repo) {
        const node = repos.get(e.repo) ?? { repo: e.repo, count: 0, attention: 0, issues: [] }
        node.count += 1
        if (e.attention) node.attention += 1
        repos.set(e.repo, node)
        continue
      }
      if (!t) {
        other += 1
        continue
      }
      const key = `${t.owner}/${t.repo}`
      const node = repos.get(key) ?? { repo: key, count: 0, attention: 0, issues: [] }
      node.count += 1
      if (e.attention) node.attention += 1
      let issue = node.issues.find((i) => i.issue === t.issue)
      if (!issue) {
        issue = { issue: t.issue, count: 0, attention: 0 }
        node.issues.push(issue)
      }
      issue.count += 1
      if (e.attention) issue.attention += 1
      repos.set(key, node)
    }
    const list = [...repos.values()].sort((a, b) => b.attention - a.attention || a.repo.localeCompare(b.repo))
    for (const r of list) r.issues.sort((a, b) => b.attention - a.attention || b.issue - a.issue)
    return { list, other }
  }, [entries, seed])

  const titleFor = (repo: string, issue: number) => titles.get(`${repo.replace("/", "__")}__${issue}`)

  return (
    <nav aria-label="Filter by repository and issue" className="space-y-0.5 text-[13px]">
      <RailRow
        active={!scope.repo}
        onClick={() => setScope({ repo: null, issue: null })}
        count={entries.length}
        attention={entries.filter((e) => e.attention).length}
      >
        All {label}
      </RailRow>
      {tree.list.map((r) => {
        const repoActive = scope.repo === r.repo
        return (
          <div key={r.repo} className="pt-1">
            <RailRow
              active={repoActive && !scope.issue}
              onClick={() => setScope({ repo: r.repo, issue: null })}
              count={r.count}
              attention={r.attention}
              icon={<ChevronRight className={cn("size-3 shrink-0 transition-transform duration-150", repoActive && "rotate-90")} />}
              title={r.repo}
            >
              <span className="truncate">
                <span className="text-muted-foreground">{r.repo.split("/")[0]}/</span>
                {r.repo.split("/")[1]}
              </span>
            </RailRow>
            {repoActive && r.issues.length > 0 && (
              <div className="ml-[13px] mt-0.5 space-y-0.5 border-l pl-2 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1">
                {r.issues.map((i) => {
                  const title = titleFor(r.repo, i.issue)
                  return (
                    <RailRow
                      key={i.issue}
                      active={scope.issue === i.issue}
                      onClick={() => setScope({ repo: r.repo, issue: i.issue })}
                      count={i.count}
                      attention={i.attention}
                      title={title ? `#${i.issue} ${title}` : `#${i.issue}`}
                    >
                      <span className="tnum shrink-0 font-mono text-xs">#{i.issue}</span>
                      {title && <span className="min-w-0 truncate text-muted-foreground">{title}</span>}
                    </RailRow>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
      {tree.other > 0 && (
        <p className="px-2 pt-2 text-xs text-muted-foreground">{tree.other} not tied to an issue</p>
      )}
    </nav>
  )
}

function RailRow({
  active,
  onClick,
  count,
  attention = 0,
  icon,
  title,
  children,
}: {
  active: boolean
  onClick: () => void
  count?: number
  attention?: number
  icon?: ReactNode
  title?: string
  children: ReactNode
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      aria-current={active}
      className={cn(
        "flex h-7 w-full items-center gap-1.5 rounded-[5px] px-2 text-left transition-colors duration-150",
        active ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
      )}
    >
      {icon}
      <span className="flex min-w-0 flex-1 items-center gap-1.5">{children}</span>
      {attention > 0 ? (
        <span
          title={`${attention} need${attention === 1 ? "s" : ""} you`}
          className="tnum min-w-[18px] rounded-full bg-primary px-1.5 text-center font-mono text-2xs leading-[18px] text-primary-foreground"
        >
          {attention}
        </span>
      ) : count ? (
        <span
          className={cn(
            "tnum min-w-[18px] rounded-full px-1.5 text-center font-mono text-2xs leading-[18px] text-muted-foreground",
            active ? "bg-background" : "bg-muted",
          )}
        >
          {count}
        </span>
      ) : null}
    </button>
  )
}

export function ScopedLayout({ rail, children }: { rail: ReactNode; children: ReactNode }) {
  return (
    <div className="@container">
      <div className="grid gap-6 @2xl:grid-cols-[220px_minmax(0,1fr)]">
        <aside className="min-w-0 @2xl:sticky @2xl:top-4 @2xl:self-start">{rail}</aside>
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  )
}
