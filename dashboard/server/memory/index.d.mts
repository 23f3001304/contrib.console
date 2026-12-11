import type {
  MemoryIssueScope,
  MemoryIssueSummary,
  MemoryNote,
  MemoryNoteInput,
  MemoryGraphView,
  MemoryIssueFiles,
  MemoryNeighbors,
  MemoryRepoFiles,
  MemorySearch,
  MemorySnapshot,
  MemorySyncResult,
} from "../../src/lib/bus/types"

export interface MemoryRoots {
  pipelineRoot: string
  reposRoot: string
}

export interface SemanticStatus {
  semantic: boolean
  reason: string | null
  model?: string
}

export function parseTaskId(
  taskId: string,
): { owner: string; name: string; issueNumber: number | null } | null

export function semanticStatus(roots?: MemoryRoots): SemanticStatus

export function recordReview(input: {
  pipelineRoot: string
  reposRoot: string
  taskId: string
  reviewIndex: number
}): Promise<unknown>

export function syncMemory(
  roots: MemoryRoots,
  options?: { owner?: string; name?: string; embedTimeoutMs?: number; forceGraph?: boolean },
): Promise<MemorySyncResult>

export function getMemory(roots: MemoryRoots, owner: string, name: string): Promise<MemorySnapshot>

export function searchMemory(
  roots: MemoryRoots,
  owner: string,
  name: string,
  query: string,
  options?: { k?: number; embedTimeoutMs?: number },
): Promise<MemorySearch>

export function getNeighbors(
  roots: MemoryRoots,
  owner: string,
  name: string,
  filePath: string,
  options?: { limit?: number },
): Promise<MemoryNeighbors>

export function listGraphFiles(
  roots: MemoryRoots,
  owner: string,
  name: string,
  options?: { limit?: number },
): Promise<MemoryRepoFiles>

export function buildContextBrief(
  roots: MemoryRoots,
  owner: string,
  name: string,
  options?: { files?: string[]; query?: string; k?: number; issue?: number | null; embedTimeoutMs?: number },
): Promise<string>

export function rankIssueFiles(
  roots: MemoryRoots,
  owner: string,
  name: string,
  issueNumber: number,
  options?: {
    limit?: number
    embedTimeoutMs?: number
    text?: string
    fetchIssue?: (
      owner: string,
      name: string,
      issueNumber: number,
    ) => Promise<{ title?: string; body?: string | null; labels?: unknown[] } | null>
  },
): Promise<MemoryIssueFiles>

export function graphView(
  roots: MemoryRoots,
  owner: string,
  name: string,
  options?: { limit?: number },
): Promise<MemoryGraphView>

export function listIssues(roots: MemoryRoots, owner: string, name: string): Promise<MemoryIssueSummary[]>

type IssueFetcher = (
  owner: string,
  name: string,
  issueNumber: number,
) => Promise<{ title?: string; body?: string | null; labels?: unknown[] } | null>

export function trackIssue(
  roots: MemoryRoots,
  owner: string,
  name: string,
  issueNumber: number,
  fetchIssue?: IssueFetcher,
): Promise<MemoryIssueSummary | null>

export function getIssueScope(
  roots: MemoryRoots,
  owner: string,
  name: string,
  issueNumber: number,
  options?: { fetchIssue?: IssueFetcher; embedTimeoutMs?: number },
): Promise<MemoryIssueScope>

export function listNotes(
  roots: MemoryRoots,
  owner: string,
  name: string,
  options?: { issue?: string | number },
): Promise<MemoryNote[]>

export function createNote(
  roots: MemoryRoots,
  owner: string,
  name: string,
  input: {
    scope?: MemoryNoteInput["scope"]
    kind?: string
    text?: string
    files?: string[]
    author?: "human" | "agent"
  },
): Promise<MemoryNote>

export function editNote(
  roots: MemoryRoots,
  owner: string,
  name: string,
  id: string,
  patch: { text?: string; kind?: string; files?: string[] },
): Promise<MemoryNote>

export function removeNote(roots: MemoryRoots, owner: string, name: string, id: string): Promise<MemoryNote>

export function writeIssueContext(roots: MemoryRoots, owner: string, name: string, issueNumber: number): Promise<string>
