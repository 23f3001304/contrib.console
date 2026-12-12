// Agent-neutral run model. Every adapter (a transcript reader for one CLI, or
// the generic observer that only sees the terminal, git and the pipeline)
// returns these shapes, and the UI speaks only this vocabulary.

export type StepKind =
  | "prompt"
  | "message"
  | "thinking"
  | "read"
  | "edit"
  | "command"
  | "search"
  | "fetch"
  | "ask"
  | "subagent"
  | "commit"
  | "note"
  | "error"
  | "other"

export type StepSource = "transcript" | "terminal" | "git" | "pipeline"

export interface RunStep {
  id: string
  kind: StepKind
  source: StepSource
  at: string
  endAt?: string
  label: string
  detail?: string
  target?: string
  ok?: boolean
  preview?: string
  durationMs?: number
  tokensOut?: number
  added?: number
  removed?: number
  children?: RunStep[]
}

export interface RunTurn {
  prompt: RunStep | null
  steps: RunStep[]
}

export interface RunTokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface RunFile {
  path: string
  repo?: string
  reads: number
  edits: number
  added: number
  removed: number
}

export type RunDataSource = "transcript" | "observed"

export interface RunSummary {
  id: string
  title: string
  agent: string
  adapter: string
  dataSource: RunDataSource
  sourceLabel: string
  startedAt: string
  endedAt: string
  live: boolean
  // The agent stopped on a question that has no answer yet.
  waiting: boolean
  isCurrent: boolean
  // Pipeline tasks (owner__repo__N) this run worked on; empty when none.
  taskIds: string[]
  // Repos (owner/name) this run read or wrote, for runs not tied to an issue.
  repos: string[]
  prompts: number
  steps: number
  stepCounts: Partial<Record<StepKind, number>>
  filesEdited: string[]
  tokens: RunTokens | null
  errors: number
}

export interface RunDetail extends RunSummary {
  turns: RunTurn[]
  files: RunFile[]
}

export type LiveState = "working" | "waiting" | "idle"

export interface LiveRun {
  id: string | null
  state: LiveState
  lastStep: string | null
  since: string | null
  signal: "terminal" | "transcript" | "questions" | "none"
}

export interface RunEnv {
  workspaceRoot: string
  pipelineRoot: string
  reposRoot: string
  agentCommand: string
  currentSessions: Record<string, string>
}

// One adapter per data source. `detect` says whether it has anything to offer
// in this workspace; `list` returns summaries; `load` returns the full run for
// one of its own ids (null when the id is not one of its runs); `live` refines
// the generic live signal with what only this source can see.
export interface RunAdapter {
  name: string
  // The agent CLI whose own records this adapter reads, or null for one that
  // works with any agent.
  agent: string | null
  detect(env: RunEnv): Promise<boolean>
  list(env: RunEnv): Promise<RunSummary[]>
  load(env: RunEnv, id: string): Promise<RunDetail | null>
  live(env: RunEnv): Promise<Partial<LiveRun> | null>
}
