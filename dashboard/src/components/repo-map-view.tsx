import { useMemo, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { ArrowLeft, Search } from "lucide-react"
import { cn } from "@/lib/utils"
import { fit, textWidth, useWidth } from "@/lib/text-fit"
import { useMemoryGraph, useMemoryIssueFiles, useQueue } from "@/lib/bus/hooks"
import type {
  MemoryGraphEdge,
  MemoryGraphNode,
  MemoryGraphView,
  MemoryIssueFile,
  MemoryIssueFiles,
} from "@/lib/bus/types"

type OpenFile = (path: string) => void

const fmt = (n: number) => n.toLocaleString()
const baseName = (p: string) => p.split("/").pop() ?? p

// ---------- layered layout ----------

interface LayoutNode {
  id: string
  h: number
}
interface LayoutEdge {
  from: string
  to: string
  w: number
}
interface Placed {
  x: number
  y: number
  w: number
  h: number
  layer: number
}

function layeredLayout(
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  opts: { width: number; nodeW: number; minNodeW?: number; minGapX: number; gapY: number },
) {
  const ids = nodes.map((n) => n.id).sort()
  const out = new Map<string, LayoutEdge[]>()
  const inc = new Map<string, LayoutEdge[]>()
  for (const id of ids) {
    out.set(id, [])
    inc.set(id, [])
  }
  for (const e of edges) {
    if (e.from === e.to || !out.has(e.from) || !out.has(e.to)) continue
    out.get(e.from)!.push(e)
    inc.get(e.to)!.push(e)
  }
  const sumW = (list: LayoutEdge[]) => list.reduce((s, e) => s + e.w, 0)
  const order = ids
    .slice()
    .sort((a, b) => sumW(out.get(b)!) - sumW(inc.get(b)!) - (sumW(out.get(a)!) - sumW(inc.get(a)!)) || a.localeCompare(b))
  const state = new Map<string, number>()
  const back = new Set<LayoutEdge>()
  const visit = (v: string) => {
    state.set(v, 1)
    for (const e of out.get(v)!.slice().sort((a, b) => b.w - a.w || a.to.localeCompare(b.to))) {
      const s = state.get(e.to) ?? 0
      if (s === 1) back.add(e)
      else if (s === 0) visit(e.to)
    }
    state.set(v, 2)
  }
  for (const v of order) if (!state.get(v)) visit(v)

  const connected = new Set<string>()
  for (const e of edges) {
    if (e.from !== e.to && out.has(e.from) && out.has(e.to)) {
      connected.add(e.from)
      connected.add(e.to)
    }
  }
  const layer = new Map<string, number>()
  const indeg = new Map<string, number>()
  for (const id of ids) indeg.set(id, 0)
  for (const id of ids) for (const e of out.get(id)!) if (!back.has(e)) indeg.set(e.to, indeg.get(e.to)! + 1)
  const queue = ids.filter((id) => indeg.get(id) === 0)
  for (const id of queue) layer.set(id, 0)
  while (queue.length) {
    const v = queue.shift()!
    for (const e of out.get(v)!) {
      if (back.has(e)) continue
      layer.set(e.to, Math.max(layer.get(e.to) ?? 0, layer.get(v)! + 1))
      indeg.set(e.to, indeg.get(e.to)! - 1)
      if (indeg.get(e.to) === 0) queue.push(e.to)
    }
  }
  let maxLayer = 0
  for (const id of ids) if (connected.has(id)) maxLayer = Math.max(maxLayer, layer.get(id) ?? 0)
  const isolated = ids.filter((id) => !connected.has(id))
  const minNodeW = opts.minNodeW ?? 140
  const maxCols = Math.max(1, Math.floor((opts.width + opts.minGapX) / (minNodeW + opts.minGapX)))
  const isoCols = isolated.length && connected.size ? 1 : 0
  const room = Math.max(1, maxCols - isoCols)
  if (connected.size && maxLayer + 1 > room) {
    for (const id of ids) if (connected.has(id)) layer.set(id, Math.floor(((layer.get(id) ?? 0) * room) / (maxLayer + 1)))
    maxLayer = room - 1
  }
  if (isolated.length) for (const id of isolated) layer.set(id, connected.size ? maxLayer + 1 : 0)
  const layerCount = Math.max(...ids.map((id) => layer.get(id) ?? 0), 0) + 1

  const columns: string[][] = Array.from({ length: layerCount }, () => [])
  for (const id of ids) columns[layer.get(id) ?? 0].push(id)
  const posIndex = new Map<string, number>()
  const reindex = () => columns.forEach((col) => col.forEach((id, i) => posIndex.set(id, i)))
  reindex()
  for (let sweep = 0; sweep < 8; sweep++) {
    const down = sweep % 2 === 0
    const range = down ? columns.map((_, i) => i).slice(1) : columns.map((_, i) => i).reverse().slice(1)
    for (const li of range) {
      const col = columns[li]
      const bary = new Map<string, number>()
      for (const id of col) {
        const nbrs = down
          ? inc.get(id)!.filter((e) => (layer.get(e.from) ?? 0) < li).map((e) => [posIndex.get(e.from)!, e.w] as const)
          : out.get(id)!.filter((e) => (layer.get(e.to) ?? 0) > li).map((e) => [posIndex.get(e.to)!, e.w] as const)
        const total = nbrs.reduce((s, [, w]) => s + w, 0)
        bary.set(id, total ? nbrs.reduce((s, [p, w]) => s + p * w, 0) / total : posIndex.get(id)!)
      }
      col.sort((a, b) => bary.get(a)! - bary.get(b)! || a.localeCompare(b))
      reindex()
    }
  }

  const heightOf = new Map(nodes.map((n) => [n.id, n.h]))
  const colHeights = columns.map((col) => col.reduce((s, id) => s + heightOf.get(id)!, 0) + Math.max(0, col.length - 1) * opts.gapY)
  const height = Math.max(...colHeights, 0)
  const gapX =
    layerCount > 1 ? Math.max(opts.minGapX, (opts.width - layerCount * opts.nodeW) / (layerCount - 1)) : 0
  const nodeW = layerCount > 1 ? Math.min(opts.nodeW, (opts.width - (layerCount - 1) * opts.minGapX) / layerCount) : Math.min(opts.nodeW, opts.width)
  const placed = new Map<string, Placed>()
  columns.forEach((col, li) => {
    let y = Math.round((height - colHeights[li]) / 2)
    for (const id of col) {
      const h = heightOf.get(id)!
      placed.set(id, { x: Math.round(li * (nodeW + gapX)) + 0.5, y: y + 0.5, w: Math.round(nodeW), h, layer: li })
      y += h + opts.gapY
    }
  })
  const width = layerCount * nodeW + (layerCount - 1) * gapX
  return { placed, back, width: Math.ceil(width) + 1, height: height + 1, hasIsolated: isolated.length > 0 && connected.size > 0, layerCount }
}

function portMap<E extends { from: string; to: string }>(placed: Map<string, Placed>, edges: E[]) {
  const outs = new Map<string, E[]>()
  const ins = new Map<string, E[]>()
  for (const e of edges) {
    if (!placed.has(e.from) || !placed.has(e.to)) continue
    if (!outs.has(e.from)) outs.set(e.from, [])
    if (!ins.has(e.to)) ins.set(e.to, [])
    outs.get(e.from)!.push(e)
    ins.get(e.to)!.push(e)
  }
  const cy = (id: string) => placed.get(id)!.y + placed.get(id)!.h / 2
  const y1 = new Map<E, number>()
  const y2 = new Map<E, number>()
  for (const [id, list] of outs) {
    const p = placed.get(id)!
    list.sort((a, b) => cy(a.to) - cy(b.to) || a.to.localeCompare(b.to))
    list.forEach((e, i) => y1.set(e, p.y + 4 + ((p.h - 8) * (i + 1)) / (list.length + 1)))
  }
  for (const [id, list] of ins) {
    const p = placed.get(id)!
    list.sort((a, b) => cy(a.from) - cy(b.from) || a.from.localeCompare(b.from))
    list.forEach((e, i) => y2.set(e, p.y + 4 + ((p.h - 8) * (i + 1)) / (list.length + 1)))
  }
  return (e: E) => ({ y1: y1.get(e), y2: y2.get(e) })
}

function edgePath(a: Placed, b: Placed, backEdge: boolean, ports?: { y1?: number; y2?: number }): string {
  const y1 = ports?.y1 ?? a.y + a.h / 2
  const y2 = ports?.y2 ?? b.y + b.h / 2
  if (Math.abs(b.x - a.x) < 1) {
    const x = a.x + a.w
    const bulge = 18 + Math.min(60, Math.abs(y2 - y1) * 0.25)
    return `M${x},${y1} C${x + bulge},${y1} ${x + bulge},${y2} ${x},${y2}`
  }
  if (!backEdge && b.x > a.x) {
    const x1 = a.x + a.w
    const x2 = b.x
    const dx = (x2 - x1) / 2
    return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`
  }
  const x1 = a.x
  const x2 = b.x + b.w
  const bend = 28 + Math.abs(a.layer - b.layer) * 6
  return `M${x1},${y1} C${x1 - bend},${y1} ${x2 + bend},${y2} ${x2},${y2}`
}

const strokeFor = (w: number) => Math.min(5, 1 + Math.log2(Math.max(1, w)) * 0.8)

// ---------- modules ----------

interface ModuleInfo {
  key: string
  files: MemoryGraphNode[]
  lines: number
}

function moduleOf(dir: string, keys: string[]): string {
  let best = "(root)"
  for (const k of keys) {
    if (k === "(root)") continue
    if ((dir === k || dir.startsWith(`${k}/`)) && (best === "(root)" || k.length > best.length)) best = k
  }
  return best
}

function computeModules(allNodes: MemoryGraphNode[], maxModules = 16): { keys: string[]; byFile: Map<string, string> } {
  const linked = allNodes.filter((n) => n.degree > 0)
  const nodes = linked.length >= 8 ? linked : allNodes
  const total = nodes.length || 1
  const keys = new Set<string>()
  for (const n of nodes) keys.add(n.dir === "." ? "(root)" : n.dir.split("/")[0])
  for (let guard = 0; guard < 40 && keys.size < maxModules; guard++) {
    const list = [...keys]
    const groups = new Map<string, MemoryGraphNode[]>()
    for (const n of nodes) {
      const k = moduleOf(n.dir, list)
      if (!groups.has(k)) groups.set(k, [])
      groups.get(k)!.push(n)
    }
    const candidates = [...groups.entries()]
      .filter(([k, files]) => k !== "(root)" && files.length / total > 0.08 && files.some((f) => f.dir !== k))
      .sort((a, b) => b[1].length - a[1].length)
    if (!candidates.length) break
    const [key, files] = candidates[0]
    const depth = key.split("/").length
    const childCounts = new Map<string, number>()
    for (const f of files) {
      if (f.dir === key) continue
      const child = f.dir.split("/").slice(0, depth + 1).join("/")
      childCounts.set(child, (childCounts.get(child) ?? 0) + 1)
    }
    const big = [...childCounts.entries()].filter(([, c]) => c >= 8 || c / total >= 0.03).map(([c]) => c)
    if (!big.length) break
    if (big.length === 1 && files.filter((f) => f.dir === key).length === 0) {
      keys.delete(key)
      keys.add(big[0])
      continue
    }
    for (const c of big) keys.add(c)
  }
  const list = [...keys]
  const byFile = new Map<string, string>()
  for (const n of allNodes) {
    const k = moduleOf(n.dir, list)
    if (k === "(root)" && n.dir !== "." && !keys.has("(root)")) continue
    if (k === "(root)" && n.dir !== ".") continue
    byFile.set(n.path, k)
  }
  return { keys: [...new Set(byFile.values())], byFile }
}

// ---------- shell ----------

export function RepoMapView({ owner, repo, onOpenFile }: { owner: string; repo: string; onOpenFile?: OpenFile }) {
  const [view, setView] = useState<"architecture" | "issue">("architecture")
  const graph = useMemoryGraph(owner, repo, 0)
  const navigate = useNavigate()
  const open: OpenFile =
    onOpenFile ??
    ((p) => navigate(`/repo/${owner}/${repo}?tab=files&path=${encodeURIComponent(p)}`))

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <div className="inline-flex h-7 overflow-hidden rounded-md border bg-card text-xs" role="tablist">
          {(
            [
              ["architecture", "Architecture"],
              ["issue", "Issue map"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={view === id}
              onClick={() => setView(id)}
              className={cn(
                "px-3 font-medium transition-colors first:border-r",
                view === id ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {graph.data && (
          <span className="tnum text-xs text-muted-foreground">
            {fmt(graph.data.totalFiles)} files, latest commit <span className="font-mono">{graph.data.head?.slice(0, 7) ?? "none"}</span>
          </span>
        )}
      </div>
      {graph.isLoading ? (
        <Note>Reading the file graph...</Note>
      ) : graph.isError || !graph.data ? (
        <Note>The file graph could not be read: {graph.error?.message ?? "unknown error"}</Note>
      ) : graph.data.nodes.length === 0 ? (
        <Note>No file graph yet. The worker clones the repo on its first run; the map is built from the clone.</Note>
      ) : view === "architecture" ? (
        <ArchitectureView graph={graph.data} onOpenFile={open} />
      ) : (
        <IssueMapView owner={owner} repo={repo} graph={graph.data} onOpenFile={open} />
      )}
    </div>
  )
}

function Note({ children }: { children: ReactNode }) {
  return <div className="rounded-md border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">{children}</div>
}

// ---------- architecture ----------

export function ArchitectureMap({ owner, repo, onOpenFile }: { owner: string; repo: string; onOpenFile?: OpenFile }) {
  const graph = useMemoryGraph(owner, repo, 0)
  const navigate = useNavigate()
  const open: OpenFile = onOpenFile ?? ((p) => navigate(`/repo/${owner}/${repo}?tab=files&path=${encodeURIComponent(p)}`))
  if (graph.isLoading) return <Note>Reading the file graph...</Note>
  if (!graph.data || graph.data.nodes.length === 0) return <Note>No file graph yet. The worker clones the repo on its first run.</Note>
  return <ArchitectureView graph={graph.data} onOpenFile={open} />
}

function ArchitectureView({ graph, onOpenFile }: { graph: MemoryGraphView; onOpenFile: OpenFile }) {
  const [boxRef, width] = useWidth()
  const [hover, setHover] = useState<string | null>(null)
  const [drill, setDrill] = useState<string | null>(null)

  const model = useMemo(() => {
    const { keys, byFile } = computeModules(graph.nodes)
    const modules = new Map<string, ModuleInfo>(keys.map((k) => [k, { key: k, files: [], lines: 0 }]))
    for (const n of graph.nodes) {
      const key = byFile.get(n.path)
      if (!key) continue
      const m = modules.get(key)!
      m.files.push(n)
      m.lines += n.lines ?? 0
    }
    for (const m of modules.values()) m.files.sort((a, b) => b.degree - a.degree || (b.lines ?? 0) - (a.lines ?? 0))
    const agg = new Map<string, LayoutEdge>()
    for (const e of graph.edges) {
      if (e.kind === "cochange") continue
      const a = byFile.get(e.from)
      const b = byFile.get(e.to)
      if (!a || !b || a === b) continue
      const k = `${a}\n${b}`
      const cur = agg.get(k) ?? { from: a, to: b, w: 0 }
      cur.w += e.weight
      agg.set(k, cur)
    }
    return { modules, edges: [...agg.values()], byFile }
  }, [graph])

  const active = drill ? model.modules.get(drill) : null
  const stacked = width > 0 && width < 860
  const panelW = 272
  const canvasW = stacked ? width : Math.max(360, width - panelW - 16)

  return (
    <div ref={boxRef} className={cn("flex gap-4", stacked && "flex-col")}>
      <div className="min-w-0 flex-1 overflow-hidden rounded-md border bg-card">
        <div className="flex h-8 items-center gap-2 border-b px-3 text-xs">
          {active ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setDrill(null)
                  setHover(null)
                }}
                className="flex items-center gap-1 text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="size-3.5" /> All modules
              </button>
              <span className="text-muted-foreground">/</span>
              <span className="truncate font-mono text-foreground">{active.key}</span>
            </>
          ) : (
            <span className="text-muted-foreground">
              Modules left to right by dependency: a module points at what it imports or links to. Hover to trace, click to open.
            </span>
          )}
        </div>
        <div className="overflow-x-auto p-4">
          {width > 0 &&
            (active ? (
              <ModuleFilesGraph module={active} graph={graph} width={canvasW - 34} onOpenFile={onOpenFile} hover={hover} setHover={setHover} />
            ) : (
              <ModuleGraph
                modules={model.modules}
                edges={model.edges}
                width={canvasW - 34}
                hover={hover}
                setHover={setHover}
                onDrill={(k) => {
                  setDrill(k)
                  setHover(null)
                }}
              />
            ))}
        </div>
      </div>
      <aside
        className={cn("shrink-0", stacked ? "grid grid-cols-2 items-start gap-3" : "space-y-3")}
        style={{ width: stacked ? "100%" : panelW }}
      >
        {active ? (
          <ModuleDetail module={active} edges={model.edges} modules={model.modules} focusFile={hover} onOpenFile={onOpenFile} />
        ) : (
          <ModuleDetail
            module={model.modules.get(hover ?? "") ?? null}
            edges={model.edges}
            modules={model.modules}
            focusFile={null}
            onOpenFile={onOpenFile}
          />
        )}
      </aside>
    </div>
  )
}

function ModuleGraph({
  modules,
  edges,
  width,
  hover,
  setHover,
  onDrill,
}: {
  modules: Map<string, ModuleInfo>
  edges: LayoutEdge[]
  width: number
  hover: string | null
  setHover: (k: string | null) => void
  onDrill: (k: string) => void
}) {
  const maxLines = Math.max(1, ...[...modules.values()].map((m) => m.lines))
  const linked = useMemo(() => {
    const set = new Set<string>()
    for (const e of edges) {
      set.add(e.from)
      set.add(e.to)
    }
    return set
  }, [edges])
  const isolated = [...modules.values()].filter((m) => !linked.has(m.key))
  const layout = useMemo(() => {
    const nodes = [...modules.values()]
      .filter((m) => linked.has(m.key) || linked.size === 0)
      .map((m) => ({ id: m.key, h: Math.round(32 + 34 * Math.sqrt(m.lines / maxLines)) }))
    return layeredLayout(nodes, edges, { width, nodeW: 200, minNodeW: 150, minGapX: 44, gapY: 14 })
  }, [modules, edges, width, maxLines, linked])
  const touches = (e: LayoutEdge) => hover !== null && (e.from === hover || e.to === hover)
  const ports = useMemo(() => portMap(layout.placed, edges), [layout, edges])

  return (
    <>
    <svg width={layout.width} height={layout.height} className="block overflow-visible text-foreground" role="img" aria-label="Module dependency diagram">
      <g fill="none">
        {edges
          .slice()
          .sort((a, b) => Number(touches(a)) - Number(touches(b)))
          .map((e) => {
            const a = layout.placed.get(e.from)
            const b = layout.placed.get(e.to)
            if (!a || !b) return null
            const backEdge = layout.back.has(e)
            const lit = touches(e)
            const color = !lit ? "var(--muted-foreground)" : e.from === hover ? "var(--brand)" : "var(--warning)"
            return (
              <path
                key={`${e.from}>${e.to}`}
                className="transition-[stroke,stroke-opacity] duration-150 ease-out"
                d={edgePath(a, b, backEdge, ports(e))}
                stroke={color}
                strokeOpacity={hover ? (lit ? 0.95 : 0.08) : backEdge ? 0.25 : 0.4}
                strokeWidth={strokeFor(e.w)}
                strokeDasharray={backEdge ? "3 3" : undefined}
              >
                <title>{`${e.from} -> ${e.to}: ${e.w} reference${e.w === 1 ? "" : "s"}${backEdge ? " (cycle)" : ""}`}</title>
              </path>
            )
          })}
      </g>
      {[...modules.values()].map((m) => {
        const p = layout.placed.get(m.key)
        if (!p) return null
        const lit = hover === m.key
        const dim = hover !== null && !lit && !edges.some((e) => touches(e) && (e.from === m.key || e.to === m.key))
        const label = fit(m.key, p.w - 16, 12, 500, true)
        const meta = `${fmt(m.files.length)} files, ${fmt(m.lines)} lines`
        return (
          <g
            key={m.key}
            transform={`translate(${p.x},${p.y})`}
            className="cursor-pointer transition-opacity duration-150 ease-out"
            opacity={dim ? 0.45 : 1}
            onMouseEnter={() => setHover(m.key)}
            onMouseLeave={() => setHover(null)}
            onClick={() => onDrill(m.key)}
          >
            <title>{`${m.key}\n${meta}\nClick to open its files`}</title>
            <rect width={p.w} height={p.h} rx={4} fill="var(--card)" stroke={lit ? "var(--brand)" : "var(--border)"} strokeWidth={1} />
            <rect x={0.5} y={p.h - 4} width={Math.max(2, (p.w - 1) * (m.lines / maxLines))} height={3} fill="var(--muted-foreground)" fillOpacity={0.25} />
            <text x={8} y={16} fontSize={12} fontWeight={500} fill="currentColor">
              {label}
            </text>
            {p.h >= 40 && (
              <text x={8} y={31} fontSize={11} fill="var(--muted-foreground)" className="tnum">
                {fit(meta, p.w - 16, 11)}
              </text>
            )}
          </g>
        )
      })}
    </svg>
    {isolated.length > 0 && linked.size > 0 && (
      <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t pt-3 text-2xs text-muted-foreground">
        <span className="mr-1">No cross-module references:</span>
        {isolated.map((m) => (
          <button
            key={m.key}
            type="button"
            onClick={() => onDrill(m.key)}
            onMouseEnter={() => setHover(m.key)}
            onMouseLeave={() => setHover(null)}
            className="rounded border bg-card px-1.5 py-0.5 font-mono text-foreground transition-colors hover:border-brand"
            title={`${m.files.length} files, ${m.lines} lines`}
          >
            {m.key}
          </button>
        ))}
      </div>
    )}
    </>
  )
}

function ModuleFilesGraph({
  module,
  graph,
  width,
  onOpenFile,
  hover,
  setHover,
}: {
  module: ModuleInfo
  graph: MemoryGraphView
  width: number
  onOpenFile: OpenFile
  hover: string | null
  setHover: (k: string | null) => void
}) {
  const files = useMemo(() => module.files.slice(0, 48), [module])
  const set = useMemo(() => new Set(files.map((f) => f.path)), [files])
  const edges = useMemo(() => {
    const out: LayoutEdge[] = []
    for (const e of graph.edges) if (e.kind !== "cochange" && set.has(e.from) && set.has(e.to)) out.push({ from: e.from, to: e.to, w: e.weight })
    return out
  }, [graph, set])
  const layout = useMemo(
    () => layeredLayout(files.map((f) => ({ id: f.path, h: 24 })), edges, { width, nodeW: 220, minNodeW: 170, minGapX: 40, gapY: 6 }),
    [files, edges, width],
  )
  const touches = (e: LayoutEdge) => hover !== null && (e.from === hover || e.to === hover)
  const prefix = module.key === "(root)" ? "" : `${module.key}/`
  const ports = useMemo(() => portMap(layout.placed, edges), [layout, edges])
  return (
    <div className="space-y-2">
      {module.files.length > files.length && (
        <p className="text-xs text-muted-foreground">
          Showing the {files.length} most connected of {fmt(module.files.length)} files.
        </p>
      )}
      <svg width={layout.width} height={layout.height} className="block overflow-visible text-foreground" role="img" aria-label={`Files in ${module.key}`}>
        <g fill="none">
          {edges.map((e) => {
            const a = layout.placed.get(e.from)
            const b = layout.placed.get(e.to)
            if (!a || !b) return null
            const lit = touches(e)
            return (
              <path
                key={`${e.from}>${e.to}`}
                className="transition-[stroke,stroke-opacity] duration-150 ease-out"
                d={edgePath(a, b, layout.back.has(e), ports(e))}
                stroke={lit ? (e.from === hover ? "var(--brand)" : "var(--warning)") : "var(--muted-foreground)"}
                strokeOpacity={hover ? (lit ? 0.95 : 0.08) : 0.4}
                strokeWidth={1}
                strokeDasharray={layout.back.has(e) ? "3 3" : undefined}
              />
            )
          })}
        </g>
        {files.map((f) => {
          const p = layout.placed.get(f.path)
          if (!p) return null
          const rel = f.path.startsWith(prefix) ? f.path.slice(prefix.length) : f.path
          return (
            <g
              key={f.path}
              transform={`translate(${p.x},${p.y})`}
              className="cursor-pointer"
              onMouseEnter={() => setHover(f.path)}
              onMouseLeave={() => setHover(null)}
              onClick={() => onOpenFile(f.path)}
            >
              <title>{`${f.path}\n${f.lines ?? "?"} lines, ${f.degree} connections\nClick to open`}</title>
              <rect width={p.w} height={p.h} rx={3} fill="var(--card)" stroke={hover === f.path ? "var(--brand)" : "var(--border)"} />
              <text x={8} y={16} fontSize={11} fill="currentColor" className="font-mono">
                {fit(rel, p.w - 16, 11, 400, true, true)}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

function ModuleDetail({
  module,
  edges,
  modules,
  focusFile,
  onOpenFile,
}: {
  module: ModuleInfo | null
  edges: LayoutEdge[]
  modules: Map<string, ModuleInfo>
  focusFile: string | null
  onOpenFile: OpenFile
}) {
  if (!module) {
    const list = [...modules.values()].sort((a, b) => b.lines - a.lines)
    return (
      <Panel title="Modules" count={list.length}>
        <ul className="py-1">
          {list.map((m) => (
            <li key={m.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 px-3 py-0.5 text-xs">
              <span className="truncate font-mono" title={m.key}>{m.key}</span>
              <span className="tnum text-muted-foreground">{fmt(m.lines)}</span>
            </li>
          ))}
        </ul>
        <p className="border-t px-3 py-1.5 text-2xs text-muted-foreground">Lines per module. Directories holding linked files are split until no module holds more than about a twelfth of them.</p>
      </Panel>
    )
  }
  const outs = edges.filter((e) => e.from === module.key).sort((a, b) => b.w - a.w)
  const ins = edges.filter((e) => e.to === module.key).sort((a, b) => b.w - a.w)
  return (
    <>
      <Panel title={module.key} mono>
        <div className="tnum grid grid-cols-2 gap-px bg-border text-xs">
          <Cell label="files" value={fmt(module.files.length)} />
          <Cell label="lines" value={fmt(module.lines)} />
        </div>
        <EdgeList title="Depends on" color="var(--brand)" items={outs.map((e) => [e.to, e.w])} />
        <EdgeList title="Used by" color="var(--warning)" items={ins.map((e) => [e.from, e.w])} />
      </Panel>
      <Panel title="Top files" count={module.files.length}>
        <ul className="py-1">
          {module.files.slice(0, 12).map((f) => (
            <li key={f.path}>
              <button
                type="button"
                onClick={() => onOpenFile(f.path)}
                className={cn(
                  "grid w-full grid-cols-[minmax(0,1fr)_auto] gap-2 px-3 py-0.5 text-left text-xs hover:bg-muted",
                  focusFile === f.path && "bg-muted",
                )}
                title={f.path}
              >
                <span className="truncate font-mono">{baseName(f.path)}</span>
                <span className="tnum text-muted-foreground">{f.degree} connections</span>
              </button>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  )
}

function EdgeList({ title, color, items }: { title: string; color: string; items: (readonly [string, number])[] }) {
  return (
    <div className="border-t px-3 py-2">
      <div className="mb-1 flex items-center gap-1.5 text-2xs text-muted-foreground">
        <span className="h-0.5 w-3" style={{ background: color }} /> {title}
      </div>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">None</p>
      ) : (
        <ul className="space-y-0.5">
          {items.slice(0, 6).map(([k, w]) => (
            <li key={k} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 text-xs">
              <span className="truncate font-mono" title={k}>{k}</span>
              <span className="tnum text-muted-foreground">{w}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Panel({ title, count, mono, children }: { title: string; count?: number; mono?: boolean; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-md border bg-card">
      <header className="flex h-8 items-center gap-2 border-b px-3">
        <h3 className={cn("min-w-0 truncate text-xs font-semibold", mono && "font-mono")} title={title}>{title}</h3>
        {count !== undefined && <span className="tnum ml-auto text-2xs text-muted-foreground">{count}</span>}
      </header>
      {children}
    </section>
  )
}

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-card px-3 py-1.5">
      <div className="text-sm font-medium text-foreground">{value}</div>
      <div className="text-2xs text-muted-foreground">{label}</div>
    </div>
  )
}

// ---------- issue map ----------

interface TreeDir {
  name: string
  path: string
  value: number
  dirs: Map<string, TreeDir>
  files: { path: string; value: number }[]
}

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

function buildDirTree(nodes: Pick<MemoryGraphNode, "path" | "lines">[]): TreeDir {
  const root: TreeDir = { name: "", path: "", value: 0, dirs: new Map(), files: [] }
  for (const n of nodes) {
    const v = Math.max(1, n.lines ?? 1)
    const parts = n.path.split("/")
    let d = root
    d.value += v
    for (let i = 0; i < parts.length - 1; i++) {
      let next = d.dirs.get(parts[i])
      if (!next) {
        next = { name: parts[i], path: parts.slice(0, i + 1).join("/"), value: 0, dirs: new Map(), files: [] }
        d.dirs.set(parts[i], next)
      }
      next.value += v
      d = next
    }
    d.files.push({ path: n.path, value: v })
  }
  return root
}

function collapseChains(dir: TreeDir): TreeDir {
  const dirs = new Map<string, TreeDir>()
  for (const [key, d] of dir.dirs) {
    let end = d
    let name = d.name
    while (end.files.length === 0 && end.dirs.size === 1) {
      end = [...end.dirs.values()][0]
      name = `${name}/${end.name}`
    }
    dirs.set(key, { ...collapseChains(end), name })
  }
  return { ...dir, dirs }
}

function floorDirs(dir: TreeDir, floor: number): TreeDir {
  const dirs = new Map([...dir.dirs].map(([k, d]) => [k, floorDirs(d, floor)]))
  const sum = [...dirs.values()].reduce((s, d) => s + d.value, 0) + dir.files.reduce((s, f) => s + f.value, 0)
  return { ...dir, dirs, value: Math.max(sum, floor) }
}

// Only the ranked files, nested by folder. Size floors keep every file big
// enough to click and badge, and every folder big enough to show its name.
function buildRankedTree(nodes: MemoryGraphNode[], ranked: MemoryIssueFile[]): TreeDir {
  const lines = new Map(nodes.map((n) => [n.path, n.lines]))
  const raw = ranked.map((f) => ({ path: f.path, lines: Math.max(1, lines.get(f.path) ?? 1) }))
  const total = raw.reduce((s, f) => s + f.lines, 0)
  const tree = collapseChains(buildDirTree(raw.map((f) => ({ path: f.path, lines: Math.max(f.lines, total / 100) }))))
  if (tree.files.length && tree.dirs.size) {
    const value = tree.files.reduce((sum, f) => sum + f.value, 0)
    tree.dirs.set("", { name: "repo root", path: "", value, dirs: new Map(), files: tree.files })
    tree.files = []
  }
  return floorDirs(tree, total * 0.08)
}

const namedBox = (w: number, h: number) => w >= 56 && h >= 32

// Few boxes, so try a handful of box shapes and keep the one where the most
// folder and file names fit in full.
function layoutRanked(tree: TreeDir, rect: Rect): TreemapCell[] {
  let best: TreemapCell[] = []
  let bestScore = -1
  for (const stretch of [1, 1.3, 1.6, 2, 2.5]) {
    const cells = layoutTreemap(tree, rect, stretch)
    let score = 0
    for (const c of cells) {
      const w = c.rect.w - 9
      if (c.kind === "dir" && c.header) score += textWidth(c.label, 10, 600) <= w ? 3 : 1
      if (c.kind === "file" && namedBox(c.rect.w - 1, c.rect.h - 1)) score += textWidth(c.label, 10) <= w ? 2 : 1
    }
    if (score > bestScore) {
      best = cells
      bestScore = score
    }
  }
  return best
}

function fitPath(label: string, maxPx: number, size: number, weight: number): string {
  const parts = label.split("/")
  for (let i = 0; i < parts.length; i++) {
    const candidate = i === 0 ? label : `\u2026/${parts.slice(i).join("/")}`
    if (textWidth(candidate, size, weight) <= maxPx) return candidate
  }
  return fit(parts[parts.length - 1], maxPx, size, weight)
}

function squarify<T>(items: { item: T; value: number }[], rect: Rect): { item: T; rect: Rect }[] {
  const out: { item: T; rect: Rect }[] = []
  const list = items.filter((i) => i.value > 0).sort((a, b) => b.value - a.value)
  const total = list.reduce((s, i) => s + i.value, 0)
  if (!total || rect.w <= 0 || rect.h <= 0) return out
  const scale = (rect.w * rect.h) / total
  let { x, y, w, h } = rect
  let row: { item: T; value: number }[] = []
  const worst = (r: typeof row, side: number) => {
    const areas = r.map((i) => i.value * scale)
    const s = areas.reduce((a, b) => a + b, 0)
    const max = Math.max(...areas)
    const min = Math.min(...areas)
    return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min))
  }
  const layoutRow = (r: typeof row) => {
    const s = r.reduce((a, i) => a + i.value * scale, 0)
    if (w >= h) {
      const rw = s / h
      let yy = y
      for (const i of r) {
        const ih = (i.value * scale) / rw
        out.push({ item: i.item, rect: { x, y: yy, w: rw, h: ih } })
        yy += ih
      }
      x += rw
      w -= rw
    } else {
      const rh = s / w
      let xx = x
      for (const i of r) {
        const iw = (i.value * scale) / rh
        out.push({ item: i.item, rect: { x: xx, y, w: iw, h: rh } })
        xx += iw
      }
      y += rh
      h -= rh
    }
  }
  for (const i of list) {
    const side = Math.min(w, h)
    if (!row.length || worst([...row, i], side) <= worst(row, side)) row.push(i)
    else {
      layoutRow(row)
      row = [i]
    }
  }
  if (row.length) layoutRow(row)
  return out
}

interface TreemapCell {
  kind: "dir" | "file"
  path: string
  label: string
  depth: number
  rect: Rect
  header: boolean
}

// stretch > 1 favours boxes wider than tall, so horizontal labels fit.
function layoutTreemap(root: TreeDir, rect: Rect, stretch = 1): TreemapCell[] {
  const cells: TreemapCell[] = []
  const place = <T,>(items: { item: T; value: number }[], r: Rect) =>
    stretch === 1
      ? squarify(items, r)
      : squarify(items, { ...r, x: r.x / stretch, w: r.w / stretch }).map(({ item, rect: q }) => ({
          item,
          rect: { ...q, x: q.x * stretch, w: q.w * stretch },
        }))
  const walk = (dir: TreeDir, r: Rect, depth: number) => {
    const header = depth > 0 && r.h > 34 && r.w > 48
    const inner: Rect =
      depth === 0 ? r : { x: r.x + 1, y: r.y + (header ? 15 : 1), w: r.w - 2, h: r.h - (header ? 16 : 2) }
    if (depth > 0) cells.push({ kind: "dir", path: dir.path, label: dir.name, depth, rect: r, header })
    if (inner.w < 2 || inner.h < 2) return
    const items: { item: TreeDir | { path: string; value: number }; value: number }[] = [
      ...[...dir.dirs.values()].map((d) => ({ item: d as TreeDir | { path: string; value: number }, value: d.value })),
      ...dir.files.map((f) => ({ item: f as TreeDir | { path: string; value: number }, value: f.value })),
    ]
    for (const { item, rect: rr } of place(items, inner)) {
      if ("dirs" in item) walk(item, rr, depth + 1)
      else cells.push({ kind: "file", path: item.path, label: baseName(item.path), depth: depth + 1, rect: rr, header: false })
    }
  }
  walk(root, rect, 0)
  return cells
}

function IssueMapView({
  owner,
  repo,
  graph,
  onOpenFile,
}: {
  owner: string
  repo: string
  graph: MemoryGraphView
  onOpenFile: OpenFile
}) {
  const queue = useQueue()
  const queued = (queue.data ?? []).find((q) => q.repo.owner === owner && q.repo.name === repo)
  const [draft, setDraft] = useState<string | null>(null)
  const [submitted, setSubmitted] = useState<number | null>(null)
  const issue = submitted ?? queued?.issueNumber ?? undefined
  const value = draft ?? (issue ? String(issue) : "")

  const submit = () => {
    const n = Number(value.trim().replace(/^#/, ""))
    if (Number.isInteger(n) && n > 0) setSubmitted(n)
  }

  return (
    <div className="space-y-3">
      <form
        className="flex h-7 w-fit items-center gap-1.5 rounded-md border bg-card px-2 focus-within:border-ring"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <Search className="size-3.5 text-muted-foreground" />
        <span className="text-xs text-muted-foreground">Issue #</span>
        <input
          value={value}
          onChange={(e) => setDraft(e.target.value)}
          inputMode="numeric"
          placeholder="number"
          className="tnum h-full w-20 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
          aria-label="Issue number"
        />
        <button type="submit" className="text-xs font-medium text-brand hover:underline">
          Locate
        </button>
      </form>
      {!issue ? (
        <Note>Enter an issue number to light up the files most likely involved.</Note>
      ) : (
        <IssueFiles owner={owner} repo={repo} issue={issue} graph={graph} onOpenFile={onOpenFile} showSummary rankedOnly />
      )}
    </div>
  )
}

// Likely files for one issue: treemap of only the ranked files by folder,
// the ranked list with reasons, and the edges among the ranked files.
export function IssueFileMap({
  owner,
  repo,
  issue,
  onOpenFile,
  selected,
}: {
  owner: string
  repo: string
  issue: number
  onOpenFile?: OpenFile
  selected?: string | null
}) {
  const graph = useMemoryGraph(owner, repo, 0)
  const navigate = useNavigate()
  const open: OpenFile = onOpenFile ?? ((p) => navigate(`/repo/${owner}/${repo}?tab=files&path=${encodeURIComponent(p)}`))
  if (graph.isLoading) return <Note>Reading the file graph...</Note>
  if (!graph.data || graph.data.nodes.length === 0) return <Note>No file graph yet. The worker clones the repo on its first run.</Note>
  return <IssueFiles owner={owner} repo={repo} issue={issue} graph={graph.data} onOpenFile={open} selected={selected} rankedOnly />
}

function IssueFiles({
  owner,
  repo,
  issue,
  graph,
  onOpenFile,
  showSummary,
  selected,
  rankedOnly,
}: {
  owner: string
  repo: string
  issue: number
  graph: MemoryGraphView
  onOpenFile: OpenFile
  showSummary?: boolean
  selected?: string | null
  rankedOnly?: boolean
}) {
  const ranked = useMemoryIssueFiles(owner, repo, issue)
  const [hoverFocus, setFocus] = useState<string | null>(null)
  const focus = hoverFocus ?? selected ?? null
  const [boxRef, width] = useWidth()
  const stacked = width > 0 && width < 820
  const listW = stacked ? width : 340
  const mapW = stacked ? width : Math.max(320, width - listW - 16)
  const mapH = stacked ? 340 : 420

  return (
    <div ref={boxRef} className="space-y-3">
      {showSummary && ranked.data && <IssueSummary data={ranked.data} />}
      {ranked.isLoading ? (
        <Note>Ranking files for #{issue}...</Note>
      ) : ranked.isError || !ranked.data ? (
        <Note>Could not rank files: {ranked.error?.message ?? "unknown error"}</Note>
      ) : rankedOnly && ranked.data.files.length === 0 ? (
        <Note>No likely files found for #{issue}. The issue may have too little text to match.</Note>
      ) : (
        <>
          <div className={cn("flex gap-4", stacked && "flex-col")}>
            <div className="min-w-0 flex-1 overflow-hidden rounded-md border bg-card">
              <div className="flex h-8 items-center gap-3 border-b px-3 text-2xs text-muted-foreground">
                <span className="truncate">{rankedOnly ? "Likely files by folder, area by lines" : "Repo by directory, area by lines"}</span>
                <span className="ml-auto flex shrink-0 items-center gap-1.5">
                  low
                  {[0.25, 0.5, 0.75, 1].map((v) => (
                    <span key={v} className="h-2.5 w-4" style={{ background: "var(--brand)", opacity: 0.2 + 0.8 * v }} />
                  ))}
                  high relevance
                </span>
              </div>
              {width > 0 && (
                <Treemap
                  key={`${issue}`}
                  graph={graph}
                  ranked={ranked.data.files}
                  width={mapW - 2}
                  height={mapH}
                  focus={focus}
                  setFocus={setFocus}
                  onOpenFile={onOpenFile}
                  rankedOnly={rankedOnly}
                />
              )}
            </div>
            <RankedList
              files={ranked.data.files}
              focus={focus}
              setFocus={setFocus}
              onOpenFile={onOpenFile}
              width={listW}
              maxHeight={stacked ? 320 : mapH + 32}
            />
          </div>
          <RankedGraph data={ranked.data} width={Math.max(320, width)} focus={focus} setFocus={setFocus} onOpenFile={onOpenFile} />
        </>
      )}
    </div>
  )
}

function IssueSummary({ data }: { data: MemoryIssueFiles }) {
  const source = {
    cache: "cached issue",
    github: "GitHub",
    "issue-list": "issue list (title only)",
    queue: "queue (title only)",
    none: "no issue text",
  }[data.issue.source]
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 text-xs">
      <span className="min-w-0 truncate text-foreground" title={data.issue.title ?? ""}>
        {data.issue.title ?? "Issue text not found"}
      </span>
      <span className="shrink-0 text-muted-foreground">from {source}</span>
      <span
        className={cn("shrink-0 rounded px-1.5 text-2xs leading-5", data.semantic ? "bg-brand/10 text-brand" : "bg-muted text-muted-foreground")}
        title={data.semantic ? "Keyword and local embedding match, boosted by the file graph" : `Keyword only: ${data.reason ?? ""}`}
      >
        {data.semantic ? "Semantic" : "Keyword"}
      </span>
    </div>
  )
}

function Treemap({
  graph,
  ranked,
  width,
  height,
  focus,
  setFocus,
  onOpenFile,
  rankedOnly,
}: {
  graph: MemoryGraphView
  ranked: MemoryIssueFile[]
  width: number
  height: number
  focus: string | null
  setFocus: (p: string | null) => void
  onOpenFile: OpenFile
  rankedOnly?: boolean
}) {
  const cells = useMemo(
    () =>
      rankedOnly
        ? layoutRanked(buildRankedTree(graph.nodes, ranked), { x: 0, y: 0, w: width, h: height })
        : layoutTreemap(buildDirTree(graph.nodes), { x: 0, y: 0, w: width, h: height }),
    [graph, ranked, rankedOnly, width, height],
  )
  const score = useMemo(() => new Map(ranked.map((f, i) => [f.path, { score: f.score, rank: i + 1 }])), [ranked])
  const litDirs = useMemo(() => {
    const s = new Set<string>()
    for (const f of ranked) {
      const parts = f.path.split("/")
      for (let i = 1; i < parts.length; i++) s.add(parts.slice(0, i).join("/"))
    }
    return s
  }, [ranked])
  const snap = (v: number) => Math.round(v) + 0.5
  return (
    <svg
      width={width}
      height={height}
      className="block text-foreground"
      role="img"
      aria-label={rankedOnly ? "Treemap of likely files by folder" : "Treemap of repository files"}
    >
      {cells.map((c) => {
        const x = snap(c.rect.x)
        const y = snap(c.rect.y)
        const w = Math.max(0, Math.round(c.rect.w) - 1)
        const h = Math.max(0, Math.round(c.rect.h) - 1)
        if (c.kind === "dir") {
          const lit = litDirs.has(c.path) || (!!rankedOnly && c.path === "")
          return (
            <g key={`d:${c.path}`}>
              {rankedOnly && <title>{c.path || c.label}</title>}
              <rect x={x} y={y} width={w} height={h} fill="none" stroke="var(--border)" strokeWidth={1} />
              {c.header && (
                <text x={x + 4} y={y + 11} fontSize={10} fill={lit ? "var(--foreground)" : "var(--muted-foreground)"} fontWeight={lit ? 600 : 400}>
                  {rankedOnly ? fitPath(c.label, w - 8, 10, lit ? 600 : 400) : fit(c.label, w - 8, 10, lit ? 600 : 400)}
                </text>
              )}
            </g>
          )
        }
        const hit = score.get(c.path)
        const isFocus = focus === c.path
        if (w < 1 || h < 1) return null
        const named = !!rankedOnly && namedBox(w, h)
        return (
          <g
            key={`f:${c.path}`}
            className={hit ? "cursor-pointer animate-in fade-in fill-mode-backwards duration-300 ease-out motion-reduce:animate-none" : undefined}
            style={hit ? { animationDelay: `${120 + hit.rank * 45}ms` } : undefined}
            onMouseEnter={hit ? () => setFocus(c.path) : undefined}
            onMouseLeave={hit ? () => setFocus(null) : undefined}
            onClick={() => onOpenFile(c.path)}
          >
            <title>{`${c.path}${hit ? `\n#${hit.rank}, score ${hit.score.toFixed(2)}` : ""}`}</title>
            <rect
              x={x}
              y={y}
              width={w}
              height={h}
              fill={hit ? "var(--brand)" : "var(--muted)"}
              fillOpacity={hit ? 0.2 + 0.8 * hit.score : 1}
              stroke={isFocus ? "var(--foreground)" : "none"}
              strokeWidth={isFocus ? 1 : 0}
            />
            {hit && w >= 16 && h >= 13 && (
              <text
                x={x + w / 2}
                y={y + h / 2 + (named ? -3 : 3.5)}
                fontSize={10}
                fontWeight={600}
                textAnchor="middle"
                className="tnum"
                fill={hit.score >= 0.55 ? "var(--primary-foreground)" : "var(--foreground)"}
              >
                {hit.rank}
              </text>
            )}
            {hit && named && (
              <text
                x={x + w / 2}
                y={y + h / 2 + 10}
                fontSize={10}
                textAnchor="middle"
                fill={hit.score >= 0.55 ? "var(--primary-foreground)" : "var(--foreground)"}
              >
                {fit(c.label, w - 8, 10)}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

function RankedList({
  files,
  focus,
  setFocus,
  onOpenFile,
  width,
  maxHeight,
}: {
  files: MemoryIssueFile[]
  focus: string | null
  setFocus: (p: string | null) => void
  onOpenFile: OpenFile
  width: number
  maxHeight: number
}) {
  return (
    <section className="shrink-0 overflow-hidden rounded-md border bg-card" style={{ width }}>
      <header className="flex h-8 items-center border-b px-3">
        <h3 className="text-xs font-semibold">Likely files</h3>
        <span className="tnum ml-auto text-2xs text-muted-foreground">{files.length}</span>
      </header>
      {files.length === 0 ? (
        <p className="px-3 py-6 text-center text-xs text-muted-foreground">No candidates. Try an issue with more text.</p>
      ) : (
        <ol className="overflow-auto" style={{ maxHeight: maxHeight - 32 }}>
          {files.map((f, i) => {
            const dir = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/") + 1) : ""
            return (
              <li
                key={f.path}
                className="border-b animate-in fade-in slide-in-from-bottom-1 fill-mode-backwards duration-200 ease-out last:border-b-0 motion-reduce:animate-none"
                style={{ animationDelay: `${Math.min(i, 8) * 20}ms` }}
              >
                <button
                  type="button"
                  onClick={() => onOpenFile(f.path)}
                  onMouseEnter={() => setFocus(f.path)}
                  onMouseLeave={() => setFocus(null)}
                  className={cn("block w-full px-3 py-1.5 text-left hover:bg-muted", focus === f.path && "bg-muted")}
                  title={`${f.path}\n${f.reasons.join("\n")}`}
                >
                  <span className="flex items-baseline gap-2">
                    <span className="tnum w-4 shrink-0 text-right text-2xs text-muted-foreground">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">
                      <span className="text-muted-foreground">{dir}</span>
                      <span className="text-foreground">{baseName(f.path)}</span>
                    </span>
                    <span className="tnum shrink-0 text-2xs text-muted-foreground">{f.score.toFixed(2)}</span>
                  </span>
                  <span className="mt-1 ml-6 block h-0.5 rounded bg-muted">
                    <span className="block h-full rounded bg-brand" style={{ width: `${Math.round(f.score * 100)}%` }} />
                  </span>
                  <span className="mt-1 ml-6 block truncate text-2xs text-muted-foreground">{f.reasons.slice(0, 2).join("; ")}</span>
                </button>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}

const EDGE_STYLE: Record<MemoryGraphEdge["kind"], { dash?: string; label: string }> = {
  import: { label: "import" },
  link: { dash: "1 3", label: "doc link" },
  cochange: { dash: "5 3", label: "changed together" },
}

function RankedGraph({
  data,
  width,
  focus,
  setFocus,
  onOpenFile,
}: {
  data: MemoryIssueFiles
  width: number
  focus: string | null
  setFocus: (p: string | null) => void
  onOpenFile: OpenFile
}) {
  const scoreOf = useMemo(() => new Map(data.files.map((f, i) => [f.path, { s: f.score, rank: i + 1 }])), [data])
  const layout = useMemo(
    () =>
      layeredLayout(
        data.files.map((f) => ({ id: f.path, h: 22 })),
        data.edges.filter((e) => e.kind !== "cochange").map((e) => ({ from: e.from, to: e.to, w: e.weight })),
        { width: width - 34, nodeW: 230, minNodeW: 180, minGapX: 40, gapY: 6 },
      ),
    [data, width],
  )
  const ports = useMemo(() => portMap(layout.placed, data.edges), [layout, data])
  if (!data.files.length) return null
  return (
    <section className="overflow-hidden rounded-md border bg-card">
      <header className="flex h-8 items-center gap-4 border-b px-3 text-2xs text-muted-foreground">
        <h3 className="text-xs font-semibold text-foreground">How the likely files connect</h3>
        <span className="tnum">{data.edges.length} connections</span>
        <span className="ml-auto flex items-center gap-3">
          {(Object.keys(EDGE_STYLE) as MemoryGraphEdge["kind"][]).map((k) => (
            <span key={k} className="flex items-center gap-1.5">
              <svg width={18} height={6} aria-hidden>
                <line x1={0} y1={3} x2={18} y2={3} stroke="var(--muted-foreground)" strokeWidth={1.5} strokeDasharray={EDGE_STYLE[k].dash} />
              </svg>
              {EDGE_STYLE[k].label}
            </span>
          ))}
        </span>
      </header>
      <div className="overflow-x-auto p-4">
        <svg width={layout.width} height={layout.height} className="block overflow-visible text-foreground" role="img" aria-label="Edges among likely files">
          <g fill="none">
            {data.edges.map((e) => {
              const a = layout.placed.get(e.from)
              const b = layout.placed.get(e.to)
              if (!a || !b) return null
              const lit = focus !== null && (e.from === focus || e.to === focus)
              const forward = b.x > a.x
              return (
                <path
                  key={`${e.kind}:${e.from}>${e.to}`}
                  className="transition-[stroke,stroke-opacity] duration-150 ease-out"
                  d={edgePath(a, b, !forward, ports(e))}
                  stroke={lit ? "var(--brand)" : "var(--muted-foreground)"}
                  strokeOpacity={focus ? (lit ? 0.95 : 0.12) : 0.5}
                  strokeWidth={e.kind === "cochange" ? Math.min(3, 0.75 + e.weight * 0.35) : 1}
                  strokeDasharray={EDGE_STYLE[e.kind].dash}
                >
                  <title>{`${e.from} -> ${e.to} (${EDGE_STYLE[e.kind].label}${e.kind === "cochange" ? `, ${e.weight} commits` : ""})`}</title>
                </path>
              )
            })}
          </g>
          {data.files.map((f) => {
            const p = layout.placed.get(f.path)
            const info = scoreOf.get(f.path)
            if (!p || !info) return null
            const isFocus = focus === f.path
            return (
              <g
                key={f.path}
                transform={`translate(${p.x},${p.y})`}
                className="cursor-pointer"
                onMouseEnter={() => setFocus(f.path)}
                onMouseLeave={() => setFocus(null)}
                onClick={() => onOpenFile(f.path)}
              >
                <title>{`${f.path}\n#${info.rank}, score ${info.s.toFixed(2)}`}</title>
                <rect width={p.w} height={p.h} rx={3} fill="var(--card)" stroke={isFocus ? "var(--brand)" : "var(--border)"} />
                <rect x={0.5} y={0.5} width={18} height={p.h - 1} rx={2.5} fill="var(--brand)" fillOpacity={0.2 + 0.8 * info.s} />
                <text x={9.5} y={15} fontSize={10} fontWeight={600} textAnchor="middle" className="tnum" fill={info.s >= 0.55 ? "var(--primary-foreground)" : "var(--foreground)"}>
                  {info.rank}
                </text>
                <text x={25} y={15} fontSize={11} className="font-mono" fill="currentColor">
                  {fit(f.path, p.w - 32, 11, 400, true, true)}
                </text>
              </g>
            )
          })}
        </svg>
      </div>
    </section>
  )
}
