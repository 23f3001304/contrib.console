import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import {
  ArrowDown,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Columns2,
  Hand,
  LayoutGrid,
  LifeBuoy,
  Maximize2,
  Minus,
  Plus,
  RotateCw,
  Search,
  SquareTerminal,
  X,
} from "lucide-react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { TerminalView, type TerminalApi } from "@/components/terminal-view"
import { WorkerControls } from "@/components/worker-controls"
import { parseTaskId } from "@/components/scope"
import { useCreateTerminal, useSchedule, useTerminalAction, useTerminals } from "@/lib/bus/hooks"
import type { TerminalSession, WorkerStatus } from "@/lib/bus/client"
import { ago } from "@/lib/time"
import { cn } from "@/lib/utils"

type Layout = "tabs" | "grid"
const LAYOUT_KEY = "contrib-console-terminal-layout"
const FONT_KEY = "contrib-console-terminal-font"
const SEEN_KEY = "contrib-console-terminal-seen"
const QUIET_WARN_MIN = 15

const STATE: Record<TerminalSession["state"], { label: string; dot: string }> = {
  running: { label: "Working", dot: "bg-[#4cc26a] pulse-dot text-[#4cc26a]" },
  idle: { label: "Waiting", dot: "bg-[#e0a43c]" },
  "no agent": { label: "No agent", dot: "bg-[#6e6e70]" },
  off: { label: "Shell stopped", dot: "bg-[#6e6e70]" },
}

const MAIN: TerminalSession = {
  id: "main",
  label: "Main",
  taskId: null,
  state: "off",
  agent: null,
  error: null,
  lastOutputAt: "",
  createdAt: "",
}

function minutesSince(iso: string | null | undefined, now: number): number {
  return iso ? Math.max(0, (now - new Date(iso).getTime()) / 60000) : 0
}

function duration(min: number): string {
  if (min < 1) return "<1m"
  if (min < 60) return `${Math.floor(min)}m`
  return `${Math.floor(min / 60)}h ${Math.floor(min % 60)}m`
}

// When each terminal's output was last on screen: a tiny external store, so the
// unread dots survive reloads and update without effect-driven state.
const seenStore = (() => {
  let value: Record<string, string> = {}
  try {
    value = JSON.parse(localStorage.getItem(SEEN_KEY) || "{}")
  } catch {
    value = {}
  }
  const subs = new Set<() => void>()
  return {
    get: () => value,
    subscribe: (fn: () => void) => {
      subs.add(fn)
      return () => subs.delete(fn)
    },
    mark: (entries: [string, string][]) => {
      const fresh = entries.filter(([id, at]) => value[id] !== at)
      if (!fresh.length) return
      value = { ...value, ...Object.fromEntries(fresh) }
      localStorage.setItem(SEEN_KEY, JSON.stringify(value))
      subs.forEach((fn) => fn())
    },
  }
})()

// Re-render on a timer so run clocks and "quiet" warnings stay current.
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms)
    return () => window.clearInterval(id)
  }, [ms])
  return now
}

export function TerminalPanel() {
  const terminals = useTerminals()
  const schedule = useSchedule()
  const create = useCreateTerminal()
  const [params, setParams] = useSearchParams()
  const [layout, setLayout] = useState<Layout>(() => (localStorage.getItem(LAYOUT_KEY) === "grid" ? "grid" : "tabs"))
  const [fontSize, setFontSize] = useState(() => Number(localStorage.getItem(FONT_KEY)) || 12)
  const seen = useSyncExternalStore(seenStore.subscribe, seenStore.get)
  const now = useNow(15000)

  const sessions = useMemo(() => {
    const list = terminals.data?.sessions ?? []
    return list.length ? list : [MAIN]
  }, [terminals.data])
  const hostUp = terminals.data?.hostUp ?? true
  const selected = sessions.find((s) => s.id === params.get("t"))?.id ?? sessions[0].id
  const parallel = schedule.data?.parallelism === true
  const maxMinutes = schedule.data?.maxMinutes ?? 0
  const shown = layout === "grid" ? sessions : sessions.filter((s) => s.id === selected)
  const visible = useMemo(() => new Set(shown.map((s) => s.id)), [shown])

  // A tab is unread when its terminal printed something since you last had it on screen.
  useEffect(() => {
    seenStore.mark(sessions.filter((s) => visible.has(s.id) && s.lastOutputAt).map((s) => [s.id, s.lastOutputAt]))
  }, [sessions, visible])

  const select = (id: string) => {
    if (id === params.get("t")) return
    const p = new URLSearchParams(params)
    p.set("t", id)
    setParams(p, { replace: true })
  }
  const changeLayout = (next: Layout) => {
    setLayout(next)
    localStorage.setItem(LAYOUT_KEY, next)
  }
  const changeFont = (delta: number) => {
    const next = Math.max(10, Math.min(18, fontSize + delta))
    setFontSize(next)
    localStorage.setItem(FONT_KEY, String(next))
  }
  const newTerminal = () =>
    create.mutate(
      {},
      {
        onSuccess: (s) => {
          select(s.id)
          toast.success(`${s.label} opened`)
        },
        onError: (err) => toast.error((err as Error).message),
      },
    )

  const working = sessions.filter((s) => s.state === "running").length
  const asking = sessions.reduce((n, s) => n + (s.openQuestions ?? 0), 0)

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-4 border-b px-6 py-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-semibold">Terminals</h1>
          <p className="truncate text-xs text-muted-foreground">
            {!hostUp
              ? "The terminal host is not running."
              : sessions.length <= 1
                ? parallel
                  ? "Parallel runs are on: each queued issue gets its own terminal and agent when a run starts."
                  : "One agent works through the queue here. Turn on parallel runs in Settings to give each issue its own terminal."
                : `${sessions.length} terminals · ${working} working${asking ? ` · ${asking} waiting on you` : ""}`}
          </p>
        </div>
        <WorkerControls />
      </div>

      <div className="flex min-h-0 flex-1 flex-col bg-[#181818] text-[#d4d4d4]">
        <div className="flex h-9 shrink-0 items-stretch border-b border-white/[0.08] bg-[#141414]">
          <div role="tablist" aria-label="Terminals" className="thin-scroll flex min-w-0 flex-1 items-stretch overflow-x-auto">
            {sessions.map((s) => (
              <SessionTab
                key={s.id}
                session={s}
                active={visible.has(s.id) && (layout === "tabs" || s.id === selected)}
                unread={!visible.has(s.id) && Boolean(s.lastOutputAt) && seen[s.id] !== s.lastOutputAt && s.state !== "off"}
                onSelect={() => select(s.id)}
              />
            ))}
            <button
              type="button"
              onClick={newTerminal}
              disabled={create.isPending || !hostUp}
              className="flex shrink-0 items-center gap-1.5 px-3 text-xs text-[#a6a6a8] hover:bg-white/[0.06] hover:text-[#f0f0f0] disabled:opacity-50"
              title="Open another terminal"
            >
              <Plus className="size-3.5" /> New
            </button>
          </div>
          <div className="flex shrink-0 items-center gap-0.5 border-l border-white/[0.08] px-2">
            <IconButton label="Smaller text" onClick={() => changeFont(-1)} disabled={fontSize <= 10}>
              <Minus className="size-3.5" />
            </IconButton>
            <span className="w-6 text-center font-mono text-2xs tabular-nums text-[#8d8d90]" title="Text size">
              {fontSize}
            </span>
            <IconButton label="Larger text" onClick={() => changeFont(1)} disabled={fontSize >= 18}>
              <Plus className="size-3.5" />
            </IconButton>
            <span className="mx-1.5 h-4 w-px bg-white/[0.1]" />
            <IconButton label="One terminal at a time" active={layout === "tabs"} onClick={() => changeLayout("tabs")}>
              <Columns2 className="size-3.5" />
            </IconButton>
            <IconButton
              label="All terminals side by side"
              active={layout === "grid"}
              onClick={() => changeLayout("grid")}
              disabled={sessions.length < 2}
            >
              <LayoutGrid className="size-3.5" />
            </IconButton>
          </div>
        </div>

        {!hostUp ? (
          <HostDown supervisor={terminals.data?.supervisor ?? null} />
        ) : (
          <div
            className={cn(
              "grid min-h-0 flex-1 gap-px bg-white/[0.08]",
              shown.length <= 1
                ? "grid-cols-1"
                : shown.length === 2
                  ? "grid-cols-1 lg:grid-cols-2"
                  : shown.length <= 4
                    ? "grid-cols-1 lg:grid-cols-2 lg:grid-rows-2"
                    : "grid-cols-1 lg:grid-cols-3 lg:grid-rows-2",
            )}
          >
            {shown.map((s) => (
              <SessionPane
                key={s.id}
                session={s}
                compact={shown.length > 1}
                focused={layout === "tabs" || s.id === selected}
                fontSize={shown.length > 2 ? Math.max(10, fontSize - 1) : fontSize}
                maxMinutes={maxMinutes}
                now={now}
                onFocus={() => select(s.id)}
                onMaximize={() => {
                  select(s.id)
                  changeLayout("tabs")
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function HostDown({ supervisor }: { supervisor: WorkerStatus["supervisor"] }) {
  const now = useNow(1000)
  const restarting = supervisor?.status === "restarting"
  const lastCrash = supervisor?.crashes?.at(-1) ?? supervisor?.lastCrash ?? null
  const wait = supervisor?.nextStartAt ? Math.max(0, Math.ceil((new Date(supervisor.nextStartAt).getTime() - now) / 1000)) : 0
  return (
    <div className="grid flex-1 place-items-center p-6">
      <div className="w-full max-w-lg rounded-lg border border-white/[0.1] bg-[#1f1f1f] p-5 text-sm">
        <div className="flex items-center gap-2 font-medium text-[#f0f0f0]">
          <LifeBuoy className="size-4 text-[#e0a43c]" />
          {restarting ? "The terminal host crashed and is restarting" : "The terminal host is not running"}
        </div>
        <p className="mt-2 text-[#a6a6a8]">
          {restarting
            ? `The supervisor starts it again ${wait ? `in ${wait}s` : "now"} (restart ${supervisor?.restarts ?? 1}). Your terminals come back and each agent continues its own conversation.`
            : "Start it from the dashboard folder. This page reconnects by itself, and your terminals and agents come back as they were."}
        </p>
        {!restarting && (
          <code className="mt-3 block rounded bg-black/40 px-3 py-2 font-mono text-xs text-[#d4d4d4]">npm run worker</code>
        )}
        {lastCrash?.error && (
          <details className="mt-3 text-xs text-[#a6a6a8]">
            <summary className="cursor-pointer hover:text-[#d4d4d4]">Last crash {ago(lastCrash.at)}</summary>
            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-black/40 p-2 font-mono text-2xs leading-4">
              {lastCrash.error}
            </pre>
          </details>
        )}
      </div>
    </div>
  )
}

function IconButton({
  label,
  onClick,
  active,
  disabled,
  children,
}: {
  label: string
  onClick: () => void
  active?: boolean
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "grid size-6 place-items-center rounded text-[#a6a6a8] hover:bg-white/[0.08] hover:text-[#f0f0f0] disabled:pointer-events-none disabled:opacity-40",
        active && "bg-white/[0.1] text-[#f0f0f0]",
      )}
    >
      {children}
    </button>
  )
}

function SessionTab({
  session,
  active,
  unread,
  onSelect,
}: {
  session: TerminalSession
  active: boolean
  unread: boolean
  onSelect: () => void
}) {
  const st = STATE[session.state] ?? STATE.off
  const questions = session.openQuestions ?? 0
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onSelect}
      title={`${session.label}: ${st.label}${questions ? `, ${questions} waiting on you` : ""}${session.error ? `. ${session.error}` : ""}`}
      className={cn(
        "relative flex max-w-[240px] shrink-0 items-center gap-2 border-r border-white/[0.08] px-3 text-xs transition-colors",
        active ? "bg-[#181818] text-[#f0f0f0]" : "text-[#a6a6a8] hover:bg-white/[0.04] hover:text-[#d4d4d4]",
      )}
    >
      {active && <span className="absolute inset-x-0 top-0 h-[2px] bg-[#4da3f0]" />}
      <span className={cn("size-[7px] shrink-0 rounded-full", session.error ? "bg-[#f2645a]" : st.dot)} />
      <span className={cn("truncate", unread && "font-semibold text-[#f0f0f0]")}>{session.label}</span>
      {questions > 0 && (
        <span className="count-pop rounded-full bg-[#e0a43c] px-1.5 text-2xs font-semibold leading-4 text-black">
          {questions}
        </span>
      )}
      {unread && !questions && <span className="size-1.5 shrink-0 rounded-full bg-[#4da3f0]" aria-label="New output" />}
    </button>
  )
}

function SessionPane({
  session,
  compact,
  focused,
  fontSize,
  maxMinutes,
  now,
  onFocus,
  onMaximize,
}: {
  session: TerminalSession
  compact: boolean
  focused: boolean
  fontSize: number
  maxMinutes: number
  now: number
  onFocus: () => void
  onMaximize: () => void
}) {
  const action = useTerminalAction()
  const apiRef = useRef<TerminalApi | null>(null)
  const [connected, setConnected] = useState(false)
  const [atBottom, setAtBottom] = useState(true)
  const [finding, setFinding] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [confirmRestart, setConfirmRestart] = useState(false)
  const st = STATE[session.state] ?? STATE.off
  const task = parseTaskId(session.taskId)
  const scope = task ? `?repo=${task.owner}/${task.repo}&issue=${task.issue}` : ""
  const agentBusy = session.state === "running" || session.state === "idle"
  const runMin = session.runStartedAt ? minutesSince(session.runStartedAt, now) : 0
  const limitHit = session.runLimitHitAt ?? null
  const runActive = Boolean(session.runStartedAt) && !limitHit && agentBusy && runMin < 180
  const quietMin = minutesSince(session.lastOutputAt, now)
  const quiet = runActive && session.state === "idle" && !(session.openQuestions ?? 0) && quietMin >= QUIET_WARN_MIN
  const recentRecovery = session.lastRecoveryAt && minutesSince(session.lastRecoveryAt, now) < 30
  const questions = session.openQuestions ?? 0

  const act = (a: "interrupt" | "close") =>
    action.mutate(
      { id: session.id, action: a },
      {
        onSuccess: () => toast.success(a === "interrupt" ? `Interrupt sent to ${session.label}` : `${session.label} closed`),
        onError: (err) => toast.error((err as Error).message),
      },
    )

  return (
    <section
      className={cn(
        "relative flex min-h-0 min-w-0 flex-col bg-[#181818]",
        compact && focused && "ring-1 ring-inset ring-[#4da3f0]/50",
      )}
      onMouseDown={onFocus}
      aria-label={`Terminal ${session.label}`}
    >
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-white/[0.08] px-3 text-2xs text-[#a6a6a8]">
        <span className="flex max-w-[45%] shrink-0 items-center gap-1.5 font-medium text-[#d4d4d4]">
          <SquareTerminal className="size-3.5 shrink-0" />
          <span className="truncate text-xs">{session.label}</span>
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden">
        <Chip title={session.lastOutputAt ? `Last output ${ago(session.lastOutputAt)}` : undefined}>
          <span className={cn("size-[7px] rounded-full", st.dot)} />
          {st.label}
          {session.agent && !compact && (
            <span className="font-mono text-[#8d8d90]">{session.agent.name.replace(/\.exe$/i, "")}</span>
          )}
        </Chip>
        {runActive && (
          <Chip title={`Run started ${ago(session.runStartedAt)}`}>
            Run {duration(runMin)}
            {maxMinutes > 0 && (
              <span className="h-1 w-10 overflow-hidden rounded-full bg-white/[0.1]">
                <span
                  className={cn("block h-full rounded-full", runMin / maxMinutes > 0.85 ? "bg-[#e0a43c]" : "bg-[#4da3f0]")}
                  style={{ width: `${Math.min(100, (runMin / maxMinutes) * 100)}%` }}
                />
              </span>
            )}
          </Chip>
        )}
        {limitHit && agentBusy && (
          <Chip tone="warn" title={`The run reached the ${maxMinutes} minute limit ${ago(limitHit)} and the agent was asked to record its progress. Run now or a review answer starts it again.`}>
            Stopped at the time limit
          </Chip>
        )}
        {questions > 0 && (
          <Link
            to={`/questions${scope}`}
            className="flex shrink-0 items-center gap-1 rounded-full bg-[#e0a43c]/15 px-2 py-0.5 font-medium text-[#f2c46b] hover:bg-[#e0a43c]/25"
          >
            {questions} waiting on you
          </Link>
        )}
        {quiet && (
          <Chip tone="warn" title="The agent has been quiet during a run with no open question. It may be stuck; Interrupt asks it to stop what it is doing.">
            Quiet {duration(quietMin)}
          </Chip>
        )}
        {(session.recovering || recentRecovery) && (
          <Chip
            tone="info"
            title={(session.events ?? []).map((e) => `${new Date(e.at).toLocaleTimeString()}  ${e.text}`).join("\n")}
          >
            <LifeBuoy className="size-3" />
            {session.recovering ? "Recovering…" : `Recovered ${ago(session.lastRecoveryAt)}`}
          </Chip>
        )}
        {task && !compact && (
          <Link className="shrink-0 hover:text-[#f0f0f0] hover:underline" to={`/runs${scope}`}>
            Runs
          </Link>
        )}
        </span>
        <span className="flex shrink-0 items-center gap-0.5">
          {!connected && (
            <span className="mr-2 flex items-center gap-1.5 text-[#e0a43c]" title="The page reconnects by itself. If the terminal host stays down, run: npm run worker">
              <span className="size-1.5 animate-pulse rounded-full bg-[#e0a43c]" />
              Reconnecting…
            </span>
          )}
          <PaneButton label="Find (Ctrl+Shift+F)" onClick={() => setFinding((v) => !v)}>
            <Search className="size-3.5" />
          </PaneButton>
          <PaneButton label="Interrupt the agent" disabled={!agentBusy || action.isPending} onClick={() => act("interrupt")}>
            <Hand className="size-3.5" />
            {!compact && "Interrupt"}
          </PaneButton>
          <PaneButton
            label="Restart this terminal"
            onClick={() => (agentBusy ? setConfirmRestart(true) : apiRef.current?.restart())}
          >
            <RotateCw className="size-3.5" />
            {!compact && "Restart"}
          </PaneButton>
          {compact && (
            <PaneButton label="Show only this terminal" onClick={onMaximize}>
              <Maximize2 className="size-3.5" />
            </PaneButton>
          )}
          {session.id !== "main" && (
            <PaneButton label="Close this terminal" onClick={() => setConfirmClose(true)}>
              <X className="size-3.5" />
            </PaneButton>
          )}
        </span>
      </div>
      {session.error && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[#f2645a]/25 bg-[#f2645a]/[0.08] px-4 py-1.5 text-xs text-[#f0f0f0]">
          <CircleAlert className="size-3.5 shrink-0 text-[#f2645a]" />
          <span className="min-w-0 truncate" title={session.error}>
            {session.error}
          </span>
        </div>
      )}
      <div className="relative min-h-0 flex-1 py-2 pl-3 pr-1">
        {finding && (
          <FindBar
            api={apiRef}
            onClose={() => {
              setFinding(false)
              apiRef.current?.clearFind()
              apiRef.current?.focus()
            }}
          />
        )}
        <TerminalView
          sessionId={session.id}
          focused={focused && !finding}
          fontSize={fontSize}
          onReady={(api) => {
            apiRef.current = api
          }}
          onStatus={setConnected}
          onScrollState={setAtBottom}
          onFindRequest={() => setFinding(true)}
        />
        {!atBottom && (
          <button
            type="button"
            onClick={() => apiRef.current?.scrollToBottom()}
            className="fade-in absolute bottom-3 right-5 flex items-center gap-1 rounded-full border border-white/[0.12] bg-[#252526] px-2.5 py-1 text-2xs text-[#d4d4d4] shadow-lg hover:bg-[#2d2d2f]"
          >
            <ArrowDown className="size-3" /> Latest
          </button>
        )}
      </div>
      <ConfirmDialog
        open={confirmRestart}
        onOpenChange={setConfirmRestart}
        title={`Restart ${session.label}?`}
        confirmLabel="Restart terminal"
        destructive
        onConfirm={() => apiRef.current?.restart()}
      >
        The agent in this terminal stops and starts again, continuing the same conversation. Whatever it was in the middle
        of is interrupted.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirmClose}
        onOpenChange={setConfirmClose}
        title={`Close ${session.label}?`}
        confirmLabel="Close terminal"
        destructive
        onConfirm={() => act("close")}
      >
        The agent in this terminal stops. Its commits and reviews stay, and a later run opens a new terminal for this
        issue.
      </ConfirmDialog>
    </section>
  )
}

function FindBar({ api, onClose }: { api: React.RefObject<TerminalApi | null>; onClose: () => void }) {
  const [query, setQuery] = useState("")
  const [missing, setMissing] = useState(false)
  const run = (backwards = false) => {
    if (!query) return
    setMissing(!api.current?.find(query, backwards))
  }
  return (
    <div
      className="fade-in absolute right-4 top-2 z-10 flex items-center gap-1 rounded-md border border-white/[0.12] bg-[#252526] p-1 shadow-xl"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <input
        autoFocus
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setMissing(false)
          if (e.target.value) setMissing(!api.current?.find(e.target.value))
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") run(e.shiftKey)
          if (e.key === "Escape") onClose()
        }}
        placeholder="Find"
        aria-label="Find in terminal"
        className={cn(
          "h-6 w-48 rounded bg-black/40 px-2 font-mono text-xs text-[#f0f0f0] outline-none placeholder:text-[#7d7d80] focus:ring-1 focus:ring-[#4da3f0]",
          missing && query && "ring-1 ring-[#f2645a]",
        )}
      />
      <span className="w-14 text-center text-2xs text-[#8d8d90]">{query ? (missing ? "No match" : "") : ""}</span>
      <PaneButton label="Previous match (Shift+Enter)" onClick={() => run(true)}>
        <ChevronUp className="size-3.5" />
      </PaneButton>
      <PaneButton label="Next match (Enter)" onClick={() => run(false)}>
        <ChevronDown className="size-3.5" />
      </PaneButton>
      <PaneButton label="Close (Esc)" onClick={onClose}>
        <X className="size-3.5" />
      </PaneButton>
    </div>
  )
}

function Chip({
  children,
  title,
  tone,
}: {
  children: ReactNode
  title?: string
  tone?: "warn" | "info"
}) {
  return (
    <span
      title={title}
      className={cn(
        "flex shrink-0 items-center gap-1.5 whitespace-nowrap",
        tone === "warn" && "rounded-full bg-[#e0a43c]/15 px-2 py-0.5 font-medium text-[#f2c46b]",
        tone === "info" && "rounded-full bg-[#4da3f0]/15 px-2 py-0.5 font-medium text-[#7bbcf5]",
      )}
    >
      {children}
    </span>
  )
}

function PaneButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-6 items-center gap-1 rounded px-1.5 text-[#a6a6a8] hover:bg-white/[0.08] hover:text-[#f0f0f0] disabled:pointer-events-none disabled:opacity-40"
    >
      {children}
    </button>
  )
}
