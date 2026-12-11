import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Link, useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { ExternalLink, FileText, Pencil, Play, Plus, RefreshCw, Search, Trash2, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { fit, useWidth } from "@/lib/text-fit"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { EmptyNote } from "@/components/empty-note"
import { PageHeader } from "@/components/page-header"
import { ArchitectureMap, IssueFileMap } from "@/components/repo-map-view"
import {
  useAddMemoryNote,
  useDeleteMemoryNote,
  useMemory,
  useMemoryGraph,
  useMemoryIssue,
  useMemoryIssues,
  useMemoryNeighbors,
  useMemoryNotes,
  useMemorySearch,
  useRepoMap,
  useRepos,
  useSyncMemory,
  useTrackMemoryIssue,
  useUpdateMemoryNote,
  useWorkOnIssue,
} from "@/lib/bus/hooks"
import type {
  MemoryEntry,
  MemoryIssueState,
  MemoryNote,
  MemoryNoteKind,
  MemorySearch,
  MemorySemantic,
  MemorySnapshot,
} from "@/lib/bus/types"

type Scope = "repo" | number
type SelectFile = (path: string) => void

const ENTER = "animate-in fade-in slide-in-from-bottom-1 fill-mode-backwards duration-200 ease-out motion-reduce:animate-none"
const stagger = (i: number) => ({ animationDelay: `${Math.min(i, 8) * 20}ms` })

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return ""
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
  return d.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" })
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

function Section({
  title,
  subtitle,
  actions,
  children,
  className,
}: {
  title: ReactNode
  subtitle?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn("space-y-2.5", className)}>
      <div className="flex items-end gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-foreground">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>}
        </div>
        {actions && <div className="ml-auto flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  )
}

// ---------- page ----------

export function MemoryPanel() {
  const repos = useRepos()
  const list = useMemo(() => repos.data ?? [], [repos.data])
  const [selected, setSelected] = useState("")
  const repo = list.find((r) => `${r.owner}/${r.name}` === selected) ?? list[0]
  const sync = useSyncMemory()

  function runSync() {
    if (!repo) return
    sync.mutate(
      { owner: repo.owner, repo: repo.name },
      {
        onSuccess: (res) => {
          const r = res.repos[0]
          toast.success(r ? `Memory refreshed: ${plural(r.entries, "change")} remembered` : "Memory refreshed")
        },
        onError: (err) => toast.error(err.message),
      },
    )
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Memory"
        description="What the agent knows about a repo: your notes, every reviewed change with your decision, and how the files connect. Pick an issue to see only what matters for it."
        actions={
          list.length > 0 && (
            <>
              <Select value={repo ? `${repo.owner}/${repo.name}` : ""} onValueChange={setSelected}>
                <SelectTrigger size="sm" className="w-56 font-mono text-xs">
                  <SelectValue placeholder="Select a repo" />
                </SelectTrigger>
                <SelectContent>
                  {list.map((r) => (
                    <SelectItem key={`${r.owner}/${r.name}`} value={`${r.owner}/${r.name}`} className="font-mono text-xs">
                      {r.owner}/{r.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button variant="outline" size="sm" onClick={runSync} disabled={!repo || sync.isPending} title="Re-read reviews, notes and the clone">
                <RefreshCw className={cn("size-3.5", sync.isPending && "animate-spin")} />
                Refresh
              </Button>
            </>
          )
        }
      />
      {repos.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading repos...</p>
      ) : !repo ? (
        <EmptyNote>Approve a repo first in My repos. Its memory starts with the first reviewed commit or note.</EmptyNote>
      ) : (
        <RepoMemory key={`${repo.owner}/${repo.name}`} owner={repo.owner} name={repo.name} />
      )}
    </div>
  )
}

function RepoMemory({ owner, name }: { owner: string; name: string }) {
  const [scope, setScope] = useState<Scope>("repo")
  const [file, setFile] = useState<string | null>(null)
  const scopeKey = scope === "repo" ? "repo" : `issue-${scope}`

  const pickScope = (s: Scope) => {
    setScope(s)
    setFile(null)
  }

  return (
    <div className="grid items-start gap-6 md:grid-cols-[212px_minmax(0,1fr)]">
      <IssueRail owner={owner} name={name} scope={scope} setScope={pickScope} />
      <div key={scopeKey} className={cn("min-w-0 space-y-7", ENTER)}>
        {scope === "repo" ? (
          <RepoScope owner={owner} name={name} file={file} setFile={setFile} />
        ) : (
          <IssueScope owner={owner} name={name} issue={scope} file={file} setFile={setFile} />
        )}
      </div>
    </div>
  )
}

// ---------- rail ----------

const STATE_STYLE: Record<MemoryIssueState, string> = {
  queued: "bg-muted text-foreground",
  planned: "bg-brand/10 text-brand",
  "in progress": "bg-brand/10 text-brand",
  "in review": "bg-warning/15 text-warning",
  "changes requested": "bg-danger/10 text-danger",
  done: "bg-success/10 text-success",
  tracked: "bg-muted text-muted-foreground",
}

function StatePill({ state }: { state: MemoryIssueState }) {
  return <span className={cn("shrink-0 rounded px-1.5 text-2xs font-medium leading-5", STATE_STYLE[state])}>{state}</span>
}

function IssueRail({
  owner,
  name,
  scope,
  setScope,
}: {
  owner: string
  name: string
  scope: Scope
  setScope: (s: Scope) => void
}) {
  const issues = useMemoryIssues(owner, name)
  const memory = useMemory(owner, name)
  const track = useTrackMemoryIssue()
  const [draft, setDraft] = useState("")
  const list = issues.data ?? []

  const add = () => {
    const n = Number(draft.trim().replace(/^#/, ""))
    if (!Number.isInteger(n) || n <= 0) {
      toast.error("Enter an issue number, for example 8460")
      return
    }
    track.mutate(
      { owner, repo: name, issue: n },
      {
        onSuccess: (res) => {
          setDraft("")
          setScope(n)
          if (res && !res.title) toast.message(`#${n} added. Its title could not be fetched; GitHub may be unreachable.`)
        },
        onError: (err) => toast.error(err.message),
      },
    )
  }

  return (
    <nav className="space-y-3 md:sticky md:top-0" aria-label="Memory scope">
      <button
        type="button"
        onClick={() => setScope("repo")}
        className={cn(
          "block w-full rounded-md border px-3 py-2 text-left transition-colors",
          scope === "repo" ? "border-brand/40 bg-brand/5" : "bg-card hover:bg-muted/60",
        )}
      >
        <span className="block text-sm font-medium text-foreground">Whole repo</span>
        <span className="tnum block text-2xs text-muted-foreground">
          {memory.data
            ? `${plural(memory.data.stats.changes, "change")}, ${plural(memory.data.stats.notes ?? 0, "note")}`
            : "Project, notes, all changes"}
        </span>
      </button>

      <div>
        <div className="mb-1 flex items-baseline justify-between px-1">
          <h2 className="text-xs font-semibold text-foreground">Issues</h2>
          <span className="tnum text-2xs text-muted-foreground">{list.length}</span>
        </div>
        <p className="mb-2 px-1 text-2xs text-muted-foreground">Queued, in progress, or with notes or reviewed changes.</p>
        {issues.isLoading ? (
          <p className="px-1 text-xs text-muted-foreground">Loading...</p>
        ) : list.length === 0 ? (
          <p className="px-1 text-xs text-muted-foreground">No issues yet. Add one below.</p>
        ) : (
          <ul className="space-y-1">
            {list.map((i, idx) => (
              <li key={i.number} className={ENTER} style={stagger(idx)}>
                <button
                  type="button"
                  onClick={() => setScope(i.number)}
                  className={cn(
                    "block w-full rounded-md border px-2.5 py-2 text-left transition-colors",
                    scope === i.number ? "border-brand/40 bg-brand/5" : "border-transparent hover:bg-muted/60",
                  )}
                >
                  <span className="flex items-center gap-2">
                    <span className="tnum font-mono text-xs text-foreground">#{i.number}</span>
                    <span className="ml-auto">
                      <StatePill state={i.state} />
                    </span>
                  </span>
                  <span className="mt-1 line-clamp-2 text-xs leading-4 text-muted-foreground" title={i.title ?? ""}>
                    {i.title ? <IssueTitle text={i.title} /> : "Title not fetched yet"}
                  </span>
                  {(i.notes > 0 || i.changes > 0) && (
                    <span className="tnum mt-1 block text-2xs text-muted-foreground">
                      {[i.notes ? plural(i.notes, "note") : "", i.changes ? plural(i.changes, "reviewed change") : ""].filter(Boolean).join(", ")}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <form
        className="flex h-8 items-center gap-1.5 rounded-md border bg-card pl-2.5 pr-1 focus-within:border-ring"
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
      >
        <span className="text-xs text-muted-foreground">#</span>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          inputMode="numeric"
          placeholder="Add issue number"
          aria-label="Add an issue by number"
          className="tnum h-full min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
        />
        <Button type="submit" size="xs" variant="ghost" disabled={track.isPending || !draft.trim()}>
          <Plus className="size-3.5" /> Add
        </Button>
      </form>
    </nav>
  )
}

// ---------- whole repo ----------

function RepoScope({
  owner,
  name,
  file,
  setFile,
}: {
  owner: string
  name: string
  file: string | null
  setFile: (p: string | null) => void
}) {
  const memory = useMemory(owner, name)
  const map = useRepoMap(owner, name)
  const data = memory.data
  const summary = map.data?.map?.summary
  const stack = map.data?.map?.stack ?? []

  if (memory.isLoading) return <p className="text-sm text-muted-foreground">Reading memory...</p>
  if (memory.isError || !data) return <EmptyNote>Memory could not be read: {memory.error?.message ?? "unknown error"}</EmptyNote>

  return (
    <>
      <Section title="Project" subtitle="What this repo is, from the repo map the agent wrote, and what memory holds for it.">
        <div className="rounded-md border bg-card">
          {summary && <p className="px-4 pt-3 text-[13px] leading-5 text-foreground">{summary}</p>}
          {stack.length > 0 && <p className="px-4 pt-1.5 text-xs text-muted-foreground">{stack.join(", ")}</p>}
          <StatsStrip data={data} />
        </div>
      </Section>

      <NotesSection owner={owner} name={name} scope="repo" onSelectFile={setFile} />

      {file && <FileDetail owner={owner} name={name} path={file} onSelect={setFile} onClose={() => setFile(null)} />}

      <ChangesSection owner={owner} name={name} data={data} onSelectFile={setFile} />

      <Section
        title="Architecture"
        subtitle="The code grouped into modules. An arrow means one module uses code or docs from the other; thicker means more references. Click a module to see its files."
      >
        <ArchitectureMap owner={owner} repo={name} onOpenFile={setFile} />
      </Section>

      <MostEdited data={data} current={file} onSelect={setFile} />

      {!file && <FilePickerSection owner={owner} name={name} onSelect={setFile} />}
    </>
  )
}

function StatsStrip({ data }: { data: MemorySnapshot }) {
  const items: [string, number][] = [
    [data.stats.changes === 1 ? "reviewed change" : "reviewed changes", data.stats.changes],
    ["approved", data.stats.approved],
    ["changes requested", data.stats.changesRequested],
    ["awaiting review", data.stats.pending],
    [data.stats.notes === 1 ? "note" : "notes", data.stats.notes ?? 0],
  ]
  return (
    <div className="mt-3 flex flex-wrap border-t text-xs">
      {items.map(([label, value]) => (
        <div key={label} className="flex items-baseline gap-1.5 border-r px-4 py-2 last:border-r-0">
          <span className="tnum font-medium text-foreground">{value.toLocaleString()}</span>
          <span className="text-muted-foreground">{label}</span>
        </div>
      ))}
      {data.graph && (
        <div className="ml-auto flex items-baseline gap-1.5 px-4 py-2 text-muted-foreground">
          <span className="tnum text-foreground">{data.graph.files.toLocaleString()}</span> files at commit
          <span className="font-mono text-foreground">{data.graph.head.slice(0, 7)}</span>
        </div>
      )}
    </div>
  )
}

function MostEdited({ data, current, onSelect }: { data: MemorySnapshot; current: string | null; onSelect: SelectFile }) {
  const [all, setAll] = useState(false)
  const sorted = useMemo(() => [...data.hotFiles].sort((a, b) => b.commits - a.commits || a.path.localeCompare(b.path)), [data.hotFiles])
  const rows = all ? sorted : sorted.slice(0, 8)
  const max = Math.max(1, ...sorted.map((h) => h.commits))
  const scanned = data.graph?.commitsScanned ?? 0
  return (
    <Section
      title="Most edited files"
      subtitle={`Files with the most commits in the last ${scanned || "few hundred"} commits of the clone. A large change here is riskier and more likely to conflict.`}
      actions={
        data.hotFiles.length > 8 && (
          <button type="button" className="text-xs text-brand hover:underline" onClick={() => setAll((v) => !v)}>
            {all ? "Show top 8" : `Show all ${data.hotFiles.length}`}
          </button>
        )
      }
    >
      {rows.length === 0 ? (
        <EmptyNote>No history yet.</EmptyNote>
      ) : (
        <ol className="overflow-hidden rounded-md border bg-card">
          {rows.map((h, i) => (
            <li key={h.path} className={cn("border-b last:border-b-0", ENTER)} style={stagger(i)}>
              <button
                type="button"
                onClick={() => onSelect(h.path)}
                className={cn(
                  "grid w-full grid-cols-[minmax(0,1fr)_160px_88px] items-center gap-4 px-3 py-1.5 text-left hover:bg-muted/60",
                  current === h.path && "bg-muted",
                )}
              >
                <span className="min-w-0">
                  <span className="block truncate font-mono text-xs text-foreground" title={h.path}>{h.path}</span>
                  {h.changes > 0 && (
                    <span className="block text-2xs text-muted-foreground">your reviewed changes: {h.changes}</span>
                  )}
                </span>
                <span className="h-1.5 rounded-sm bg-muted">
                  <span className="block h-full rounded-sm bg-muted-foreground/50" style={{ width: `${(h.commits / max) * 100}%` }} />
                </span>
                <span className="tnum text-right text-xs text-muted-foreground">{plural(h.commits, "commit")}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </Section>
  )
}

function ChangesSection({
  owner,
  name,
  data,
  onSelectFile,
}: {
  owner: string
  name: string
  data: MemorySnapshot
  onSelectFile: SelectFile
}) {
  const [input, setInput] = useState("")
  const [query, setQuery] = useState("")
  useEffect(() => {
    const t = setTimeout(() => setQuery(input.trim()), 300)
    return () => clearTimeout(t)
  }, [input])
  const search = useMemorySearch(owner, name, query)
  const info: MemorySemantic = search.data ?? data

  return (
    <Section
      title="Reviewed changes"
      subtitle="Every commit the agent sent for review, with what it changed and what you decided. Search finds changes, notes and key files by meaning as well as words."
    >
      <div className="flex h-8 items-center gap-2 rounded-md border bg-card px-2.5 focus-within:border-ring">
        <Search className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Search memory"
          aria-label="Search memory"
          className="h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
        />
        {input && (
          <button type="button" onClick={() => setInput("")} className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Clear search">
            <X className="size-3.5" />
          </button>
        )}
        <SearchMode info={info} searching={search.isFetching} />
      </div>
      {query ? (
        <SearchResults key={query} result={search.data} loading={search.isLoading} onSelectFile={onSelectFile} />
      ) : data.entries.length === 0 ? (
        <EmptyNote>Nothing reviewed yet. Each commit the agent sends for review appears here with your decision once you make it.</EmptyNote>
      ) : (
        <ol className="overflow-hidden rounded-md border">
          {data.entries.map((e, i) => (
            <EntryRow key={e.id} entry={e} onSelectFile={onSelectFile} index={i} />
          ))}
        </ol>
      )}
    </Section>
  )
}

function SearchMode({ info, searching }: { info: MemorySemantic; searching: boolean }) {
  return (
    <span
      title={info.semantic ? "Matches by meaning (local model) and by words" : `Matches by words only${info.reason ? `: ${info.reason}` : ""}`}
      className={cn("flex shrink-0 items-center gap-1.5 rounded px-1.5 text-2xs leading-5", info.semantic ? "bg-brand/10 text-brand" : "bg-muted text-muted-foreground")}
    >
      <span className={cn("size-1.5 rounded-full", info.semantic ? "bg-brand" : "bg-muted-foreground/60", searching && "animate-pulse")} />
      {info.semantic ? "By meaning" : "By words"}
    </span>
  )
}

function DecisionBadge({ status }: { status: MemoryEntry["status"] }) {
  const map = {
    approved: ["Approved", "bg-success/10 text-success"],
    "changes-requested": ["Changes requested", "bg-danger/10 text-danger"],
    pending: ["Awaiting your review", "bg-muted text-muted-foreground"],
  } as const
  const [text, cls] = map[status] ?? map.pending
  return <span className={cn("shrink-0 rounded px-1.5 text-2xs font-medium leading-5", cls)}>{text}</span>
}

function EntryRow({
  entry,
  onSelectFile,
  meta,
  why,
  index = 0,
}: {
  entry: MemoryEntry
  onSelectFile: SelectFile
  meta?: ReactNode
  why?: string
  index?: number
}) {
  return (
    <li className={cn("border-b bg-card px-3 py-2.5 last:border-b-0", ENTER)} style={stagger(index)}>
      <div className="flex min-w-0 items-center gap-2 text-[13px]">
        <span className="tnum w-24 shrink-0 text-xs text-muted-foreground">{fmtDate(entry.reviewedAt)}</span>
        <span className="shrink-0 font-mono text-xs text-foreground">#{entry.issue.number}</span>
        <span className="shrink-0 text-xs text-muted-foreground">commit {entry.index}</span>
        {entry.issue.title && <span className="min-w-0 truncate text-foreground" title={entry.issue.title}>{entry.issue.title}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {meta}
          <DecisionBadge status={entry.status} />
        </span>
      </div>
      <div className="mt-1.5 space-y-1.5 pl-26">
        {why && <p className="text-xs text-brand">Why it matched: {why}</p>}
        <p className="line-clamp-3 text-[13px] leading-5 text-muted-foreground">{entry.explanation}</p>
        <ul className="space-y-1">
          {entry.files.map((f) => (
            <li key={f.path} className="text-xs leading-5">
              <button type="button" onClick={() => onSelectFile(f.path)} className="font-mono text-foreground hover:text-brand hover:underline" title="Show how this file connects">
                {f.path}
              </button>{" "}
              <span className="tnum text-success">+{f.additions}</span> <span className="tnum text-danger">-{f.deletions}</span>
              {f.summary && <span className="text-muted-foreground"> {f.summary}</span>}
            </li>
          ))}
        </ul>
        {entry.comments && (
          <div className="rounded bg-muted/50 px-2.5 py-1.5 text-xs leading-5">
            <span className="font-medium text-foreground">Your feedback: </span>
            <span className="text-muted-foreground">{entry.comments}</span>
          </div>
        )}
        <div className="flex flex-wrap gap-x-3 font-mono text-2xs text-muted-foreground">
          {entry.branch && <span>{entry.branch}</span>}
          {entry.sha && <span>{entry.sha.slice(0, 10)}</span>}
          <span className="tnum">{entry.linesChanged} lines</span>
          {entry.isFinal && <span>final commit</span>}
        </div>
      </div>
    </li>
  )
}

function SearchResults({ result, loading, onSelectFile }: { result: MemorySearch | undefined; loading: boolean; onSelectFile: SelectFile }) {
  if (loading || !result) return <p className="px-1 text-sm text-muted-foreground">Searching...</p>
  if (result.results.length === 0) return <EmptyNote>Nothing in memory matches this.</EmptyNote>
  return (
    <ol className="overflow-hidden rounded-md border">
      {result.results.map((r, i) => {
        const score = (
          <span className="tnum font-mono text-2xs text-muted-foreground" title={`word match ${r.bm25}${r.cosine === null ? "" : `, meaning match ${r.cosine}`}`}>
            {r.score.toFixed(2)}
          </span>
        )
        if (r.entry) return <EntryRow key={r.id} entry={r.entry} onSelectFile={onSelectFile} meta={score} index={i} />
        if (r.note) {
          return (
            <li key={r.id} className={cn("flex min-w-0 items-start gap-2 border-b bg-card px-3 py-2 text-[13px] last:border-b-0", ENTER)} style={stagger(i)}>
              <KindBadge kind={r.note.kind} />
              <span className="min-w-0 flex-1 text-foreground">{r.note.text}</span>
              <span className="shrink-0 text-2xs text-muted-foreground">{r.note.scope === "repo" ? "repo note" : `note on #${r.note.scope.issue}`}</span>
              {score}
            </li>
          )
        }
        return (
          <li key={r.id} className={cn("flex min-w-0 items-center gap-2 border-b bg-card px-3 py-2 text-[13px] last:border-b-0", ENTER)} style={stagger(i)}>
            <FileText className="size-3.5 shrink-0 text-muted-foreground" />
            <button type="button" onClick={() => onSelectFile(r.ref)} className="shrink-0 font-mono text-xs text-foreground hover:text-brand hover:underline">
              {r.ref}
            </button>
            <span className="min-w-0 truncate text-muted-foreground">{r.file?.role}</span>
            <span className="ml-auto flex shrink-0 items-center gap-2">
              {score}
              <span className="rounded bg-muted px-1.5 text-2xs leading-5 text-muted-foreground">key file</span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

// ---------- notes ----------

const KINDS: { id: MemoryNoteKind; label: string; hint: string }[] = [
  { id: "fact", label: "Fact", hint: "Something true about the code or project" },
  { id: "decision", label: "Decision", hint: "A choice that was made and should stick" },
  { id: "constraint", label: "Constraint", hint: "A rule the agent must follow" },
  { id: "gotcha", label: "Gotcha", hint: "A trap that is easy to fall into" },
]

const KIND_STYLE: Record<MemoryNoteKind, string> = {
  fact: "bg-muted text-muted-foreground",
  decision: "bg-brand/10 text-brand",
  constraint: "bg-warning/15 text-warning",
  gotcha: "bg-danger/10 text-danger",
}

function KindBadge({ kind }: { kind: MemoryNoteKind }) {
  return <span className={cn("shrink-0 rounded px-1.5 text-2xs font-medium leading-5 capitalize", KIND_STYLE[kind])}>{kind}</span>
}

function NotesSection({
  owner,
  name,
  scope,
  onSelectFile,
}: {
  owner: string
  name: string
  scope: Scope
  onSelectFile: SelectFile
}) {
  const notes = useMemoryNotes(owner, name, scope)
  const list = notes.data ?? []
  return (
    <Section
      title="Notes"
      subtitle={
        scope === "repo"
          ? "Things the agent should always know about this repo. They go into its memory file and every brief it reads before a commit."
          : `Things the agent should know while working on #${scope}. They go into the brief it reads before each commit for this issue.`
      }
    >
      <NoteComposer owner={owner} name={name} scope={scope} />
      {notes.isLoading ? null : list.length === 0 ? (
        <p className="px-1 text-xs text-muted-foreground">No notes yet. Human and agent notes both show here.</p>
      ) : (
        <ul className="overflow-hidden rounded-md border">
          {list.map((n, i) => (
            <NoteItem key={n.id} owner={owner} name={name} note={n} index={i} onSelectFile={onSelectFile} />
          ))}
        </ul>
      )}
    </Section>
  )
}

function KindPicker({ value, onChange }: { value: MemoryNoteKind; onChange: (k: MemoryNoteKind) => void }) {
  return (
    <div className="inline-flex h-7 overflow-hidden rounded-md border text-xs" role="radiogroup" aria-label="Note kind">
      {KINDS.map((k) => (
        <button
          key={k.id}
          type="button"
          role="radio"
          aria-checked={value === k.id}
          title={k.hint}
          onClick={() => onChange(k.id)}
          className={cn(
            "border-r px-2.5 transition-colors last:border-r-0",
            value === k.id ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {k.label}
        </button>
      ))}
    </div>
  )
}

function NoteComposer({ owner, name, scope }: { owner: string; name: string; scope: Scope }) {
  const add = useAddMemoryNote()
  const [text, setText] = useState("")
  const [kind, setKind] = useState<MemoryNoteKind>("fact")
  const [files, setFiles] = useState<string[]>([])

  const save = () => {
    if (!text.trim()) return
    add.mutate(
      { owner, repo: name, scope: scope === "repo" ? "repo" : { issue: scope }, kind, text: text.trim(), files },
      {
        onSuccess: () => {
          setText("")
          setFiles([])
          toast.success("Saved to memory")
        },
        onError: (err) => toast.error(err.message),
      },
    )
  }

  return (
    <div className="rounded-md border bg-card focus-within:border-ring">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            save()
          }
        }}
        rows={2}
        placeholder={scope === "repo" ? "Add a note for the agent, e.g. docs use Hugo relref links, never plain links" : `Add a note for #${scope}`}
        aria-label="Note text"
        className="block w-full resize-y bg-transparent px-3 py-2 text-[13px] leading-5 outline-none placeholder:text-muted-foreground"
      />
      <div className="flex flex-wrap items-center gap-2 border-t px-2 py-1.5">
        <KindPicker value={kind} onChange={setKind} />
        <FileChips owner={owner} name={name} files={files} setFiles={setFiles} />
        <Button size="sm" className="ml-auto h-7" onClick={save} disabled={!text.trim() || add.isPending}>
          Save note
        </Button>
      </div>
    </div>
  )
}

function FileChips({
  owner,
  name,
  files,
  setFiles,
}: {
  owner: string
  name: string
  files: string[]
  setFiles: (f: string[]) => void
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
      {files.map((f) => (
        <span key={f} className="flex items-center gap-1 rounded bg-muted px-1.5 font-mono text-2xs leading-5 text-foreground">
          {f}
          <button type="button" onClick={() => setFiles(files.filter((x) => x !== f))} aria-label={`Remove ${f}`} className="text-muted-foreground hover:text-foreground">
            <X className="size-3" />
          </button>
        </span>
      ))}
      <FileSearch owner={owner} name={name} placeholder="Link a file (optional)" compact onPick={(p) => !files.includes(p) && setFiles([...files, p])} />
    </div>
  )
}

function FileSearch({
  owner,
  name,
  onPick,
  placeholder,
  compact,
}: {
  owner: string
  name: string
  onPick: SelectFile
  placeholder: string
  compact?: boolean
}) {
  const graph = useMemoryGraph(owner, name, 0)
  const [q, setQ] = useState("")
  const [active, setActive] = useState(0)
  const matches = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (!needle) return []
    const nodes = graph.data?.nodes ?? []
    const scored = nodes
      .filter((n) => n.path.toLowerCase().includes(needle))
      .map((n) => ({ n, s: (n.path.toLowerCase().endsWith(needle) ? 2 : 0) + (n.path.split("/").pop()!.toLowerCase().startsWith(needle) ? 1 : 0) + n.degree / 1000 }))
      .sort((a, b) => b.s - a.s || a.n.path.length - b.n.path.length)
    return scored.slice(0, 8).map((x) => x.n.path)
  }, [graph.data, q])
  const pick = (p: string) => {
    onPick(p)
    setQ("")
    setActive(0)
  }
  return (
    <div className={cn("relative", compact ? "min-w-[180px] flex-1" : "w-full")}>
      <div className={cn("flex items-center gap-1.5", compact ? "h-6 px-1" : "h-8 rounded-md border bg-card px-2.5 focus-within:border-ring")}>
        {!compact && <Search className="size-3.5 shrink-0 text-muted-foreground" />}
        <input
          value={q}
          onChange={(e) => {
            setQ(e.target.value)
            setActive(0)
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault()
              setActive((a) => Math.min(a + 1, matches.length - 1))
            } else if (e.key === "ArrowUp") {
              e.preventDefault()
              setActive((a) => Math.max(a - 1, 0))
            } else if (e.key === "Enter" && matches[active]) {
              e.preventDefault()
              pick(matches[active])
            } else if (e.key === "Escape") setQ("")
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          className="h-full min-w-0 flex-1 bg-transparent font-mono text-xs outline-none placeholder:font-sans placeholder:text-muted-foreground"
        />
      </div>
      {matches.length > 0 && (
        <ul className="absolute top-full right-0 left-0 z-20 mt-1 overflow-hidden rounded-md border bg-popover py-1 shadow-md animate-in fade-in duration-150 motion-reduce:animate-none">
          {matches.map((p, i) => (
            <li key={p}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(p)}
                className={cn("block w-full truncate px-2.5 py-1 text-left font-mono text-xs", i === active ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted")}
              >
                {p}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function NoteItem({
  owner,
  name,
  note,
  index,
  onSelectFile,
}: {
  owner: string
  name: string
  note: MemoryNote
  index: number
  onSelectFile: SelectFile
}) {
  const update = useUpdateMemoryNote()
  const del = useDeleteMemoryNote()
  const [editing, setEditing] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [text, setText] = useState(note.text)
  const [kind, setKind] = useState<MemoryNoteKind>(note.kind)
  const [files, setFiles] = useState<string[]>(note.files)

  const save = () =>
    update.mutate(
      { owner, repo: name, id: note.id, text, kind, files },
      { onSuccess: () => setEditing(false), onError: (err) => toast.error(err.message) },
    )

  if (editing) {
    return (
      <li className="border-b bg-card last:border-b-0">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} aria-label="Edit note" className="block w-full resize-y bg-transparent px-3 py-2 text-[13px] leading-5 outline-none" />
        <div className="flex flex-wrap items-center gap-2 border-t px-2 py-1.5">
          <KindPicker value={kind} onChange={setKind} />
          <FileChips owner={owner} name={name} files={files} setFiles={setFiles} />
          <Button size="sm" variant="ghost" className="ml-auto h-7" onClick={() => setEditing(false)}>
            Cancel
          </Button>
          <Button size="sm" className="h-7" onClick={save} disabled={!text.trim() || update.isPending}>
            Save
          </Button>
        </div>
      </li>
    )
  }

  return (
    <li className={cn("group flex items-start gap-2.5 border-b bg-card px-3 py-2 last:border-b-0", ENTER)} style={stagger(index)}>
      <KindBadge kind={note.kind} />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] leading-5 whitespace-pre-wrap text-foreground">{note.text}</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground">
          {note.files.map((f) => (
            <button key={f} type="button" onClick={() => onSelectFile(f)} className="rounded bg-muted px-1.5 font-mono leading-5 text-foreground hover:text-brand">
              {f}
            </button>
          ))}
          <span>
            {note.author === "agent" ? "Agent" : "You"}, {fmtDate(note.updatedAt ?? note.at)}
          </span>
        </div>
      </div>
      {confirm ? (
        <span className="flex shrink-0 items-center gap-1 text-xs">
          <span className="text-muted-foreground">Delete?</span>
          <Button size="xs" variant="destructive" onClick={() => del.mutate({ owner, repo: name, id: note.id }, { onError: (err) => toast.error(err.message) })}>
            Delete
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setConfirm(false)}>
            Keep
          </Button>
        </span>
      ) : (
        <span className="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100">
          <Button size="icon-xs" variant="ghost" onClick={() => setEditing(true)} aria-label="Edit note">
            <Pencil />
          </Button>
          <Button size="icon-xs" variant="ghost" onClick={() => setConfirm(true)} aria-label="Delete note">
            <Trash2 />
          </Button>
        </span>
      )}
    </li>
  )
}

// ---------- issue scope ----------

function IssueScope({
  owner,
  name,
  issue,
  file,
  setFile,
}: {
  owner: string
  name: string
  issue: number
  file: string | null
  setFile: (p: string | null) => void
}) {
  const scope = useMemoryIssue(owner, name, issue)
  const data = scope.data

  return (
    <>
      <IssueHeader owner={owner} name={name} issue={issue} data={data} loading={scope.isLoading} />
      <NotesSection owner={owner} name={name} scope={issue} onSelectFile={setFile} />
      <Section
        title="Likely files"
        subtitle="Files most likely involved, ranked by how well they match the issue text, what was changed before, and how they connect. Click one to see its details."
      >
        <IssueFileMap owner={owner} repo={name} issue={issue} onOpenFile={setFile} selected={file} />
      </Section>
      {file && <FileDetail owner={owner} name={name} path={file} onSelect={setFile} onClose={() => setFile(null)} />}
      <Section title="Changes for this issue" subtitle="Commits the agent already sent for review on this issue, and what you decided.">
        {!data ? (
          <p className="text-xs text-muted-foreground">Loading...</p>
        ) : data.changes.length === 0 ? (
          <p className="px-1 text-xs text-muted-foreground">None yet.</p>
        ) : (
          <ol className="overflow-hidden rounded-md border">
            {data.changes.map((e, i) => (
              <EntryRow key={e.id} entry={e} onSelectFile={setFile} index={i} />
            ))}
          </ol>
        )}
      </Section>
      <Section
        title="Related past work"
        subtitle={`Changes and notes from other issues that resemble this one${data?.semantic ? ", matched by meaning and by shared words" : ", matched by shared words"}.`}
      >
        {!data ? (
          <p className="text-xs text-muted-foreground">Loading...</p>
        ) : data.related.length === 0 ? (
          <p className="px-1 text-xs text-muted-foreground">Nothing similar in memory yet.</p>
        ) : (
          <ol className="overflow-hidden rounded-md border">
            {data.related.map((r, i) =>
              r.entry ? (
                <EntryRow
                  key={r.id}
                  entry={r.entry}
                  onSelectFile={setFile}
                  index={i}
                  why={r.why.join("; ")}
                />
              ) : r.note ? (
                <li key={r.id} className={cn("flex items-start gap-2 border-b bg-card px-3 py-2 last:border-b-0", ENTER)} style={stagger(i)}>
                  <KindBadge kind={r.note.kind} />
                  <span className="min-w-0 flex-1 text-[13px] text-foreground">{r.note.text}</span>
                  <span className="max-w-[45%] shrink-0 text-2xs text-muted-foreground">{r.why.join("; ")}</span>
                </li>
              ) : null,
            )}
          </ol>
        )}
      </Section>
      {!file && <FilePickerSection owner={owner} name={name} onSelect={setFile} />}
    </>
  )
}

function IssueTitle({ text }: { text: string }) {
  const parts = text.split("`")
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 && i < parts.length - 1 ? (
          <code key={i} className="rounded bg-muted px-1 font-mono text-[0.92em]">{part}</code>
        ) : (
          <span key={i}>{i % 2 === 1 ? `\`${part}` : part}</span>
        ),
      )}
    </>
  )
}

const STATE_TEXT: Record<MemoryIssueState, string> = {
  queued: "Queued for the agent",
  planned: "Planned, not started",
  "in progress": "The agent is working on it",
  "in review": "A commit is waiting for your review",
  "changes requested": "You asked for changes",
  done: "Done",
  tracked: "Remembered, not queued",
}

function IssueHeader({
  owner,
  name,
  issue,
  data,
  loading,
}: {
  owner: string
  name: string
  issue: number
  data: ReturnType<typeof useMemoryIssue>["data"]
  loading: boolean
}) {
  const work = useWorkOnIssue()
  const info = data?.issue
  const queued = Boolean(info?.queue)
  const start = () => {
    if (!info) return
    work.mutate(
      { owner, repo: name, issue, title: info.title ?? `Issue ${issue}`, url: info.url },
      {
        onSuccess: (res) => toast.success(`Queued #${issue}. The agent will read ${res.context} first.`),
        onError: (err) => toast.error(err.message),
      },
    )
  }
  return (
    <header className="rounded-md border bg-card px-4 py-3">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="tnum font-mono text-sm text-muted-foreground">#{issue}</span>
            {info && <StatePill state={info.state} />}
            {info && (
              <a href={info.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                GitHub <ExternalLink className="size-3" />
              </a>
            )}
          </div>
          <h2 className="mt-1 text-base font-semibold leading-6 text-foreground">
            {loading ? "Loading issue..." : info?.title ? <IssueTitle text={info.title} /> : "Title not available"}
          </h2>
          {info && (
            <p className="mt-1 text-xs text-muted-foreground">
              {STATE_TEXT[info.state]}
              {info.queue?.position ? `, position ${info.queue.position} of ${info.queue.total} in the queue` : ""}
              {info.plan ? `. Plan: ${info.plan}` : ""}
            </p>
          )}
          {info?.labels && info.labels.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {info.labels.map((l) => (
                <span key={l} className="rounded bg-muted px-1.5 text-2xs leading-5 text-muted-foreground">{l}</span>
              ))}
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {queued ? (
            <Button asChild size="sm" variant="outline">
              <Link to="/work">Open in Work</Link>
            </Button>
          ) : (
            <Button size="sm" onClick={start} disabled={!info || work.isPending} title="Adds the issue to the agent's queue with this memory attached. It does not start a run.">
              <Play className="size-3.5" /> Work on this issue
            </Button>
          )}
          <span className="text-2xs text-muted-foreground">{queued ? "Already in the queue" : "Adds it to the queue with this memory"}</span>
        </div>
      </div>
    </header>
  )
}

// ---------- file detail ----------

function FilePickerSection({ owner, name, onSelect }: { owner: string; name: string; onSelect: SelectFile }) {
  return (
    <Section title="Look up a file" subtitle="See what a file uses, what uses it, and which files usually change with it.">
      <FileSearch owner={owner} name={name} onPick={onSelect} placeholder="Type part of a file path" />
    </Section>
  )
}

function FileDetail({
  owner,
  name,
  path,
  onSelect,
  onClose,
}: {
  owner: string
  name: string
  path: string
  onSelect: SelectFile
  onClose: () => void
}) {
  const detail = useMemoryNeighbors(owner, name, path)
  const navigate = useNavigate()
  const ref = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ref.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "nearest" })
  }, [path])
  const d = detail.data

  return (
    <section ref={ref} className={cn("scroll-mt-4 overflow-hidden rounded-md border bg-card", ENTER)} key={path} aria-label={`File ${path}`}>
      <header className="flex items-start gap-3 border-b px-4 py-3">
        <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-mono text-sm text-foreground" title={path}>{path}</h2>
          {d?.role && <p className="mt-0.5 text-xs text-foreground">{d.role}</p>}
          <p className="tnum mt-0.5 text-xs text-muted-foreground">
            {[
              d?.lines != null ? plural(d.lines, "line") : null,
              d?.lastChanged ? `last changed ${fmtDate(d.lastChanged)}` : null,
              d ? `${plural(d.churn, "commit")} in the last ${d.commitsScanned}` : null,
              d && d.touchedBy.length ? `touched by ${plural(d.touchedBy.length, "reviewed change")}` : null,
            ]
              .filter(Boolean)
              .join(", ")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" variant="ghost" className="h-7" onClick={() => navigate(`/repo/${owner}/${name}?tab=files&path=${encodeURIComponent(path)}`)}>
            Open file
          </Button>
          <Button size="icon-xs" variant="ghost" onClick={onClose} aria-label="Close file details">
            <X />
          </Button>
        </div>
      </header>
      {detail.isLoading || !d ? (
        <p className="px-4 py-6 text-xs text-muted-foreground">Reading connections...</p>
      ) : !d.known ? (
        <p className="px-4 py-6 text-xs text-muted-foreground">The repo is not cloned yet, so connections are unknown.</p>
      ) : (
        <>
          <EgoGraph path={path} uses={d.uses.map((u) => u.path)} usedBy={d.usedBy.map((u) => u.path)} together={d.together} onSelect={onSelect} />
          <div className="grid gap-px border-t bg-border md:grid-cols-3">
            <Group
              title="Uses"
              explain="Files this one imports or links to. A change there can break it."
              items={d.uses.map((u) => ({ path: u.path, note: u.kind === "link" ? "doc link" : "" }))}
              onSelect={onSelect}
            />
            <Group
              title="Used by"
              explain="Files that import or link to this one. Check them when you change it."
              items={d.usedBy.map((u) => ({ path: u.path, note: u.kind === "link" ? "doc link" : "" }))}
              onSelect={onSelect}
            />
            <Group
              title="Changes together with"
              explain="Files edited in the same commits. They often need a matching edit."
              items={d.together.map((t) => ({ path: t.path, count: t.count }))}
              total={d.churn}
              onSelect={onSelect}
            />
          </div>
        </>
      )}
    </section>
  )
}

function Group({
  title,
  explain,
  items,
  total,
  onSelect,
}: {
  title: string
  explain: string
  items: { path: string; note?: string; count?: number }[]
  total?: number
  onSelect: SelectFile
}) {
  const [all, setAll] = useState(false)
  const rows = all ? items : items.slice(0, 5)
  return (
    <div className="bg-card px-4 py-3">
      <div className="flex items-baseline gap-2">
        <h3 className="text-xs font-semibold text-foreground">{title}</h3>
        <span className="tnum text-2xs text-muted-foreground">{items.length}</span>
      </div>
      <p className="mt-0.5 text-2xs leading-4 text-muted-foreground">{explain}</p>
      {items.length === 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">None found.</p>
      ) : (
        <ul className="mt-2 space-y-1">
          {rows.map((r, i) => (
            <li key={r.path} className={ENTER} style={stagger(i)}>
              <button type="button" onClick={() => onSelect(r.path)} className="block w-full text-left" title={r.path}>
                <span className="block truncate font-mono text-xs text-foreground hover:text-brand">{r.path.split("/").pop()}</span>
                <span className="block truncate text-2xs text-muted-foreground">{r.path.includes("/") ? r.path.slice(0, r.path.lastIndexOf("/")) : "repo root"}{r.note ? `, ${r.note}` : ""}</span>
                {r.count !== undefined && (
                  <span className="mt-0.5 flex items-center gap-2">
                    <span className="h-1 flex-1 rounded-sm bg-muted">
                      <span className="block h-full rounded-sm bg-muted-foreground/50" style={{ width: `${total ? Math.min(100, (r.count / total) * 100) : 0}%` }} />
                    </span>
                    <span className="tnum shrink-0 text-2xs text-muted-foreground">
                      {r.count} of its {total ?? "?"} commits
                    </span>
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {items.length > 5 && (
        <button type="button" className="mt-2 text-2xs text-brand hover:underline" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show all ${items.length}`}
        </button>
      )}
    </div>
  )
}

function EgoGraph({
  path,
  uses,
  usedBy,
  together,
  onSelect,
}: {
  path: string
  uses: string[]
  usedBy: string[]
  together: { path: string; count: number }[]
  onSelect: SelectFile
}) {
  const [boxRef, width] = useWidth()
  const [hover, setHover] = useState<string | null>(null)
  const left = usedBy.slice(0, 5)
  const right = uses.slice(0, 5)
  const bottom = together.slice(0, 4)
  const rowH = 26
  const side = Math.max(left.length, right.length, 1)
  const T = 20
  const topH = T + side * rowH
  const W = Math.max(420, width - 32)
  const colW = Math.min(200, Math.floor((W - 220) / 2))
  const centerW = Math.min(200, W - 2 * colW - 80)
  const cx = Math.round(W / 2 - centerW / 2) + 0.5
  const cy = Math.round(T + (side * rowH) / 2 - 13) + 0.5
  const botY = topH + 34
  const H = bottom.length ? botY + 44 : topH
  const botW = bottom.length ? Math.min(180, Math.floor((W - (bottom.length - 1) * 12) / bottom.length)) : 0
  const botX0 = Math.round(W / 2 - (bottom.length * botW + (bottom.length - 1) * 12) / 2)
  const nodeY = (i: number, n: number) => Math.round(T + (side * rowH) / 2 - (n * rowH) / 2 + i * rowH + 2) + 0.5
  const label = (p: string, w: number) => fit(p.split("/").pop() ?? p, w - 14, 11, 400, false, true)
  const lit = (p: string) => hover === p

  if (!left.length && !right.length && !bottom.length) {
    return <div ref={boxRef} className="px-4 py-4 text-xs text-muted-foreground">This file has no imports, links or shared commits with other files in the scanned history.</div>
  }

  return (
    <div ref={boxRef} className="px-4 py-4">
      {width > 0 && (
        <svg width={W} height={H} className="block text-foreground" role="img" aria-label={`Connections of ${path}`}>
          <g fill="none" strokeWidth={1}>
            {left.map((p, i) => {
              const y = nodeY(i, left.length) + 11
              return <path key={`l${p}`} d={`M${colW + 0.5},${y} C${colW + 40},${y} ${cx - 40},${cy + 13} ${cx},${cy + 13}`} stroke={lit(p) ? "var(--brand)" : "var(--muted-foreground)"} strokeOpacity={lit(p) ? 1 : 0.4} className="transition-[stroke,stroke-opacity] duration-150 ease-out" />
            })}
            {right.map((p, i) => {
              const y = nodeY(i, right.length) + 11
              const x2 = W - colW - 0.5
              return <path key={`r${p}`} d={`M${cx + centerW},${cy + 13} C${cx + centerW + 40},${cy + 13} ${x2 - 40},${y} ${x2},${y}`} stroke={lit(p) ? "var(--brand)" : "var(--muted-foreground)"} strokeOpacity={lit(p) ? 1 : 0.4} className="transition-[stroke,stroke-opacity] duration-150 ease-out" />
            })}
            {bottom.map((t, i) => {
              const x = botX0 + i * (botW + 12) + botW / 2
              return <path key={`b${t.path}`} d={`M${cx + centerW / 2},${cy + 26} C${cx + centerW / 2},${botY - 10} ${x},${cy + 40} ${x},${botY}`} stroke={lit(t.path) ? "var(--brand)" : "var(--muted-foreground)"} strokeOpacity={lit(t.path) ? 1 : 0.4} strokeDasharray="4 3" className="transition-[stroke,stroke-opacity] duration-150 ease-out" />
            })}
          </g>
          {left.length > 0 && <text x={0} y={nodeY(0, left.length) - 7} fontSize={10} fill="var(--muted-foreground)">Used by</text>}
          {right.length > 0 && <text x={W - colW} y={nodeY(0, right.length) - 7} fontSize={10} fill="var(--muted-foreground)">Uses</text>}
          {left.map((p, i) => (
            <EgoNode key={p} x={0.5} y={nodeY(i, left.length)} w={colW} label={label(p, colW)} title={p} hot={lit(p)} onHover={setHover} path={p} onSelect={onSelect} />
          ))}
          {right.map((p, i) => (
            <EgoNode key={p} x={W - colW - 0.5} y={nodeY(i, right.length)} w={colW} label={label(p, colW)} title={p} hot={lit(p)} onHover={setHover} path={p} onSelect={onSelect} />
          ))}
          {bottom.map((t, i) => (
            <EgoNode key={t.path} x={botX0 + i * (botW + 12) + 0.5} y={botY + 0.5} w={botW} label={label(t.path, botW)} title={`${t.path}: ${t.count} shared commits`} hot={lit(t.path)} onHover={setHover} path={t.path} onSelect={onSelect} />
          ))}
          <g transform={`translate(${cx},${cy})`}>
            <rect width={centerW} height={26} rx={4} fill="var(--brand)" fillOpacity={0.12} stroke="var(--brand)" />
            <text x={centerW / 2} y={17} fontSize={11} fontWeight={600} textAnchor="middle" className="font-mono" fill="currentColor">
              {fit(path.split("/").pop() ?? path, centerW - 16, 11, 600, false, true)}
            </text>
            <title>{path}</title>
          </g>
          {bottom.length > 0 && (
            <text x={W / 2} y={botY + 38} fontSize={10} textAnchor="middle" fill="var(--muted-foreground)">
              Changes together with
            </text>
          )}
        </svg>
      )}
    </div>
  )
}

function EgoNode({
  x,
  y,
  w,
  label,
  title,
  hot,
  onHover,
  path,
  onSelect,
}: {
  x: number
  y: number
  w: number
  label: string
  title: string
  hot: boolean
  onHover: (p: string | null) => void
  path: string
  onSelect: SelectFile
}) {
  return (
    <g
      transform={`translate(${x},${y})`}
      className="cursor-pointer"
      onMouseEnter={() => onHover(path)}
      onMouseLeave={() => onHover(null)}
      onClick={() => onSelect(path)}
    >
      <title>{title}</title>
      <rect width={w} height={22} rx={3} fill="var(--card)" stroke={hot ? "var(--brand)" : "var(--border)"} className="transition-[stroke] duration-150 ease-out" />
      <text x={7} y={15} fontSize={11} className="font-mono" fill="currentColor">
        {label}
      </text>
    </g>
  )
}
