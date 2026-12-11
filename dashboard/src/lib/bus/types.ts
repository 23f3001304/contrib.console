// Shared types for the pipeline file bus.
// Both the React app and the scheduled worker rely on these shapes.

export type TaskStatus =
  | "selected"
  | "cloning"
  | "in-progress"
  | "awaiting-review"
  | "changes-requested"
  | "approved"
  | "pushed"
  | "pr-open"

export interface GitIdentity {
  name: string
  email: string
}

export type RepoSort = "stars" | "updated"

export interface Preferences {
  languages: string[] // target tech / coding languages
  topics: string[] // optional topic filters
  minStars: number // minimum stars for suggestions
  sort: RepoSort // suggestion sort order
  git: GitIdentity // identity that commits and PRs are authored as
}

export interface WorkerSchedule {
  enabled: boolean // master switch for auto-runs
  times: string[] // daily "HH:MM" start times
  intervalMinutes: number // also run every N minutes (0 = off)
  prompt: string // what the worker is told when it starts
  bypassPermissions: boolean // launch claude with permission prompts skipped
  agentCommand?: string // command to launch the agent (e.g. "claude", "agy", etc.)
  parallelism?: boolean // enable concurrent/sequential multitasking for queued issues
  planApproval?: boolean // agent writes a plan and waits for approval before editing
  maxMinutes?: number // interrupt a run after this many minutes (0 = no limit)
  interruptKey?: "esc" | "ctrl+c" // key that interrupts the configured agent CLI
  autoLaunch?: boolean // start the agent when the terminal opens
  maxParallel?: number // most task terminals at once when parallel runs are on
}

export interface ScheduleState {
  lastRun?: { at: string; slot: string; result: string }
  lastIntervalFire?: string | null
  firedDay?: Record<string, string>
}

export interface WorkerControl {
  paused: boolean
  pausedAt?: string
  stopRequestedAt?: string
  runStartedAt?: string
  runPrompt?: string
  limitHitAt?: string
}

export interface RepoRef {
  owner: string
  name: string
  url: string
}

export interface RepoSuggestion extends RepoRef {
  description: string
  language: string
  stars: number
  openIssues: number
  goodFirstIssues?: number
  reason: string // why it was suggested
}

export interface RepoDetail extends RepoRef {
  description: string
  language: string | null
  stars: number
  forks: number
  openIssues: number
  topics: string[]
  license: string | null
  homepage: string | null
  defaultBranch: string
  pushedAt: string
  readme: string // truncated README text
  goodFirstIssues: RankedIssue[] // preview of available issues
}

export interface ApprovedRepo extends RepoRef {
  approvedAt: string // ISO timestamp
}

export interface RankedIssue {
  number: number
  title: string
  url: string
  labels: string[]
  comments: number
  createdAt: string
  updatedAt: string
  score: number
  reason: string // why it is a good pick
}

export interface RepoIssues {
  repo: RepoRef
  fetchedAt: string
  issues: RankedIssue[]
}

export type IssueSort = "updated" | "created" | "comments"

export interface IssueFilters {
  labels: string[]
  unassigned: boolean
  noOpenPr: boolean
  sort: IssueSort
}

export interface RepoLabel {
  name: string
  color: string
  description: string
}

export interface RateLimit {
  core: { limit: number; remaining: number }
  search: { limit: number; remaining: number }
}

export interface QueueItem {
  taskId: string
  repo: RepoRef
  issueNumber: number
  issueTitle: string
  issueUrl: string
  selectedAt: string
  status: TaskStatus
}

export interface ReviewFileChange {
  path: string
  additions: number
  deletions: number
  summary?: string // what changed in this file and what the key code does
}

export interface CommitReview {
  taskId: string
  index: number // nth commit for this task
  branch: string
  sha: string // local commit sha
  issueRef: string // e.g. owner/repo#123
  explanation: string // plain-English summary of the change
  files: ReviewFileChange[]
  linesChanged: number
  diff: string // unified diff
  isFinal: boolean // last commit needed for the issue
  createdAt: string
  status: "pending" | "approved" | "changes-requested"
  feedback?: string // the note you left when requesting changes
}

export type ReviewDecision = "approve" | "changes"

export interface ReviewResponse {
  taskId: string
  reviewIndex: number
  decision: ReviewDecision
  comments: string
  respondedAt: string
}

export interface PullRequest {
  number: number
  title: string
  url: string
  state: string
  author: string
  body: string
  comments: number
  createdAt: string
}

export interface PullComment {
  id: number
  author: string
  body: string
  url: string
  createdAt: string
}

export interface PlanDoc {
  taskId: string
  path: string
  markdown: string
  updatedAt: string
}

export interface MessageEntry {
  taskId: string
  at: string
  text: string
}

export interface RepoMapFile {
  path: string
  role: string // what this file does
  language: string // for snippet rendering
  snippet: string // key code excerpt
}

export interface RepoMap {
  repo: RepoRef
  summary: string // what the project does
  stack: string[]
  architecture: string // how it is structured and works
  diagram: string // mermaid source for the map
  importantFiles: RepoMapFile[]
  flow: string // how data and control move
  run: string // how to run it
  test: string // how to test it
  contributionTips: string | string[] // where a contributor usually starts; newer maps write a list
  generatedAt: string
}

export type MapStatus = "requested" | "generating" | "done" | "error"

export interface MapRequest {
  repo: RepoRef
  requestedAt: string
  status: MapStatus
}

export interface RepoProfile {
  repo: RepoRef
  baseBranch: string
  branchNaming: string
  commitConvention: string
  signoff: boolean
  cla: boolean
  prTitleConvention: string
  prTemplate: string
  lintCommands: string[]
  testCommands: string[]
  codeStyle: string
  generatedAt: string
}

export interface BoardState {
  tasks: QueueItem[]
  updatedAt: string
}

// A question the worker needs the human to answer. `agent` questions are files
// the worker writes per WORKER.md; `terminal` questions are prompts the worker
// host detected on the terminal screen (a free-text question or a menu).
export type QuestionSource = "agent" | "terminal"
export type QuestionStatus = "open" | "answered" | "closed"

export interface AgentQuestion {
  id: string
  source: QuestionSource
  taskId?: string | null
  question: string
  context?: string
  options?: string[]
  kind?: "text" | "menu" | "plan"
  planPath?: string
  selectedIndex?: number
  suggestion?: string
  suggestedAnswer?: string
  freeText?: boolean
  askedAt: string
  status: QuestionStatus
  answer?: string
  answeredAt?: string
  deliveredAt?: string
  appliedAt?: string
  note?: string
}

// The local memory layer: one entry per reviewed commit, the clone's file
// graph (imports, doc links, co-change), and hybrid search over both.
export type MemoryEdgeType =
  | "imports"
  | "imported-by"
  | "links-to"
  | "linked-from"
  | "co-change"

export interface MemoryDecision {
  decision: ReviewDecision
  comments: string
  respondedAt: string
}

export interface MemoryEntry {
  id: string // <taskId>#<index>
  taskId: string
  index: number
  repo: string // owner/name
  issue: { ref: string; number: number | null; title: string | null }
  sha: string | null
  branch: string | null
  explanation: string
  files: ReviewFileChange[]
  linesChanged: number
  isFinal: boolean
  diffTruncated: boolean
  diffChars: number
  status: CommitReview["status"]
  decision: ReviewDecision | null
  comments: string
  decisions: MemoryDecision[]
  reviewedAt: string | null
  respondedAt: string | null
  recordedAt: string
  updatedAt: string
}

export interface MemoryHotFile {
  path: string
  changes: number // remembered reviews that touched it
  commits: number // commits in the scanned git history
  score: number
}

export interface MemoryGraphSummary {
  head: string
  builtAt: string
  buildMs: number
  files: number
  parsedFiles: number
  truncated: boolean
  commitsScanned: number
  importEdges: number
  linkEdges: number
  cochangeEdges: number
}

export interface MemorySemantic {
  semantic: boolean // local embeddings available
  reason: string | null // why not, when semantic is false
  model?: string | null
}

export interface MemorySnapshot extends MemorySemantic {
  repo: string
  entries: MemoryEntry[]
  stats: {
    changes: number
    approved: number
    changesRequested: number
    pending: number
    filesTouched: number
    notes: number
    indexDocs: number
    indexVectors: number
  }
  graph: MemoryGraphSummary | null
  hotFiles: MemoryHotFile[]
}

export interface MemorySearchResult {
  id: string
  kind: "change" | "file" | "note"
  ref: string
  score: number
  bm25: number
  cosine: number | null
  entry?: MemoryEntry
  file?: { path: string; role: string }
  note?: MemoryNote
}

export interface MemorySearch extends MemorySemantic {
  query: string
  results: MemorySearchResult[]
}

export interface MemoryNeighbor {
  path: string
  types: MemoryEdgeType[]
  score: number
  cochangeCount: number
}

export interface MemoryNeighbors {
  path: string
  head: string | null
  known: boolean // a graph exists for this repo
  churn: number // commits touching this file in the scanned history
  commitsScanned: number
  lines: number | null
  role: string | null // from the repo map, when the file is listed there
  lastChanged: string | null // ISO date of the last commit touching it
  uses: { path: string; kind: "import" | "link" }[]
  usedBy: { path: string; kind: "import" | "link" }[]
  together: { path: string; count: number }[] // shared commits
  neighbors: MemoryNeighbor[]
  touchedBy: {
    id: string
    issueRef: string | null
    status: CommitReview["status"]
    reviewedAt: string | null
  }[]
}

export interface MemoryRepoFiles {
  head: string | null
  files: { path: string; degree: number; churn: number }[]
  total: number
}

export interface MemorySyncResult extends MemorySemantic {
  repos: {
    repo: string
    added: number
    updated: number
    entries: number
    graph:
      | (Omit<MemoryGraphSummary, "builtAt" | "parsedFiles" | "truncated" | "commitsScanned"> & {
          head: string
        })
      | null
    index: { docs: number; vectors: number; semantic: boolean }
  }[]
}

export type MemoryGraphEdgeKind = "import" | "link" | "cochange"

export interface MemoryGraphEdge {
  from: string
  to: string
  kind: MemoryGraphEdgeKind
  weight: number // 1 for import/link; shared commit count for cochange
}

export interface MemoryIssueFile {
  path: string
  score: number // 0..1, relative to the top file
  reasons: string[]
}

export interface MemoryIssueFiles extends MemorySemantic {
  repo: string
  issue: {
    number: number
    title: string | null
    labels: string[]
    source: "cache" | "github" | "issue-list" | "queue" | "none"
    hasBody: boolean
  }
  head: string | null
  files: MemoryIssueFile[]
  edges: MemoryGraphEdge[]
}

export interface MemoryGraphNode {
  path: string
  dir: string
  lines: number | null
  degree: number
  churn: number
}

export interface MemoryGraphView {
  repo: string
  head: string | null
  totalFiles: number
  nodes: MemoryGraphNode[]
  edges: MemoryGraphEdge[]
}

export type MemoryNoteKind = "fact" | "decision" | "constraint" | "gotcha"
export type MemoryNoteScope = "repo" | { issue: number }

// A note a human or agent adds to memory; stored in notes.jsonl, indexed for
// search, written into MEMORY.md and the per-issue agent brief.
export interface MemoryNote {
  id: string
  scope: MemoryNoteScope
  kind: MemoryNoteKind
  text: string
  files: string[]
  author: "human" | "agent"
  at: string
  updatedAt: string
  deleted?: boolean
}

export interface MemoryNoteInput {
  scope: MemoryNoteScope
  kind: MemoryNoteKind
  text: string
  files: string[]
}

export type MemoryIssueState =
  | "queued"
  | "planned"
  | "in progress"
  | "in review"
  | "changes requested"
  | "done"
  | "tracked"

export interface MemoryIssueSummary {
  number: number
  title: string | null
  url: string
  state: MemoryIssueState
  queue: { status: TaskStatus; position: number | null; total: number } | null
  notes: number
  changes: number
  updatedAt: string | null
}

export interface MemoryRelated {
  kind: "change" | "note"
  id: string
  score: number
  cosine: number | null
  why: string[]
  entry?: MemoryEntry
  note?: MemoryNote
}

export interface MemoryIssueScope extends MemorySemantic {
  repo: string
  issue: {
    number: number
    title: string | null
    url: string
    labels: string[]
    source: string
    hasBody: boolean
    body: string
    state: MemoryIssueState
    queue: MemoryIssueSummary["queue"]
    taskId: string
    plan: string | null
  }
  notes: MemoryNote[]
  changes: MemoryEntry[]
  related: MemoryRelated[]
}
