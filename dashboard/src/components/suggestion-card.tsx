import { Check, Plus, Star } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { RepoSuggestion } from "@/lib/bus/types"

export function SuggestionCard({
  suggestion,
  approved,
  pending,
  onApprove,
  onOpen,
}: {
  suggestion: RepoSuggestion
  approved: boolean
  pending: boolean
  onApprove: () => void
  onOpen: () => void
}) {
  const fullName = `${suggestion.owner}/${suggestion.name}`
  const description = stripShortcodes(suggestion.description) || "No description."
  return (
    <div className="group flex flex-col rounded-md border bg-card px-3 py-2.5 transition-colors hover:border-foreground/20">
      <button onClick={onOpen} className="min-w-0 flex-1 text-left" title={`${fullName}\n${description}`}>
        <span className="block truncate text-sm font-semibold text-foreground group-hover:text-brand">
          {fullName}
        </span>
        <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
          {description}
        </p>
      </button>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <div className="tnum flex min-w-0 items-center gap-3 text-xs text-muted-foreground">
          <span className="flex items-center gap-1 font-mono">
            <Star className="size-3" />
            {formatStars(suggestion.stars)}
          </span>
          {suggestion.language && <span className="truncate">{suggestion.language}</span>}
        </div>
        <Button
          size="sm"
          className="shrink-0"
          variant={approved ? "ghost" : "outline"}
          disabled={approved || pending}
          onClick={onApprove}
        >
          {approved ? (
            <>
              <Check /> Approved
            </>
          ) : (
            <>
              <Plus /> Approve
            </>
          )}
        </Button>
      </div>
    </div>
  )
}

// GitHub descriptions often carry emoji shortcodes like :rocket:.
function stripShortcodes(text?: string | null): string {
  return (text ?? "").replace(/:[a-z0-9_+-]+:/gi, "").replace(/\s{2,}/g, " ").trim()
}

function formatStars(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}
