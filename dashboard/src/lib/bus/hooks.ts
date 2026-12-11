import { useMemo } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { getLiveRun, getRun, getRuns, type LiveRun, type WorkerStatus } from "./client"
import {
  addRepo,
  getIssues,
  getLabels,
  getPreferences,
  getQueue,
  getRateLimit,
  getRepoCloned,
  getRepoDetail,
  getRepoMap,
  getRepos,
  postQueue,
  removeQueue,
  updateQueueStatus,
  reorderQueue,
  getReviews,
  getWorkerStatus,
  getMessages,
  putPreferences,
  putRepos,
  requestRepoMap,
  respondReview,
  getSchedule,
  putSchedule,
  runScheduleNow,
  getPulls,
  getUsageStats,
  getUsageHistory,
  getWorkerSessionUsage,
  getPullComments,
  openPullRequest,
  sendCommentToWorker,
  getQuestions,
  answerQuestion,
  dismissQuestion,
  getRepoFiles,
  getRepoFile,
  getSetup,
  initSetup,
  getMemory,
  searchMemory,
  getMemoryNeighbors,
  getMemoryFiles,
  syncMemory,
  getMemoryIssueFiles,
  getMemoryGraph,
  getWorkerControl,
  workerAction,
  getPlan,
  getScheduleState,
  createTerminal,
  terminalAction,
  getMemoryIssues,
  getMemoryIssue,
  trackMemoryIssue,
  getMemoryNotes,
  addMemoryNote,
  updateMemoryNote,
  deleteMemoryNote,
  writeMemoryIssueContext,
} from "./client"
import type { AddRepoInput, EnqueueInput } from "./client"
import type {
  ApprovedRepo,
  IssueFilters,
  Preferences,
  WorkerSchedule,
} from "./types"

export function usePreferences() {
  return useQuery({
    queryKey: ["preferences"],
    queryFn: getPreferences,
  })
}

export function useUpdatePreferences() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (next: Preferences) => putPreferences(next),
    onSuccess: (saved) => {
      qc.setQueryData(["preferences"], saved)
    },
  })
}

export function useSchedule() {
  return useQuery({ queryKey: ["schedule"], queryFn: getSchedule })
}

export function useUpdateSchedule() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (next: WorkerSchedule) => putSchedule(next),
    onSuccess: (saved) => qc.setQueryData(["schedule"], saved),
  })
}

export function useRunScheduleNow() {
  return useMutation({ mutationFn: runScheduleNow })
}

export function usePulls(owner?: string, repo?: string) {
  return useQuery({
    queryKey: ["prs", owner, repo],
    queryFn: () => getPulls(owner as string, repo as string),
    enabled: Boolean(owner && repo),
  })
}

export function usePullComments(owner?: string, repo?: string, number?: number) {
  return useQuery({
    queryKey: ["pr-comments", owner, repo, number],
    queryFn: () =>
      getPullComments(owner as string, repo as string, number as number),
    enabled: Boolean(owner && repo && number),
  })
}

export function useOpenPullRequest() {
  return useMutation({ mutationFn: openPullRequest })
}

export function useSendCommentToWorker() {
  return useMutation({ mutationFn: sendCommentToWorker })
}

export function useRepoDetail(owner?: string, repo?: string) {
  return useQuery({
    queryKey: ["repo", owner, repo],
    queryFn: () => getRepoDetail(owner as string, repo as string),
    enabled: Boolean(owner && repo),
    retry: false,
  })
}

export function useRepoCloned(owner?: string, repo?: string) {
  return useQuery({
    queryKey: ["repo-cloned", owner, repo],
    queryFn: () => getRepoCloned(owner as string, repo as string),
    enabled: Boolean(owner && repo),
    retry: false,
    staleTime: 60_000,
  })
}

export function useRepos() {
  return useQuery({
    queryKey: ["repos"],
    queryFn: getRepos,
  })
}

export function useApproveRepos() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (repos: ApprovedRepo[]) => putRepos(repos),
    onSuccess: (saved) => {
      qc.setQueryData(["repos"], saved)
    },
  })
}

export function useAddRepo() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: AddRepoInput) => addRepo(input),
    onSuccess: (saved) => {
      qc.setQueryData(["repos"], saved)
    },
  })
}

export function useIssues(owner?: string, repo?: string, filters?: IssueFilters) {
  return useQuery({
    queryKey: ["issues", owner, repo, filters],
    queryFn: () =>
      getIssues(owner as string, repo as string, filters as IssueFilters),
    enabled: Boolean(owner && repo && filters),
    retry: false,
    staleTime: 60_000,
  })
}

export function useLabels(owner?: string, repo?: string) {
  return useQuery({
    queryKey: ["labels", owner, repo],
    queryFn: () => getLabels(owner as string, repo as string),
    enabled: Boolean(owner && repo),
    retry: false,
    staleTime: 30 * 60 * 1000,
  })
}

export function useQueue() {
  return useQuery({
    queryKey: ["queue"],
    queryFn: getQueue,
  })
}

export function useRateLimit() {
  return useQuery({
    queryKey: ["rate-limit"],
    queryFn: getRateLimit,
    retry: false,
    refetchInterval: 60_000,
    staleTime: 20_000,
  })
}

export function useReviews() {
  return useQuery({
    queryKey: ["reviews"],
    queryFn: getReviews,
    refetchInterval: 5000,
  })
}

// The host's own running/idle flag is unreliable (it depends on a process
// probe that is missing on some machines), so the live run state, read from
// terminal output, open questions and the agent's records, takes precedence
// whenever the host is up.
export function useWorkerStatus() {
  const query = useQuery({
    queryKey: ["worker-status"],
    queryFn: getWorkerStatus,
    refetchInterval: 4_000,
  })
  const live = useLiveRun()
  const data = useMemo(() => mergeLiveState(query.data, live.data), [query.data, live.data])
  return { ...query, data }
}

function mergeLiveState(status: WorkerStatus | undefined, live: LiveRun | undefined): WorkerStatus | undefined {
  if (!status || !live || status.state === "off" || status.state === "no agent") return status
  if (live.state === "working") return { ...status, state: "running", active: true }
  return { ...status, state: "idle", active: false }
}

export function useMessages() {
  return useQuery({
    queryKey: ["messages"],
    queryFn: getMessages,
    refetchInterval: 5000,
  })
}

export function useRespondReview() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: respondReview,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["reviews"] })
    },
  })
}

export function useEnqueue() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: EnqueueInput) => postQueue(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["queue"] })
    },
  })
}

export function useDequeue() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (taskId: string) => removeQueue(taskId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["queue"] })
    },
  })
}

export function useUpdateQueueStatus() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { taskId: string; status: string }) =>
      updateQueueStatus(input.taskId, input.status),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["queue"] })
    },
  })
}

export function useReorderQueue() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (taskIds: string[]) => reorderQueue(taskIds),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["queue"] })
    },
  })
}

export function useRepoMap(owner?: string, repo?: string) {
  return useQuery({
    queryKey: ["repo-map", owner, repo],
    queryFn: () => getRepoMap(owner as string, repo as string),
    enabled: Boolean(owner && repo),
    retry: false,
    refetchInterval: (query) => {
      const data = query.state.data
      return data && data.request && !data.map ? 5000 : false
    },
  })
}

export function useRequestRepoMap() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { owner: string; name: string; url?: string }) =>
      requestRepoMap(input),
    onSuccess: (_saved, vars) => {
      qc.invalidateQueries({ queryKey: ["repo-map", vars.owner, vars.name] })
    },
  })
}

export function useUsageStats() {
  return useQuery({
    queryKey: ["usage-stats"],
    queryFn: getUsageStats,
    refetchInterval: 30000,
  })
}

export function useUsageHistory() {
  return useQuery({
    queryKey: ["usage-history"],
    queryFn: getUsageHistory,
    refetchInterval: 30000,
  })
}

export function useWorkerSessionUsage() {
  return useQuery({
    queryKey: ["worker-session-usage"],
    queryFn: getWorkerSessionUsage,
    refetchInterval: 5000,
  })
}

export function useQuestions() {
  return useQuery({
    queryKey: ["questions"],
    queryFn: getQuestions,
    refetchInterval: 3000,
  })
}

export function useOpenQuestionCount(): number {
  const q = useQuestions()
  return (q.data ?? []).filter((item) => item.status === "open").length
}

export function useAnswerQuestion() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: answerQuestion,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["questions"] }),
  })
}

export function useDismissQuestion() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: dismissQuestion,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["questions"] }),
  })
}

export function useRepoFiles(owner?: string, repo?: string) {
  return useQuery({
    queryKey: ["repo-files", owner, repo],
    queryFn: () => getRepoFiles(owner as string, repo as string),
    enabled: Boolean(owner && repo),
    staleTime: 30_000,
  })
}

export function useRepoFile(owner?: string, repo?: string, filePath?: string | null) {
  return useQuery({
    queryKey: ["repo-file", owner, repo, filePath],
    queryFn: () => getRepoFile(owner as string, repo as string, filePath as string),
    enabled: Boolean(owner && repo && filePath),
    staleTime: 30_000,
  })
}

export function useSetup() {
  return useQuery({ queryKey: ["setup"], queryFn: getSetup, refetchInterval: 15_000 })
}

export function useInitSetup() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: initSetup,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["setup"] })
      qc.invalidateQueries({ queryKey: ["preferences"] })
      qc.invalidateQueries({ queryKey: ["schedule"] })
    },
  })
}

export function useMemory(owner?: string, repo?: string) {
  return useQuery({
    queryKey: ["memory", owner, repo],
    queryFn: () => getMemory(owner as string, repo as string),
    enabled: Boolean(owner && repo),
    staleTime: 10_000,
  })
}

export function useMemorySearch(owner?: string, repo?: string, q?: string) {
  const query = (q ?? "").trim()
  return useQuery({
    queryKey: ["memory-search", owner, repo, query],
    queryFn: () => searchMemory(owner as string, repo as string, query),
    enabled: Boolean(owner && repo && query),
    staleTime: 30_000,
  })
}

export function useMemoryFiles(owner?: string, repo?: string) {
  return useQuery({
    queryKey: ["memory-files", owner, repo],
    queryFn: () => getMemoryFiles(owner as string, repo as string),
    enabled: Boolean(owner && repo),
    staleTime: 60_000,
  })
}

export function useMemoryNeighbors(owner?: string, repo?: string, filePath?: string | null) {
  return useQuery({
    queryKey: ["memory-neighbors", owner, repo, filePath],
    queryFn: () => getMemoryNeighbors(owner as string, repo as string, filePath as string),
    enabled: Boolean(owner && repo && filePath),
    staleTime: 60_000,
  })
}

export function useSyncMemory() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { owner?: string; repo?: string }) => syncMemory(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["memory"] })
      void qc.invalidateQueries({ queryKey: ["memory-search"] })
      void qc.invalidateQueries({ queryKey: ["memory-files"] })
      void qc.invalidateQueries({ queryKey: ["memory-neighbors"] })
    },
  })
}

export function useMemoryIssueFiles(owner?: string, repo?: string, issue?: number) {
  return useQuery({
    queryKey: ["memory-issue-files", owner, repo, issue],
    queryFn: () => getMemoryIssueFiles(owner as string, repo as string, issue as number),
    enabled: Boolean(owner && repo && issue),
    staleTime: 60_000,
  })
}

export function useMemoryGraph(owner?: string, repo?: string, limit = 300) {
  return useQuery({
    queryKey: ["memory-graph", owner, repo, limit],
    queryFn: () => getMemoryGraph(owner as string, repo as string, limit),
    enabled: Boolean(owner && repo),
    staleTime: 60_000,
  })
}

export function useWorkerControl() {
  return useQuery({
    queryKey: ["worker-control"],
    queryFn: () => getWorkerControl(),
    refetchInterval: 4000,
  })
}

export function useWorkerAction() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (action: "pause" | "resume" | "stop") => workerAction(action),
    onSuccess: (data) => qc.setQueryData(["worker-control"], data),
  })
}

export function usePlan(taskId?: string) {
  return useQuery({
    queryKey: ["plan", taskId],
    queryFn: () => getPlan(taskId as string),
    enabled: Boolean(taskId),
    refetchInterval: 5000,
    retry: false,
  })
}

function invalidateMemory(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ["memory", "memory-issues", "memory-issue", "memory-notes", "memory-search"]) {
    void qc.invalidateQueries({ queryKey: [key] })
  }
}

export function useMemoryIssues(owner?: string, repo?: string) {
  return useQuery({
    queryKey: ["memory-issues", owner, repo],
    queryFn: () => getMemoryIssues(owner as string, repo as string),
    enabled: Boolean(owner && repo),
    staleTime: 10_000,
  })
}

export function useMemoryIssue(owner?: string, repo?: string, issue?: number | null) {
  return useQuery({
    queryKey: ["memory-issue", owner, repo, issue],
    queryFn: () => getMemoryIssue(owner as string, repo as string, issue as number),
    enabled: Boolean(owner && repo && issue),
    staleTime: 15_000,
  })
}

export function useMemoryNotes(owner?: string, repo?: string, issue?: number | "repo") {
  return useQuery({
    queryKey: ["memory-notes", owner, repo, issue ?? "all"],
    queryFn: () => getMemoryNotes(owner as string, repo as string, issue),
    enabled: Boolean(owner && repo),
    staleTime: 10_000,
  })
}

export function useTrackMemoryIssue() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: trackMemoryIssue, onSuccess: () => invalidateMemory(qc) })
}

export function useAddMemoryNote() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: addMemoryNote, onSuccess: () => invalidateMemory(qc) })
}

export function useUpdateMemoryNote() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: updateMemoryNote, onSuccess: () => invalidateMemory(qc) })
}

export function useDeleteMemoryNote() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: deleteMemoryNote, onSuccess: () => invalidateMemory(qc) })
}

// Writes the issue's memory brief to pipeline/memory/<repo>/context/<n>.md,
// then enqueues the issue through the normal queue API (never "Run now").
export function useWorkOnIssue() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (input: { owner: string; repo: string; issue: number; title: string; url: string }) => {
      const context = await writeMemoryIssueContext({ owner: input.owner, repo: input.repo, issue: input.issue })
      const item = await postQueue({
        repo: { owner: input.owner, name: input.repo, url: `https://github.com/${input.owner}/${input.repo}` },
        issueNumber: input.issue,
        issueTitle: input.title,
        issueUrl: input.url,
      })
      return { item, context: context.path }
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["queue"] })
      invalidateMemory(qc)
    },
  })
}

export function useRuns() {
  return useQuery({ queryKey: ["runs"], queryFn: getRuns, refetchInterval: 5000 })
}

export function useRun(id?: string | null) {
  return useQuery({
    queryKey: ["run", id],
    queryFn: () => getRun(id as string),
    enabled: Boolean(id),
    refetchInterval: (query) => (query.state.data?.live ? 3000 : false),
  })
}

export function useLiveRun() {
  return useQuery({ queryKey: ["runs-live"], queryFn: getLiveRun, refetchInterval: 3000 })
}

export function useScheduleState() {
  return useQuery({ queryKey: ["schedule-state"], queryFn: getScheduleState, refetchInterval: 10_000 })
}

export function useCreateTerminal() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: createTerminal,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["worker-status"] }),
  })
}

export function useTerminalAction() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: "restart" | "close" | "interrupt" }) => terminalAction(id, action),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["worker-status"] }),
  })
}

export function useTerminals() {
  return useQuery({
    queryKey: ["worker-status", "terminals"],
    queryFn: getWorkerStatus,
    refetchInterval: 2_000,
    select: (d) => ({ hostUp: d.state !== "off", sessions: d.sessions ?? [], supervisor: d.supervisor ?? null }),
  })
}
