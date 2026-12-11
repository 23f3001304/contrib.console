import { useMemo, useState } from "react"
import { useQueries } from "@tanstack/react-query"
import { toast } from "sonner"
import { ExternalLink, GitPullRequestArrow, Send } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { MarkdownEditor } from "@/components/markdown-editor"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { EmptyNote } from "@/components/empty-note"
import { PageHeader, SectionHeading } from "@/components/page-header"
import { inRepoScope, ScopedLayout, ScopeRail, useScope } from "@/components/scope"
import {
  useOpenPullRequest,
  usePullComments,
  useQueue,
  useRepos,
  useReviews,
  useSendCommentToWorker,
} from "@/lib/bus/hooks"
import { getPulls } from "@/lib/bus/client"
import { ago, dateTime } from "@/lib/time"
import type { ApprovedRepo, PullRequest, QueueItem } from "@/lib/bus/types"

interface ScopedPull {
  repo: ApprovedRepo
  key: string
  pr: PullRequest
  issue: number | null
  attention: boolean
}

const LINKED = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+(?:([\w.-]+\/[\w.-]+))?#(\d+)/gi

// Which issue a PR belongs to: its head branch, then "Fixes #N" style links in
// its body, then the queue's only shipped task for that repo. Unknown stays null.
function issueFor(pr: PullRequest, key: string, tasks: QueueItem[]): number | null {
  const head = (pr as PullRequest & { head?: string | null }).head
  const fromBranch = head ? /(?:^|[/_-])(\d{1,7})(?=$|[/_-])/.exec(head) : null
  if (fromBranch) return Number(fromBranch[1])
  for (const m of (pr.body ?? "").matchAll(LINKED)) {
    if (!m[1] || m[1].toLowerCase() === key.toLowerCase()) return Number(m[2])
  }
  const own = tasks.filter((t) => `${t.repo.owner}/${t.repo.name}` === key)
  const shipped = own.filter((t) => t.status === "pr-open" || t.status === "pushed")
  return shipped.length === 1 ? shipped[0].issueNumber : null
}

export function PullsPanel() {
  const repos = useRepos()
  const queue = useQueue()
  const [scope, setScope] = useScope()
  const list = useMemo(() => repos.data ?? [], [repos.data])
  const results = useQueries({
    queries: list.map((r) => ({
      queryKey: ["prs", r.owner, r.name],
      queryFn: () => getPulls(r.owner, r.name),
    })),
  })

  const loading = results.some((q) => q.isLoading)
  const failed = results.find((q) => q.isError)
  const tasks = useMemo(() => queue.data ?? [], [queue.data])
  const all: ScopedPull[] = list.flatMap((repo, i) => {
    const key = `${repo.owner}/${repo.name}`
    return (results[i]?.data ?? []).map((pr) => ({
      repo,
      key,
      pr,
      issue: issueFor(pr, key, tasks),
      attention: pr.state === "open" && pr.comments > 0,
    }))
  })
  const shown = all.filter((p) => inRepoScope(scope, p.key, p.issue))
  const groups: { key: string; items: ScopedPull[] }[] = []
  for (const p of shown) {
    const g = groups.find((x) => x.key === p.key)
    if (g) g.items.push(p)
    else groups.push({ key: p.key, items: [p] })
  }
  const formRepo = list.find((r) => `${r.owner}/${r.name}` === scope.repo)

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pull requests"
        description="You write the PR. The worker pushes the branch (forking if needed) and opens it as you. Hand any review comment back to the worker to address."
      />

      {list.length === 0 ? (
        <EmptyNote>Approve a repo first in My repos.</EmptyNote>
      ) : (
        <ScopedLayout
          rail={
            <ScopeRail
              label="pull requests"
              repos={list.map((r) => `${r.owner}/${r.name}`)}
              entries={all.map((p) => ({
                taskId: p.issue ? `${p.repo.owner}__${p.repo.name}__${p.issue}` : null,
                repo: p.key,
                attention: p.attention,
              }))}
            />
          }
        >
          <div key={`${scope.repo}#${scope.issue}`} className="space-y-6 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200">
            <section className="space-y-2">
              <SectionHeading icon={<GitPullRequestArrow />} count={shown.length}>
                Your open pull requests
              </SectionHeading>
              {loading && all.length === 0 ? (
                <EmptyNote>Loading...</EmptyNote>
              ) : failed && all.length === 0 ? (
                <EmptyNote>{(failed.error as Error).message}</EmptyNote>
              ) : shown.length === 0 ? (
                <EmptyNote>
                  {scope.repo
                    ? `No open PRs from you for this ${scope.issue ? "issue" : "repository"}.`
                    : "No open PRs you authored yet."}
                </EmptyNote>
              ) : (
                <div className="stagger space-y-5">
                  {groups.map((g) => (
                    <div key={g.key} className="space-y-2">
                      {!scope.repo && groups.length > 1 && (
                        <h3 className="font-mono text-xs text-muted-foreground">{g.key}</h3>
                      )}
                      <div className="stagger space-y-3">
                        {g.items.map((p) => (
                          <PrCard
                            key={p.pr.number}
                            item={p}
                            onIssue={(issue) => setScope({ repo: p.key, issue })}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <OpenPrSection repos={list} scoped={formRepo} />
          </div>
        </ScopedLayout>
      )}
    </div>
  )
}

function OpenPrSection({ repos, scoped }: { repos: ApprovedRepo[]; scoped?: ApprovedRepo }) {
  const [selected, setSelected] = useState("")
  const repo = scoped ?? repos.find((r) => `${r.owner}/${r.name}` === selected) ?? repos[0]
  if (!repo) return null
  return (
    <div className="space-y-3">
      {!scoped && repos.length > 1 && (
        <div className="max-w-xs space-y-1.5">
          <Label htmlFor="pr-repo" className="text-[13px] font-medium">
            Repository
          </Label>
          <Select value={`${repo.owner}/${repo.name}`} onValueChange={setSelected}>
            <SelectTrigger id="pr-repo" className="w-full">
              <SelectValue placeholder="Select a repo" />
            </SelectTrigger>
            <SelectContent>
              {repos.map((r) => (
                <SelectItem key={`${r.owner}/${r.name}`} value={`${r.owner}/${r.name}`}>
                  {r.owner}/{r.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <OpenPrForm key={`${repo.owner}/${repo.name}`} repo={repo} />
    </div>
  )
}

function OpenPrForm({ repo }: { repo: ApprovedRepo }) {
  const reviews = useReviews()
  const open = useOpenPullRequest()
  const latest = (reviews.data ?? []).find((r) =>
    r.issueRef.startsWith(`${repo.owner}/${repo.name}#`),
  )
  const [branchDraft, setBranch] = useState<string | null>(null)
  const branch = branchDraft ?? latest?.branch ?? ""
  const [base, setBase] = useState("")
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")

  function submit() {
    if (!branch.trim() || !title.trim()) {
      toast.error("Branch and title are required")
      return
    }
    open.mutate(
      { owner: repo.owner, name: repo.name, branch, base, title, body },
      {
        onSuccess: () =>
          toast.success("Queued. The worker will push and open it as you."),
        onError: (err) => toast.error(err.message),
      },
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          Open a pull request{" "}
          <span className="font-mono text-sm font-normal text-muted-foreground">
            {repo.owner}/{repo.name}
          </span>
        </CardTitle>
        <CardDescription>
          The branch must already have the worker's approved commits. Pushing and
          opening happen as you, through the worker.
        </CardDescription>
      </CardHeader>
      <CardContent className="@container space-y-4">
        <div className="grid gap-4 @lg:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="pr-branch" className="text-[13px] font-medium">
              Branch
            </Label>
            <Input
              id="pr-branch"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              placeholder="feat/..."
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pr-base" className="text-[13px] font-medium">
              Base branch <span className="font-normal text-muted-foreground">(blank for the default)</span>
            </Label>
            <Input
              id="pr-base"
              value={base}
              onChange={(e) => setBase(e.target.value)}
              placeholder="main"
            />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pr-title" className="text-[13px] font-medium">Title</Label>
          <Input id="pr-title" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label className="text-[13px] font-medium">Description</Label>
          <MarkdownEditor
            value={body}
            onChange={setBody}
            rows={8}
            placeholder="What this PR does, and why. Markdown supported."
          />
        </div>
        <div className="flex justify-end">
          <Button onClick={submit} disabled={open.isPending}>
            <GitPullRequestArrow /> Open PR
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

function PrCard({ item, onIssue }: { item: ScopedPull; onIssue: (issue: number) => void }) {
  const { repo, pr, issue } = item
  const comments = usePullComments(repo.owner, repo.name, pr.number)
  const send = useSendCommentToWorker()
  const list = comments.data ?? []

  return (
    <div className="overflow-hidden rounded-md border bg-card">
      <div className="flex items-center gap-2 border-b bg-sunken/60 px-3 py-2">
        <span className="tnum shrink-0 font-mono text-sm text-muted-foreground">#{pr.number}</span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={pr.title}>
          {pr.title}
        </span>
        {item.attention && (
          <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-primary px-2 text-2xs font-medium text-primary-foreground">
            {pr.comments} {pr.comments === 1 ? "comment" : "comments"}
          </span>
        )}
        <a
          href={pr.url}
          target="_blank"
          rel="noreferrer"
          className="flex shrink-0 items-center gap-1 text-xs text-brand hover:underline"
        >
          <ExternalLink className="size-3" /> GitHub
        </a>
      </div>
      <div className="space-y-3 p-3">
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          {issue ? (
            <button
              type="button"
              onClick={() => onIssue(issue)}
              className="tnum font-mono hover:text-brand"
              title={`Show only issue #${issue}`}
            >
              Issue #{issue}
            </button>
          ) : (
            <span>Not linked to an issue</span>
          )}
          <span aria-hidden>·</span>
          <span title={dateTime(pr.createdAt)}>opened {ago(pr.createdAt)}</span>
        </p>
        {pr.body && (
          <p className="line-clamp-4 whitespace-pre-wrap text-sm text-muted-foreground">
            {pr.body}
          </p>
        )}
        <p className="text-xs font-medium text-muted-foreground">
          Comments <span className="tnum font-mono">{list.length}</span>
        </p>
        {list.length === 0 ? (
          <p className="text-xs text-muted-foreground">No comments yet.</p>
        ) : (
          <div className="stagger space-y-2">
            {list.map((comment) => (
              <div key={comment.id} className="rounded-md border px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {comment.author}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 text-xs"
                    disabled={send.isPending}
                    onClick={() =>
                      send.mutate(
                        {
                          owner: repo.owner,
                          name: repo.name,
                          number: pr.number,
                          comment: comment.body,
                          author: comment.author,
                        },
                        {
                          onSuccess: () =>
                            toast.success("Sent to the worker to address"),
                          onError: (err) => toast.error(err.message),
                        },
                      )
                    }
                  >
                    <Send className="size-3" /> Send to worker
                  </Button>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">
                  {comment.body}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
