import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { Link, NavLink, useLocation } from "react-router-dom"
import {
  Activity,
  Bell,
  BookMarked,
  BrainCircuit,
  ChevronRight,
  History,
  Compass,
  GitCommitHorizontal,
  GitPullRequestArrow,
  ListChecks,
  ListTodo,
  MessageCircleQuestion,
  Plus,
  Settings as SettingsIcon,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { BrandMark } from "@/components/brand-mark"
import { NotificationBell, useUnreadNotificationCount } from "@/components/notifications"
import {
  useQueue,
  useRepos,
  useOpenQuestionCount,
  useReviews,
  useSetup,
  useLiveRun,
} from "@/lib/bus/hooks"
import { homePath } from "@/lib/paths"

const STORAGE_KEY = "contrib.sidebar.sections"

type SectionId = "inbox" | "contribute" | "repositories" | "worker" | "ship"

function readOpen(): Record<SectionId, boolean> {
  const fallback = { inbox: true, contribute: true, repositories: true, worker: true, ship: true }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback
  } catch {
    return fallback
  }
}

export function AppSidebar() {
  const setup = useSetup()
  const repos = useRepos()
  const queue = useQueue()
  const reviews = useReviews()
  const openQuestions = useOpenQuestionCount()
  const liveRun = useLiveRun()
  const runLive = Boolean(liveRun.data && liveRun.data.state !== "idle")
  const unreadNotifications = useUnreadNotificationCount()
  const [open, setOpen] = useState(readOpen)
  const navRef = useRef<HTMLElement>(null)
  const location = useLocation()
  const [marker, setMarker] = useState<{ top: number; height: number } | null>(null)

  useLayoutEffect(() => {
    const measure = () => {
      const nav = navRef.current
      const link = nav?.querySelector<HTMLElement>('a[aria-current="page"]')
      if (!nav || !link || link.getClientRects().length === 0) {
        setMarker(null)
        return
      }
      // A link inside a collapsed section is clipped, not removed: point the
      // bar at that section's header instead of at the hidden link.
      const collapsed = link.closest<HTMLElement>('.reveal[data-open="false"]')
      const header = collapsed?.previousElementSibling as HTMLElement | null | undefined
      if (collapsed && !header) {
        setMarker(null)
        return
      }
      const a = (header ?? link).getBoundingClientRect()
      const b = nav.getBoundingClientRect()
      if (a.height < 4) {
        setMarker(null)
        return
      }
      setMarker({ top: a.top - b.top + nav.scrollTop + 6, height: a.height - 12 })
    }
    measure()
    const t = window.setTimeout(measure, 220)
    return () => window.clearTimeout(t)
  }, [location.pathname, open])

  const toggle = (id: SectionId) =>
    setOpen((prev) => {
      const next = { ...prev, [id]: !prev[id] }
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      } catch {
        // storage unavailable; keep the in-memory state
      }
      return next
    })

  const queued = (queue.data ?? []).filter(
    (t) => t.status === "selected" || t.status === "cloning" || t.status === "in-progress",
  ).length
  const pendingReviews = (reviews.data ?? []).filter((r) => r.status === "pending").length
  const repoList = repos.data ?? []
  const folder = setup.data?.root?.split(/[\\/]/).filter(Boolean).pop()

  return (
    <aside className="flex w-[232px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-sidebar-border px-3">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-sidebar-border bg-background">
          <BrandMark className="size-[18px] text-brand" />
        </span>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-[13px] font-semibold text-sidebar-accent-foreground">
            contrib.console
          </p>
          <p className="truncate font-mono text-2xs text-muted-foreground" title={homePath(setup.data?.root)}>
            {folder ?? "workspace"}
          </p>
        </div>
        <NotificationBell className="-mr-1 shrink-0" />
      </div>

      <nav ref={navRef} className="relative min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <span
          aria-hidden
          className="pointer-events-none absolute left-0 z-10 w-0.5 rounded-r bg-brand transition-[transform,height,opacity] duration-[var(--dur-3)] ease-[var(--ease-out)]"
          style={{
            transform: `translateY(${marker?.top ?? 0}px)`,
            height: marker?.height ?? 0,
            opacity: marker ? 1 : 0,
            top: 0,
          }}
        />
        <Section id="inbox" label="Inbox" open={open.inbox} onToggle={toggle}>
          <Item to="/questions" icon={MessageCircleQuestion} count={openQuestions} primary>
            Questions
          </Item>
          <Item to="/reviews" icon={GitCommitHorizontal} count={pendingReviews} primary>
            Reviews
          </Item>
          <Item to="/notifications" icon={Bell} count={unreadNotifications} primary>
            Notifications
          </Item>
        </Section>

        <Section id="contribute" label="Contribute" open={open.contribute} onToggle={toggle}>
          <Item to="/discover" icon={Compass}>Discover</Item>
          <Item to="/issues" icon={ListChecks}>Pick issue</Item>
          <Item to="/work" icon={ListTodo} count={queued}>Work queue</Item>
        </Section>

        <Section
          id="repositories"
          label="Repositories"
          to="/repos"
          count={repoList.length}
          open={open.repositories}
          onToggle={toggle}
          action={
            <Link
              to="/discover"
              title="Find more repos"
              className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
            >
              <Plus className="size-3.5" />
            </Link>
          }
        >
          {repoList.length === 0 ? (
            <p className="ml-[15px] border-l border-sidebar-border py-1 pl-3 text-xs text-muted-foreground">
              None approved yet
            </p>
          ) : (
            <div className="ml-[15px] space-y-px border-l border-sidebar-border pl-1.5">
              {repoList.map((repo) => (
                <RepoItem key={`${repo.owner}/${repo.name}`} owner={repo.owner} name={repo.name} />
              ))}
            </div>
          )}
        </Section>

        <Section id="worker" label="Worker" open={open.worker} onToggle={toggle}>
          <Item to="/terminal" icon={SquareTerminal}>Terminal</Item>
          <Item to="/runs" icon={History} live={runLive}>Runs</Item>
          <Item to="/memory" icon={BrainCircuit}>Memory</Item>
          <Item to="/status" icon={Activity}>Status</Item>
        </Section>

        <Section id="ship" label="Ship" open={open.ship} onToggle={toggle}>
          <Item to="/pulls" icon={GitPullRequestArrow}>Pull requests</Item>
        </Section>
      </nav>

      <div className="shrink-0 border-t border-sidebar-border px-2 py-1.5">
        <Item to="/settings" icon={SettingsIcon}>Settings</Item>
      </div>
    </aside>
  )
}

function Section({
  id,
  label,
  to,
  count,
  action,
  open,
  onToggle,
  children,
}: {
  id: SectionId
  label: string
  to?: string
  count?: number
  action?: ReactNode
  open: boolean
  onToggle: (id: SectionId) => void
  children: ReactNode
}) {
  const location = useLocation()
  const headerActive = to !== undefined && location.pathname === to
  return (
    <div className="mt-3">
      <div
        className={cn(
          "group/section relative flex h-7 items-center rounded-[5px] pr-2 text-xs font-medium text-muted-foreground",
          headerActive ? "bg-sidebar-accent text-sidebar-accent-foreground" : "hover:bg-sidebar-accent/50",
        )}
      >
        {headerActive && <ActiveBar />}
        <button
          type="button"
          onClick={() => onToggle(id)}
          aria-expanded={open}
          aria-label={`${open ? "Collapse" : "Expand"} ${label}`}
          className="flex h-7 w-6 shrink-0 items-center justify-center rounded-[5px] hover:text-sidebar-accent-foreground"
        >
          <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} />
        </button>
        {to ? (
          <Link to={to} className="min-w-0 flex-1 truncate hover:text-sidebar-accent-foreground">
            {label}
          </Link>
        ) : (
          <button
            type="button"
            onClick={() => onToggle(id)}
            className="min-w-0 flex-1 truncate text-left hover:text-sidebar-accent-foreground"
          >
            {label}
          </button>
        )}
        {(action || (count !== undefined && count > 0)) && (
          <span className="flex min-w-[18px] items-center justify-center">
            {count !== undefined && count > 0 && (
              <span
                className={cn(
                  "tnum min-w-[18px] text-center font-mono text-2xs leading-[18px]",
                  action && "group-hover/section:hidden group-focus-within/section:hidden",
                )}
              >
                {count}
              </span>
            )}
            {action && <span className="hidden group-hover/section:flex group-focus-within/section:flex">{action}</span>}
          </span>
        )}
      </div>
      <div className="reveal" data-open={open} inert={!open}>
        <div>
          <div className="mt-0.5 space-y-px">{children}</div>
        </div>
      </div>
    </div>
  )
}

function ActiveBar() {
  return <span className="absolute inset-y-1.5 -left-2 w-0.5 rounded-r bg-brand" />
}

function Item({
  to,
  icon: Icon,
  count,
  primary,
  live,
  children,
}: {
  to: string
  icon: LucideIcon
  count?: number
  primary?: boolean
  live?: boolean
  children: ReactNode
}) {
  const showCount = count !== undefined && count > 0
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        cn(
          "group relative flex h-7 items-center gap-2 rounded-[5px] px-2 text-[13px] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-sidebar-ring",
          isActive
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "hover:bg-sidebar-accent/50 hover:text-sidebar-accent-foreground",
          isActive && "font-medium",
        )
      }
    >
      {({ isActive }) => (
        <>
          <Icon
            className={cn(
              "size-4 shrink-0",
              isActive
                ? "text-sidebar-accent-foreground"
                : "text-muted-foreground group-hover:text-sidebar-accent-foreground",
            )}
            strokeWidth={1.75}
          />
          <span className="min-w-0 flex-1 truncate">{children}</span>
          {live && (
            <span className="pulse-dot size-[7px] shrink-0 rounded-full bg-success text-success" title="A run is in progress" aria-label="live" />
          )}
          {showCount && (
            <span
              key={count}
              className={cn(
                "count-pop tnum min-w-[18px] rounded-full px-1.5 text-center font-mono text-2xs font-medium leading-[18px]",
                primary
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground",
              )}
            >
              {count}
            </span>
          )}
        </>
      )}
    </NavLink>
  )
}

function RepoItem({ owner, name }: { owner: string; name: string }) {
  return (
    <NavLink
      to={`/repo/${owner}/${name}`}
      title={`${owner}/${name}`}
      className={({ isActive }) =>
        cn(
          "relative flex h-7 items-center gap-2 rounded-[5px] px-2 text-[13px] transition-colors",
          isActive
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "text-muted-foreground hover:bg-sidebar-accent/50 hover:text-sidebar-accent-foreground",
        )
      }
    >
      <BookMarked className="size-3.5 shrink-0" strokeWidth={1.75} />
      <span className="min-w-0 truncate">
        <span className="text-muted-foreground">{owner}/</span>
        {name}
      </span>
    </NavLink>
  )
}
