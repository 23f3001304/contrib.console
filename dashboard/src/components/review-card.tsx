import { useState } from "react"
import { toast } from "sonner"
import { Check, ChevronRight, ExternalLink, XCircle } from "lucide-react"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useRepoCloned, useRespondReview } from "@/lib/bus/hooks"
import type { CommitReview, ReviewFileChange } from "@/lib/bus/types"

function parseRepo(issueRef: string): [string, string] {
  const [slug] = issueRef.split("#")
  const [owner, repo] = (slug ?? "").split("/")
  return [owner ?? "", repo ?? ""]
}

// The diff is the source of truth for which files changed and by how much; the
// worker's files array only contributes the per-file summary, matched by path.
function filesFromDiff(diff: string): ReviewFileChange[] {
  const out: ReviewFileChange[] = []
  let current: ReviewFileChange | null = null
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git")) {
      const match = line.match(/ b\/(.+)$/)
      current = { path: match ? match[1] : "", additions: 0, deletions: 0 }
      out.push(current)
    } else if (line.startsWith("+++ b/") && current) {
      current.path = line.slice(6)
    } else if (current) {
      if (line.startsWith("+") && !line.startsWith("+++")) current.additions++
      else if (line.startsWith("-") && !line.startsWith("---")) current.deletions++
    }
  }
  return out.filter((f) => f.path && f.path !== "/dev/null")
}

export function ReviewCard({ review }: { review: CommitReview }) {
  const respond = useRespondReview()
  const [comments, setComments] = useState("")
  const [open, setOpen] = useState(review.status === "pending")
  const pending = review.status === "pending"
  const [owner, repo] = parseRepo(review.issueRef)
  const cloned = useRepoCloned(owner, repo)
  const repoPath = cloned.data?.cloned ? cloned.data.path : null

  const summaryByPath = new Map(
    (review.files ?? []).map((f) => [f.path, f.summary]),
  )
  const parsed = filesFromDiff(review.diff)
  const files = (parsed.length ? parsed : (review.files ?? [])).map((f) => ({
    ...f,
    summary: f.summary ?? summaryByPath.get(f.path),
  }))

  function submit(decision: "approve" | "changes") {
    if (decision === "changes" && !comments.trim()) {
      toast.error("Add a note so the worker knows what to change")
      return
    }
    respond.mutate(
      { taskId: review.taskId, reviewIndex: review.index, decision, comments },
      {
        onSuccess: () =>
          toast.success(
            decision === "approve" ? "Approved" : "Changes requested",
          ),
        onError: (err) => toast.error(err.message),
      },
    )
  }

  return (
    <div className="overflow-hidden rounded-md border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b bg-sunken/60 px-3 py-2">
        <button
          onClick={() => setOpen((v) => !v)}
          className="-ml-1 flex items-center gap-1.5"
        >
          <ChevronRight
            className={cn(
              "size-4 text-muted-foreground transition-transform",
              open && "rotate-90",
            )}
          />
          <span className="text-sm font-semibold">
            {review.issueRef}
          </span>
        </button>
        {review.isFinal && (
          <Badge variant="outline" className="h-[18px] px-1.5 text-2xs">
            final
          </Badge>
        )}
        <span className="tnum font-mono text-xs text-muted-foreground">
          {review.branch} · {review.sha ? review.sha.slice(0, 7) : ""} ·{" "}
          {files.length} {files.length === 1 ? "file" : "files"} · {review.linesChanged} {review.linesChanged === 1 ? "line" : "lines"}
        </span>
        <span
          className={cn(
            "ml-auto inline-flex h-5 items-center gap-1.5 rounded-full border bg-background px-2 text-2xs",
            review.status === "approved"
              ? "text-success"
              : review.status === "changes-requested"
                ? "text-warning"
                : "text-muted-foreground",
          )}
        >
          {review.status}
        </span>
      </div>

      {!open && (
        <button
          onClick={() => setOpen(true)}
          className="line-clamp-1 block w-full px-3 py-2 text-left text-xs text-muted-foreground hover:bg-accent/40"
        >
          {review.explanation}
        </button>
      )}

      {open && (
        <div className="space-y-3 p-3">
          <p className="max-w-[80ch] text-sm text-foreground/90">{review.explanation}</p>

          {files.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-muted-foreground">
                  Files changed <span className="tnum font-mono">{files.length}</span>
                </p>
                {repoPath && (
                  <a
                    href={`vscode://file/${repoPath}`}
                    className="flex items-center gap-1 text-xs text-brand hover:underline"
                  >
                    <ExternalLink className="size-3" /> Open repo in VS Code
                  </a>
                )}
              </div>
              <div className="divide-y rounded-md border">
                {files.map((file) => (
                  <div key={file.path} className="space-y-0.5 px-3 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 break-all font-mono text-xs">
                        {file.path}
                      </span>
                      <span className="tnum font-mono text-xs">
                        <span className="text-success">
                          +{file.additions}
                        </span>{" "}
                        <span className="text-danger">-{file.deletions}</span>
                      </span>
                      {repoPath && (
                        <a
                          href={`vscode://file/${repoPath}/${file.path}`}
                          className="ml-auto flex items-center gap-1 text-xs text-muted-foreground hover:text-brand"
                        >
                          <ExternalLink className="size-3" /> Open
                        </a>
                      )}
                    </div>
                    {file.summary && (
                      <p className="text-xs text-muted-foreground">
                        {file.summary}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <Diff diff={review.diff} />

          {review.feedback && review.status === "changes-requested" && (
            <div className="rounded-md border border-warning/40 bg-warning/[0.06] p-3">
              <p className="text-xs font-medium text-warning">
                Changes you requested
              </p>
              <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">
                {review.feedback}
              </p>
            </div>
          )}

          {pending && (
            <div className="space-y-2">
              <Textarea
                value={comments}
                onChange={(e) => setComments(e.target.value)}
                placeholder="Optional note (required to request changes)"
                className="min-h-16 text-sm"
              />
              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  disabled={respond.isPending}
                  onClick={() => submit("changes")}
                >
                  <XCircle /> Request changes
                </Button>
                <Button
                  disabled={respond.isPending}
                  onClick={() => submit("approve")}
                >
                  <Check /> Approve
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Diff({ diff }: { diff: string }) {
  if (!diff) return null
  return (
    <pre className="grid max-h-80 grid-cols-[minmax(100%,max-content)] overflow-auto rounded-md border bg-sunken py-2 font-mono text-xs leading-5">
      {diff.split("\n").map((line, index) => {
        let cls = "px-3 text-foreground/80"
        if (line.startsWith("+") && !line.startsWith("+++")) cls = "px-3 bg-success/10 text-diff-add"
        else if (line.startsWith("-") && !line.startsWith("---"))
          cls = "px-3 bg-danger/10 text-diff-del"
        else if (line.startsWith("@@")) cls = "px-3 text-brand"
        else if (
          line.startsWith("diff ") ||
          line.startsWith("index ") ||
          line.startsWith("+++") ||
          line.startsWith("---")
        )
          cls = "px-3 text-muted-foreground"
        return (
          <div key={index} className={cls}>
            {line || " "}
          </div>
        )
      })}
    </pre>
  )
}
