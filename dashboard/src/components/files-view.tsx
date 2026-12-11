import { useMemo, useState } from "react"
import { ChevronRight, ExternalLink, FileText, Folder, FolderOpen, Pin, Search } from "lucide-react"
import { cn } from "@/lib/utils"
import { useRepoCloned, useRepoFile, useRepoFiles } from "@/lib/bus/hooks"
import type { RepoMapFile } from "@/lib/bus/types"

interface TreeNode {
  name: string
  path: string
  dirs: Map<string, TreeNode>
  files: string[]
}

function buildTree(paths: string[]): TreeNode {
  const root: TreeNode = { name: "", path: "", dirs: new Map(), files: [] }
  for (const p of paths) {
    const parts = p.split("/")
    let node = root
    for (let i = 0; i < parts.length - 1; i++) {
      const key = parts[i]
      let next = node.dirs.get(key)
      if (!next) {
        next = { name: key, path: parts.slice(0, i + 1).join("/"), dirs: new Map(), files: [] }
        node.dirs.set(key, next)
      }
      node = next
    }
    node.files.push(p)
  }
  return root
}

function parentsOf(p: string): string[] {
  const parts = p.split("/")
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"))
}

export function FilesView({
  owner,
  name,
  files,
  initialPath,
}: {
  owner: string
  name: string
  files: RepoMapFile[]
  initialPath?: string | null
}) {
  const cloned = useRepoCloned(owner, name)
  const list = useRepoFiles(owner, name)
  const all = useMemo(() => list.data?.files ?? [], [list.data])
  const pinned = files.filter((f) => all.length === 0 || all.includes(f.path))
  const [selected, setSelected] = useState<string | null>(
    () => initialPath ?? new URLSearchParams(window.location.search).get("path"),
  )
  const current = selected ?? pinned[0]?.path ?? null
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const [filter, setFilter] = useState("")

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return q ? all.filter((p) => p.toLowerCase().includes(q)) : all
  }, [all, filter])
  const tree = useMemo(() => buildTree(visible), [visible])
  const expanded = useMemo(() => {
    const set = new Set(open)
    if (current) parentsOf(current).forEach((d) => set.add(d))
    if (filter.trim()) visible.forEach((p) => parentsOf(p).forEach((d) => set.add(d)))
    return set
  }, [open, current, filter, visible])

  const select = (p: string) => setSelected(p)
  const toggle = (dir: string) =>
    setOpen((prev) => {
      const next = new Set(prev)
      if (expanded.has(dir)) next.delete(dir)
      else next.add(dir)
      return next
    })

  if (list.isLoading) {
    return <p className="text-sm text-muted-foreground">Loading files...</p>
  }

  if (!list.data?.cloned) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          This repo is not cloned yet. The worker clones it on its first run;
          after that every file can be browsed here.
        </p>
        {pinned.length > 0 && <PinnedList files={pinned} onSelect={() => undefined} current={null} />}
      </div>
    )
  }

  const role = files.find((f) => f.path === current)?.role
  const vscodeUrl =
    cloned.data?.cloned && current ? encodeURI(`vscode://file/${cloned.data.path}/${current}`) : null

  return (
    <div className="grid h-[640px] grid-cols-[260px_minmax(0,1fr)] overflow-hidden rounded-md border">
      <aside className="flex min-h-0 flex-col border-r bg-muted/20">
        <div className="flex items-center gap-1.5 border-b px-2 py-1.5">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={`Filter ${all.length} files`}
            className="h-6 min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
          />
        </div>
        <div className="min-h-0 flex-1 overflow-auto py-1 text-[13px]">
          {pinned.length > 0 && !filter.trim() && (
            <>
              <SectionLabel>Important</SectionLabel>
              <PinnedList files={pinned} onSelect={select} current={current} />
              <SectionLabel>All files</SectionLabel>
            </>
          )}
          <TreeLevel node={tree} depth={0} expanded={expanded} onToggle={toggle} onSelect={select} current={current} />
          {list.data.truncated && (
            <p className="px-3 py-2 text-xs text-muted-foreground">Showing the first 5,000 files.</p>
          )}
        </div>
      </aside>
      <section className="flex min-h-0 min-w-0 flex-col">
        {current ? (
          <>
            <header className="flex items-center gap-3 border-b px-3 py-1.5">
              <span className="min-w-0 truncate font-mono text-xs" title={current}>{current}</span>
              {role && <span className="min-w-0 truncate text-xs text-muted-foreground" title={role}>{role}</span>}
              {vscodeUrl && (
                <a
                  href={vscodeUrl}
                  className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                  title="Open in VS Code"
                >
                  <ExternalLink className="size-3" /> Open in VS Code
                </a>
              )}
            </header>
            <FileBody owner={owner} name={name} path={current} />
          </>
        ) : (
          <p className="p-4 text-sm text-muted-foreground">Pick a file on the left.</p>
        )}
      </section>
    </div>
  )
}

function SectionLabel({ children }: { children: string }) {
  return (
    <p className="px-3 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
      {children}
    </p>
  )
}

function PinnedList({
  files,
  onSelect,
  current,
}: {
  files: RepoMapFile[]
  onSelect: (p: string) => void
  current: string | null
}) {
  return (
    <ul>
      {files.map((f) => (
        <li key={f.path}>
          <button
            onClick={() => onSelect(f.path)}
            title={f.role}
            className={cn(
              "flex w-full items-center gap-1.5 px-3 py-1 text-left hover:bg-muted/60",
              current === f.path && "bg-muted text-foreground",
            )}
          >
            <Pin className="size-3 shrink-0 text-muted-foreground" />
            <span className="truncate" title={f.path}>{f.path.split("/").pop()}</span>
            <span className="ml-auto truncate pl-2 text-[11px] text-muted-foreground" title={f.path}>
              {f.path.split("/").slice(0, -1).join("/")}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function TreeLevel({
  node,
  depth,
  expanded,
  onToggle,
  onSelect,
  current,
}: {
  node: TreeNode
  depth: number
  expanded: Set<string>
  onToggle: (dir: string) => void
  onSelect: (p: string) => void
  current: string | null
}) {
  const dirs = [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))
  const files = [...node.files].sort((a, b) => a.localeCompare(b))
  const pad = { paddingLeft: 8 + depth * 12 }
  return (
    <ul>
      {dirs.map((d) => {
        const isOpen = expanded.has(d.path)
        const Icon = isOpen ? FolderOpen : Folder
        return (
          <li key={d.path}>
            <button
              onClick={() => onToggle(d.path)}
              style={pad}
              className="flex w-full items-center gap-1 py-[3px] pr-2 text-left hover:bg-muted/60"
            >
              <ChevronRight
                className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")}
              />
              <Icon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{d.name}</span>
            </button>
            {isOpen && (
              <TreeLevel
                node={d}
                depth={depth + 1}
                expanded={expanded}
                onToggle={onToggle}
                onSelect={onSelect}
                current={current}
              />
            )}
          </li>
        )
      })}
      {files.map((p) => (
        <li key={p}>
          <button
            onClick={() => onSelect(p)}
            style={{ paddingLeft: 8 + depth * 12 + 18 }}
            className={cn(
              "flex w-full items-center gap-1 py-[3px] pr-2 text-left hover:bg-muted/60",
              current === p && "bg-muted text-foreground",
            )}
          >
            <FileText className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{p.split("/").pop()}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function FileBody({ owner, name, path }: { owner: string; name: string; path: string }) {
  const file = useRepoFile(owner, name, path)
  if (file.isLoading) return <p className="p-4 text-sm text-muted-foreground">Loading...</p>
  if (file.isError) return <p className="p-4 text-sm text-destructive">{(file.error as Error).message}</p>
  if (!file.data) return null
  if (file.data.binary) {
    return <p className="p-4 text-sm text-muted-foreground">Binary file ({file.data.size.toLocaleString()} bytes), not shown.</p>
  }
  const lines = file.data.text.replace(/\r\n/g, "\n").split("\n")
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop()
  const width = String(lines.length).length
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-background">
      <pre className="min-w-max py-2 font-mono text-[12px] leading-[1.55]">
        {lines.map((line, i) => (
          <div key={i} className="flex hover:bg-muted/40">
            <span
              className="sticky left-0 shrink-0 select-none bg-background pl-3 pr-4 text-right text-muted-foreground"
              style={{ width: `${width + 3}ch` }}
            >
              {i + 1}
            </span>
            <span className="pr-6">{line || " "}</span>
          </div>
        ))}
      </pre>
      {file.data.truncated && (
        <p className="border-t px-3 py-2 text-xs text-muted-foreground">
          Showing the first 400 KB of {file.data.size.toLocaleString()} bytes.
        </p>
      )}
    </div>
  )
}
