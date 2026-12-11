import { Link } from "react-router-dom"
import { toast } from "sonner"
import { ChevronRight, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { EmptyNote } from "@/components/empty-note"
import { PageHeader } from "@/components/page-header"
import { useApproveRepos, useRepos } from "@/lib/bus/hooks"
import type { ApprovedRepo } from "@/lib/bus/types"

export function ReposPanel() {
  const repos = useRepos()
  const approve = useApproveRepos()
  const list = repos.data ?? []

  function unapprove(repo: ApprovedRepo) {
    approve.mutate(
      list.filter((r) => !(r.owner === repo.owner && r.name === repo.name)),
      {
        onSuccess: () => toast.success(`Removed ${repo.owner}/${repo.name}`),
        onError: (err) => toast.error(err.message),
      },
    )
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="My repos"
        description="Repositories you approved. The worker only picks issues from these."
      />

      {list.length === 0 ? (
        <EmptyNote>No approved repos yet. Approve some on Discover.</EmptyNote>
      ) : (
        <div className="stagger divide-y overflow-hidden rounded-md border">
          {list.map((repo) => (
            <div
              key={`${repo.owner}/${repo.name}`}
              className="group flex h-11 items-center gap-3 bg-card px-3 transition-colors hover:bg-accent/50"
            >
              <Link
                to={`/repo/${repo.owner}/${repo.name}`}
                className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-sm font-medium hover:text-brand"
              >
                {repo.owner}/{repo.name}
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
              </Link>
              <span className="tnum shrink-0 text-xs text-muted-foreground">
                Approved <span className="font-mono">{repo.approvedAt.slice(0, 10)}</span>
              </span>
              <Button
                size="icon"
                variant="ghost"
                className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
                disabled={approve.isPending}
                onClick={() => unapprove(repo)}
                title="Unapprove"
              >
                <X className="size-4" />
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
