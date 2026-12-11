import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { Link, useLocation, useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { AlertTriangle, Bell, ChevronRight, GitCommitHorizontal, Maximize2, MessageCircleQuestion, MessageSquare, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { ago, clampToNow, dateTime } from "@/lib/time"
import { useMessages, useQuestions, useReviews, useWorkerStatus } from "@/lib/bus/hooks"
import { OpenQuestion } from "@/components/questions-panel"
import { parseTaskId } from "@/components/scope"
import { Switch } from "@/components/ui/switch"

export type Kind = "question" | "review" | "message" | "error"

export interface Activity {
  id: string
  kind: Kind
  title: string
  detail: string
  at: string
  href: string
  read: boolean
  taskId?: string | null
}

interface State {
  open: boolean
  desktop: boolean
  sections: Record<string, boolean>
  items: Activity[]
  seen: string[]
}

const KEY = "contrib-console-notifications"
const MAX_ITEMS = 60

function load(): State {
  const base: State = { open: false, desktop: false, sections: { questions: true, activity: true }, items: [], seen: [] }
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? { ...base, ...(JSON.parse(raw) as Partial<State>) } : base
  } catch {
    return base
  }
}

let state: State = load()
const listeners = new Set<() => void>()

function set(next: Partial<State>) {
  state = { ...state, ...next }
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    // storage full or blocked; keep the in-memory state
  }
  listeners.forEach((l) => l())
}

// eslint-disable-next-line react-refresh/only-export-components
export function markAllRead() {
  set({ items: state.items.map((i) => ({ ...i, read: true })) })
}

// eslint-disable-next-line react-refresh/only-export-components
export function clearActivity(kind?: Kind) {
  set({ items: state.items.filter((i) => (kind ? i.kind !== kind : i.kind === "question")) })
}

// eslint-disable-next-line react-refresh/only-export-components
export function useActivity(): Activity[] {
  return useStore().items
}

// eslint-disable-next-line react-refresh/only-export-components
export function useUnreadNotificationCount(): number {
  return useStore().items.filter((i) => !i.read && i.kind !== "question").length
}

function useStore(): State {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function toggleNotifications(open?: boolean) {
  set({ open: open ?? !state.open })
}

function push(items: Activity[], notify: boolean, go: (href: string) => void) {
  if (!items.length) return
  const seen = new Set(state.seen)
  const fresh = items.filter((i) => !seen.has(i.id))
  if (!fresh.length) return
  fresh.forEach((i) => seen.add(i.id))
  set({
    seen: [...seen].slice(-400),
    items: [...fresh, ...state.items].slice(0, MAX_ITEMS),
  })
  if (!notify) return
  for (const i of fresh.slice(0, 3)) {
    const show = i.kind === "error" ? toast.error : i.kind === "question" ? toast.warning : toast
    show(i.title, {
      description: i.detail.slice(0, 140),
      action: { label: i.kind === "question" ? "Answer" : "Open", onClick: () => (i.kind === "question" ? toggleNotifications(true) : go(i.href)) },
    })
    if (state.desktop && document.hidden && "Notification" in window && Notification.permission === "granted") {
      new Notification(i.title, { body: i.detail.slice(0, 200), tag: i.id })
    }
  }
}

function useFeed() {
  const questions = useQuestions()
  const reviews = useReviews()
  const messages = useMessages()
  const worker = useWorkerStatus()
  const navigate = useNavigate()
  const primed = useRef<Record<string, boolean>>({})

  useEffect(() => {
    if (!questions.data) return
    const items = questions.data
      .filter((q) => q.status === "open")
      .map<Activity>((q) => ({
        id: `q:${q.id}`,
        kind: "question",
        title: "The worker has a question",
        detail: q.question,
        at: q.askedAt,
        href: "/questions",
        read: false,
        taskId: q.taskId,
      }))
    push(items, Boolean(primed.current.q), navigate)
    primed.current.q = true
  }, [questions.data, navigate])

  useEffect(() => {
    if (!reviews.data) return
    const items = reviews.data
      .filter((r) => r.status === "pending")
      .map<Activity>((r) => ({
        id: `r:${r.taskId}:${r.index}`,
        kind: "review",
        title: `Commit ${r.index} ready for review`,
        detail: `${taskLabel(r.taskId)}: ${r.explanation ?? ""}`,
        at: r.createdAt,
        href: "/reviews",
        read: false,
        taskId: r.taskId,
      }))
    push(items, Boolean(primed.current.r), navigate)
    primed.current.r = true
  }, [reviews.data, navigate])

  useEffect(() => {
    if (!messages.data) return
    const items = messages.data.map<Activity>((m) => ({
      id: `m:${m.taskId}:${m.at}`,
      kind: "message",
      title: "Message from the worker",
      detail: m.text,
      at: m.at,
      href: "/reviews",
      read: false,
      taskId: m.taskId,
    }))
    push(items, Boolean(primed.current.m), navigate)
    primed.current.m = true
  }, [messages.data, navigate])

  const error = worker.data?.error
  useEffect(() => {
    if (!error) return
    push(
      [{ id: `e:${error}:${new Date().toISOString().slice(0, 13)}`, kind: "error", title: "Worker problem", detail: error, at: new Date().toISOString(), href: "/terminal", read: false }],
      true,
      navigate,
    )
  }, [error, navigate])

  return questions.data?.filter((q) => q.status === "open") ?? []
}

function taskLabel(taskId: string): string {
  const t = parseTaskId(taskId)
  return t ? `${t.owner}/${t.repo} #${t.issue}` : taskId
}

// eslint-disable-next-line react-refresh/only-export-components
export const ICON: Record<Kind, typeof Bell> = {
  question: MessageCircleQuestion,
  review: GitCommitHorizontal,
  message: MessageSquare,
  error: AlertTriangle,
}

export function NotificationBell({ className }: { className?: string }) {
  const s = useStore()
  const questions = useQuestions()
  const open = (questions.data ?? []).filter((q) => q.status === "open").length
  const unread = s.items.filter((i) => !i.read && i.kind !== "question").length
  const count = open + unread
  return (
    <button
      onClick={() => toggleNotifications()}
      aria-label={`Notifications${count ? `, ${count} new` : ""}`}
      aria-expanded={s.open}
      className={cn(
        "relative inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground",
        s.open && "bg-muted text-foreground",
        className,
      )}
    >
      <Bell className="size-4" />
      {count > 0 && (
        <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-primary px-1 text-center text-[10px] font-medium leading-4 text-primary-foreground">
          {count > 9 ? "9+" : count}
        </span>
      )}
    </button>
  )
}

function Section({
  id,
  title,
  count,
  action,
  children,
}: {
  id: string
  title: string
  count: number
  action?: React.ReactNode
  children: React.ReactNode
}) {
  const s = useStore()
  const expanded = s.sections[id] !== false
  return (
    <section className="border-b">
      <div className="flex items-center gap-1 px-3 py-2">
        <button
          onClick={() => set({ sections: { ...s.sections, [id]: !expanded } })}
          className="flex flex-1 items-center gap-1 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
          aria-expanded={expanded}
        >
          <ChevronRight className={cn("size-3.5 transition-transform", expanded && "rotate-90")} />
          {title}
          <span className="ml-1 tabular-nums">{count}</span>
        </button>
        {action}
      </div>
      {expanded && <div className="px-3 pb-3">{children}</div>}
    </section>
  )
}

export function NotificationCenter() {
  const store = useStore()
  const onPage = useLocation().pathname === "/notifications"
  const s = onPage ? { ...store, open: false } : store
  const openQuestions = useFeed()
  const navigate = useNavigate()
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(() =>
    "Notification" in window ? Notification.permission : "unsupported",
  )
  const activity = s.items.filter((i) => i.kind !== "question")

  useEffect(() => {
    if (!s.open || !activity.some((i) => !i.read)) return
    const t = setTimeout(() => set({ items: state.items.map((i) => ({ ...i, read: true })) }), 1500)
    return () => clearTimeout(t)
  }, [s.open, activity])

  const enableDesktop = async () => {
    if (!("Notification" in window)) return
    const p = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission
    setPermission(p)
    set({ desktop: p === "granted" ? !state.desktop : false })
  }

  return (
    <aside
      aria-label="Notifications"
      aria-hidden={!s.open}
      className={cn(
        "sticky top-0 flex h-[calc(100svh-var(--statusbar-h,24px))] shrink-0 flex-col overflow-hidden bg-muted/20 transition-[width] duration-150",
        s.open ? "w-[360px] border-l" : "w-0",
      )}
    >
      {s.open && (
        <div className="fade-in flex min-h-0 flex-1 flex-col">
          <header className="flex items-center gap-2 border-b px-3 py-2">
            <h2 className="text-sm font-medium">Notifications</h2>
            <Link
              to="/notifications"
              onClick={() => toggleNotifications(false)}
              className="ml-auto inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="Open the full notifications page"
              title="Open full page"
            >
              <Maximize2 className="size-3.5" />
            </Link>
            <button
              onClick={() => toggleNotifications(false)}
              className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="Collapse notifications"
            >
              <X className="size-3.5" />
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-auto">
            <Section
              id="questions"
              title="Questions"
              count={openQuestions.length}
              action={
                <Link to="/questions" className="text-xs text-muted-foreground hover:text-foreground">
                  All
                </Link>
              }
            >
              {openQuestions.length === 0 ? (
                <p className="text-xs text-muted-foreground">The worker is not waiting on you.</p>
              ) : (
                <div className="space-y-2">
                  {openQuestions.map((q) => (
                    <OpenQuestion key={q.id} question={q} compact />
                  ))}
                </div>
              )}
            </Section>
            <Section
              id="activity"
              title="Activity"
              count={activity.length}
              action={
                activity.length > 0 && (
                  <button
                    onClick={() => set({ items: state.items.filter((i) => i.kind === "question") })}
                    className="text-xs text-muted-foreground hover:text-foreground"
                  >
                    Clear
                  </button>
                )
              }
            >
              {activity.length === 0 ? (
                <p className="text-xs text-muted-foreground">Nothing new.</p>
              ) : (
                <ul className="stagger -mx-1">
                  {activity
                    .slice()
                    .sort((a, b) => clampToNow(b.at) - clampToNow(a.at))
                    .map((i) => {
                    const Icon = ICON[i.kind]
                    return (
                      <li key={i.id}>
                        <button
                          onClick={() => navigate(i.href)}
                          className="flex w-full gap-2 rounded px-1 py-1.5 text-left hover:bg-muted"
                        >
                          <Icon
                            className={cn(
                              "mt-0.5 size-3.5 shrink-0",
                              i.kind === "error" ? "text-destructive" : "text-muted-foreground",
                            )}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-baseline gap-2">
                              <span className={cn("truncate text-[13px]", !i.read && "font-medium")}>{i.title}</span>
                              <span className="ml-auto shrink-0 text-[11px] text-muted-foreground" title={dateTime(i.at)}>{ago(i.at)}</span>
                            </span>
                            <span className="line-clamp-2 text-xs text-muted-foreground">{i.detail}</span>
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </Section>
          </div>
          <footer className="flex items-center gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
            {permission === "unsupported" ? (
              <span>Desktop alerts are not supported in this browser.</span>
            ) : permission === "denied" ? (
              <span>Desktop alerts are blocked in the browser settings.</span>
            ) : (
              <label className="flex cursor-pointer items-center gap-2">
                <Switch checked={s.desktop && permission === "granted"} onCheckedChange={enableDesktop} />
                Desktop alerts when this tab is in the background
              </label>
            )}
          </footer>
        </div>
      )}
    </aside>
  )
}
