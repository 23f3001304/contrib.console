import { useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { cn } from "@/lib/utils"
import { EmptyNote } from "@/components/empty-note"
import { PageHeader, SectionHeading } from "@/components/page-header"
import {
  useUsageStats,
  useUsageHistory,
  useWorkerStatus,
  useWorkerSessionUsage,
  useSchedule,
} from "@/lib/bus/hooks"
import type { UsageHistoryEntry, UsageStats } from "@/lib/bus/client"
import { ago, clockTime, timeZoneName } from "@/lib/time"
import { useCurrentTask, workerDotClass, workerState } from "@/lib/worker-state"

type AgentId = "claude" | "agy"
type PerAgent<T> = Partial<Record<AgentId, T>>
type HistoryRow = { timestamp: string } & PerAgent<UsageHistoryEntry>

const AGENTS: { id: AgentId; label: string }[] = [
  { id: "claude", label: "Claude" },
  { id: "agy", label: "agy" },
]

export function StatusPanel() {
  const statsQuery = useUsageStats()
  const historyQuery = useUsageHistory()
  const workerQuery = useWorkerStatus()
  const sessionUsageQuery = useWorkerSessionUsage()
  const scheduleQuery = useSchedule()
  const task = useCurrentTask()

  const stats = statsQuery.data as unknown as PerAgent<UsageStats> | null | undefined
  const history = (historyQuery.data ?? []) as unknown as HistoryRow[]
  const worker = workerQuery.data
  const sessionUsage = sessionUsageQuery.data
  const view = workerState(worker)

  const command = scheduleQuery.data?.agentCommand?.toLowerCase()
  const inUse: AgentId | null = command ? (command.includes("claude") ? "claude" : "agy") : null
  const [picked, setPicked] = useState<AgentId | null>(null)
  const activeTab: AgentId = picked ?? inUse ?? "claude"

  const tabStats = stats?.[activeTab]
  const rows = history
    .map((entry) => ({ at: entry.timestamp, stats: entry[activeTab] }))
    .filter((r): r is { at: string; stats: UsageHistoryEntry } => Boolean(r.stats))
  const lastChecked = latest(tabStats?.lastUpdated, rows.at(-1)?.at)
  const models = Object.entries(tabStats?.models ?? {})

  return (
    <div className="space-y-6">
      <PageHeader
        title="Status"
        description="Worker state, token spend for the current session, and agent usage limits."
        actions={
          <div className="flex rounded-md border p-0.5" role="tablist" aria-label="Agent">
            {AGENTS.map(({ id, label }) => {
              const isActive = activeTab === id
              return (
                <button
                  key={id}
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setPicked(id)}
                  className={cn(
                    "h-6 whitespace-nowrap rounded-[4px] px-2.5 text-xs transition-colors",
                    isActive
                      ? "bg-accent font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  title={inUse === id ? "The agent the worker starts" : undefined}
                >
                  {label}
                  {inUse === id && <span className="ml-1 font-normal text-muted-foreground">(in use)</span>}
                </button>
              )
            })}
          </div>
        }
      />

      <div className="@container">
        <div className="grid gap-4 @xl:grid-cols-2">
          <Panel title="Worker">
            <Row label="State">
              <span className="flex min-w-0 items-center gap-1.5 font-medium" title={view.hint}>
                <span className={cn("size-[7px] shrink-0 rounded-full", workerDotClass(view))} />
                {view.label}
              </span>
            </Row>
            <Row label="Current task">
              {task ? (
                <Link
                  to="/work"
                  title={`#${task.issueNumber} ${task.issueTitle}`}
                  className="line-clamp-2 min-w-0 break-words hover:text-brand"
                >
                  <span className="tnum font-mono text-xs text-muted-foreground">#{task.issueNumber}</span>{" "}
                  {task.issueTitle}
                </Link>
              ) : (
                <span className="text-muted-foreground">None</span>
              )}
            </Row>
            <Row label="Usage checked">
              <span className="tnum whitespace-nowrap" title={lastChecked ? `${clockTime(lastChecked, { seconds: true })} (${timeZoneName()})` : undefined}>
                {lastChecked ? clockTime(lastChecked) : "Never"}
                {lastChecked && <span className="ml-2 text-xs text-muted-foreground">{ago(lastChecked)}</span>}
              </span>
            </Row>
          </Panel>

          <Panel title="Current session">
            <Row label="Input tokens">
              <span className="tnum whitespace-nowrap font-mono">{formatNumber(sessionUsage?.inputTokens ?? 0)}</span>
            </Row>
            <Row label="Output tokens">
              <span className="tnum whitespace-nowrap font-mono">{formatNumber(sessionUsage?.outputTokens ?? 0)}</span>
            </Row>
            <Row label="Cost">
              <span className="tnum whitespace-nowrap font-mono font-medium">
                ${(sessionUsage?.cost ?? 0).toFixed(2)}
              </span>
            </Row>
          </Panel>
        </div>
      </div>

      <Panel title={<>Limits <span className="ml-1 font-normal text-muted-foreground">{AGENTS.find((a) => a.id === activeTab)?.label}</span></>}>
        <Row label="Session">
          <Meter percent={tabStats?.sessionUsedPercent} />
        </Row>
        <Row label="Weekly">
          <Meter percent={tabStats?.weeklyUsedPercent} />
        </Row>
        {models.map(([model, percent]) => (
          <Row key={model} label={<span title={`Weekly limit for the ${model} model`}>Weekly, {modelLabel(model)}</span>}>
            <Meter percent={percent} />
          </Row>
        ))}
        {tabStats?.weeklyResets && (
          <Row label="Weekly resets">
            <span className="text-muted-foreground">{formatReset(tabStats.weeklyResets)}</span>
          </Row>
        )}
        <Row label="Requests, 24h">
          <span className="tnum whitespace-nowrap font-mono">
            {formatNumber(tabStats?.last24hRequests ?? 0)}
            <span className="ml-2 font-sans text-muted-foreground">{tabStats?.last24hSessions ?? 0} sessions</span>
          </span>
        </Row>
        <Row label="Requests, 7d">
          <span className="tnum whitespace-nowrap font-mono">
            {formatNumber(tabStats?.last7dRequests ?? 0)}
            <span className="ml-2 font-sans text-muted-foreground">{tabStats?.last7dSessions ?? 0} sessions</span>
          </span>
        </Row>
      </Panel>

      <section className="space-y-2">
        <SectionHeading count={rows.length}>Usage history</SectionHeading>
        {rows.length === 0 ? (
          <EmptyNote>No usage snapshots yet.</EmptyNote>
        ) : (
          <div className="max-h-[240px] overflow-y-auto rounded-md border">
            <table className="tnum w-full text-xs">
              <thead className="sticky top-0 bg-sunken text-left text-muted-foreground">
                <tr className="border-b">
                  <th className="px-3 py-1.5 font-medium">Time</th>
                  <th className="px-3 py-1.5 text-right font-medium">Session</th>
                  <th className="px-3 py-1.5 text-right font-medium">Weekly</th>
                  <th className="px-3 py-1.5 text-right font-medium">Requests, 24h</th>
                </tr>
              </thead>
              <tbody className="divide-y font-mono">
                {rows.slice().reverse().map((row) => (
                  <tr key={row.at}>
                    <td className="whitespace-nowrap px-3 py-1.5 text-muted-foreground">{clockTime(row.at)}</td>
                    <td className="px-3 py-1.5 text-right">{row.stats.sessionUsedPercent}%</td>
                    <td className="px-3 py-1.5 text-right">{row.stats.weeklyUsedPercent}%</td>
                    <td className="px-3 py-1.5 text-right">{formatNumber(row.stats.last24hRequests)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

function latest(...values: (string | undefined)[]): string | null {
  let best: string | null = null
  let bestMs = -Infinity
  for (const v of values) {
    const t = v ? new Date(v).getTime() : NaN
    if (!Number.isNaN(t) && t > bestMs) {
      best = v as string
      bestMs = t
    }
  }
  return best
}

function formatNumber(num: number) {
  return new Intl.NumberFormat().format(num)
}

function modelLabel(model: string): string {
  return model.charAt(0).toUpperCase() + model.slice(1)
}

// "Dec 12, 11:30pm (Asia/Kolkata)" -> "Dec 12, 11:30 PM", keeping the zone
// only when it differs from the browser's.
function formatReset(text: string): string {
  const m = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(text)
  const body = (m ? m[1] : text).replace(
    /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/gi,
    (_all, h: string, mm: string | undefined, ap: string) => `${Number(h)}:${mm ?? "00"} ${ap.toUpperCase()}`,
  )
  const zone = m?.[2]
  return zone && zone !== timeZoneName() ? `${body} (${zone})` : body
}

function Panel({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-lg border bg-card">
      <h2 className="border-b px-4 py-2.5 text-sm font-semibold">{title}</h2>
      <dl className="divide-y">{children}</dl>
    </section>
  )
}

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-9 items-center gap-4 px-4 py-1.5 text-sm">
      <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 flex-1 items-center">{children}</dd>
    </div>
  )
}

function Meter({ percent }: { percent?: number }) {
  if (percent === undefined || percent === null) {
    return <span className="font-mono text-muted-foreground">--</span>
  }
  const value = Math.max(0, Math.min(percent, 100))
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <div className="h-1.5 max-w-[280px] flex-1 overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full",
            value >= 90 ? "bg-danger" : value >= 70 ? "bg-warning" : "bg-brand",
          )}
          style={{ width: `${value}%` }}
        />
      </div>
      <span className="tnum w-10 text-right font-mono text-xs">{percent}%</span>
    </div>
  )
}
