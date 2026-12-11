import { GitCommitHorizontal, MessageSquare } from "lucide-react"
import { EmptyNote } from "@/components/empty-note"
import { PageHeader, SectionHeading } from "@/components/page-header"
import { ReviewCard } from "@/components/review-card"
import { useMessages, useReviews } from "@/lib/bus/hooks"
import { inScope, parseTaskId, ScopedLayout, ScopeRail, useScope } from "@/components/scope"
import { clampToNow, clockTime, dateTime } from "@/lib/time"

export function ReviewsPanel() {
  const reviews = useReviews()
  const messages = useMessages()
  const [scope] = useScope()
  const all = reviews.data ?? []
  const allMsgs = messages.data ?? []
  const list = all
    .filter((r) => inScope(scope, r.taskId))
    .sort((a, b) => Number(b.status === "pending") - Number(a.status === "pending") || b.createdAt.localeCompare(a.createdAt))
  const pending = list.filter((review) => review.status === "pending")
  const msgs = allMsgs.filter((m) => inScope(scope, m.taskId))
  const groups: { key: string; label: string; items: typeof list }[] = []
  for (const r of list) {
    const t = parseTaskId(r.taskId)
    const key = t ? `${t.owner}/${t.repo}#${t.issue}` : r.taskId
    const g = groups.find((x) => x.key === key)
    if (g) g.items.push(r)
    else groups.push({ key, label: key, items: [r] })
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Reviews"
        description="Each commit the worker makes lands here with its diff, the files it touched, and a note per file. Nothing is pushed until you approve the final commit."
      />

      <ScopedLayout
        rail={
          <ScopeRail
            label="reviews"
            entries={all.map((r) => ({ taskId: r.taskId, attention: r.status === "pending" }))}
          />
        }
      >
      <div key={`${scope.repo}#${scope.issue}`} className="space-y-6 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200">
      <section className="space-y-2">
        <SectionHeading icon={<GitCommitHorizontal />} count={`${pending.length} pending`}>
          Commits
        </SectionHeading>
        {list.length === 0 && scope.repo ? (
          <EmptyNote>No commits for this {scope.issue ? "issue" : "repository"} yet.</EmptyNote>
        ) : list.length === 0 ? (
          <EmptyNote>
            No commits yet. Run the worker in the Terminal; its commits appear
            here for you to approve.
          </EmptyNote>
        ) : (
          <div className="stagger space-y-5">
            {groups.map((g) => (
              <div key={g.key} className="space-y-2">
                {!scope.issue && groups.length > 1 && (
                  <h3 className="font-mono text-xs text-muted-foreground">{g.label}</h3>
                )}
                {g.items.map((review) => (
                  <ReviewCard key={`${review.taskId}-${review.index}`} review={review} />
                ))}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-2">
        <SectionHeading icon={<MessageSquare />} count={msgs.length}>
          Agent messages
        </SectionHeading>
        {msgs.length === 0 ? (
          <EmptyNote>No messages yet.</EmptyNote>
        ) : (
          <div className="max-h-[420px] divide-y overflow-y-auto rounded-md border">
            {msgs
              .slice()
              .sort((a, b) => clampToNow(b.at) - clampToNow(a.at))
              .map((message, index) => (
                <div
                  key={index}
                  className="flex gap-3 bg-card px-3 py-2 text-sm"
                >
                  <span
                    className="tnum w-16 shrink-0 whitespace-nowrap pt-px text-xs text-muted-foreground"
                    title={dateTime(message.at)}
                  >
                    {clockTime(message.at)}
                  </span>
                  <span className="min-w-0 flex-1">{message.text}</span>
                </div>
              ))}
          </div>
        )}
      </section>
      </div>
      </ScopedLayout>
    </div>
  )
}
