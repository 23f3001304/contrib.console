import { useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { RefreshCw, Search, X, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { EmptyNote } from "@/components/empty-note"
import { PageHeader, SectionHeading } from "@/components/page-header"
import { ChipField } from "@/components/chip-field"
import { LanguageField } from "@/components/language-field"
import { SuggestionCard } from "@/components/suggestion-card"
import { getRepoSuggestions, searchRepos } from "@/lib/bus/client"
import {
  useAddRepo,
  usePreferences,
  useRepos,
  useUpdatePreferences,
} from "@/lib/bus/hooks"
import type { RepoSort, RepoSuggestion } from "@/lib/bus/types"

export function DiscoverPanel() {
  const navigate = useNavigate()
  const prefs = usePreferences()
  const updatePrefs = useUpdatePreferences()
  const repos = useRepos()
  const add = useAddRepo()

  const [languages, setLanguages] = useState<string[]>([])
  const [topics, setTopics] = useState<string[]>([])
  const [minStars, setMinStars] = useState(50)
  const [sort, setSort] = useState<RepoSort>("stars")
  const [topicDraft, setTopicDraft] = useState("")
  const [seeded, setSeeded] = useState(false)

  const [items, setItems] = useState<RepoSuggestion[]>([])
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  
  // Search states
  const [manual, setManual] = useState("")
  const [searchResults, setSearchResults] = useState<RepoSuggestion[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)

  const approvedKeys = useMemo(
    () => new Set((repos.data ?? []).map((repo) => `${repo.owner}/${repo.name}`)),
    [repos.data],
  )

  if (prefs.data && !seeded) {
    setLanguages(prefs.data.languages)
    setTopics(prefs.data.topics)
    setMinStars(prefs.data.minStars)
    setSort(prefs.data.sort)
    setSeeded(true)
    setLoading(true)
  }

  useEffect(() => {
    if (!seeded) return
    let cancelled = false
    getRepoSuggestions(1, false)
      .then((data) => {
        if (cancelled) return
        setItems(data)
        setPage(1)
        setError(null)
      })
      .catch((err: Error) => {
        if (cancelled) return
        setError(err.message)
        setItems([])
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [seeded])

  async function refresh() {
    if (!prefs.data) return
    setLoading(true)
    setError(null)
    try {
      await updatePrefs.mutateAsync({
        languages,
        topics,
        minStars,
        sort,
        git: prefs.data.git,
      })
      const data = await getRepoSuggestions(1, true)
      setItems(data)
      setPage(1)
      toast.success(`Refreshed: ${data.length} repos`)
    } catch (err) {
      setError((err as Error).message)
      toast.error((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  async function loadMore() {
    setLoadingMore(true)
    try {
      const next = page + 1
      const data = await getRepoSuggestions(next, true)
      const existing = new Set(items.map((item) => `${item.owner}/${item.name}`))
      const fresh = data.filter(
        (item) => !existing.has(`${item.owner}/${item.name}`),
      )
      setItems([...items, ...fresh])
      setPage(next)
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setLoadingMore(false)
    }
  }

  function approve(suggestion: RepoSuggestion) {
    add.mutate(
      { owner: suggestion.owner, name: suggestion.name },
      {
        onSuccess: () =>
          toast.success(`Approved ${suggestion.owner}/${suggestion.name}`),
        onError: (err) => toast.error(err.message),
      },
    )
  }

  async function handleSearch() {
    const value = manual.trim()
    if (!value) {
      setSearchResults([])
      setSearchError(null)
      return
    }
    setSearching(true)
    setSearchError(null)
    try {
      const data = await searchRepos(value)
      setSearchResults(data)
      if (data.length === 0) {
        setSearchError("No repositories found matching your query.")
      }
    } catch (err) {
      setSearchError((err as Error).message)
      setSearchResults([])
    } finally {
      setSearching(false)
    }
  }

  function clearSearch() {
    setManual("")
    setSearchResults([])
    setSearchError(null)
  }

  const noLanguages = languages.length === 0

  return (
    <div className="space-y-6">
      <PageHeader
        title="Discover"
        description="Find repositories to contribute to. Refresh saves these filters as your preferences."
      />

      <div className="space-y-4 rounded-lg border bg-card p-4">
        <LanguageField value={languages} onChange={setLanguages} />
        <ChipField
          label="Topics (optional)"
          items={topics}
          draft={topicDraft}
          onDraft={setTopicDraft}
          onAdd={() => {
            const value = topicDraft.trim().toLowerCase()
            if (value && !topics.includes(value)) setTopics([...topics, value])
            setTopicDraft("")
          }}
          onRemove={(value) => setTopics(topics.filter((t) => t !== value))}
          placeholder="cli, react"
        />
        <div className="flex flex-wrap items-end gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="discover-min-stars" className="text-[13px] font-medium">
              Minimum stars
            </Label>
            <Input
              id="discover-min-stars"
              type="number"
              min={0}
              value={minStars}
              onChange={(e) => setMinStars(Number(e.target.value) || 0)}
              className="tnum w-28 font-mono"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="discover-sort" className="text-[13px] font-medium">Sort by</Label>
            <Select value={sort} onValueChange={(value) => setSort(value as RepoSort)}>
              <SelectTrigger id="discover-sort" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="stars">Most stars</SelectItem>
                <SelectItem value="updated">Recently active</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button
            onClick={refresh}
            disabled={loading || updatePrefs.isPending || noLanguages}
            className="ml-auto"
          >
            <RefreshCw className={loading ? "size-4 animate-spin" : "size-4"} />
            Refresh
          </Button>
        </div>
        <div className="flex items-center gap-2 border-t pt-4">
          <Input
            value={manual}
            placeholder="Search GitHub directly, e.g. stdlib or facebook/react"
            onChange={(e) => setManual(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                void handleSearch()
              }
            }}
            className="font-mono"
          />
          <Button variant="outline" onClick={handleSearch} disabled={searching}>
            {searching ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Search className="size-4" />
            )}
            Search
          </Button>
          {(searchResults.length > 0 || searchError || manual) && (
            <Button variant="ghost" size="icon" onClick={clearSearch} className="shrink-0 text-muted-foreground hover:text-foreground">
              <X className="size-4" />
            </Button>
          )}
        </div>
      </div>

      {/* Search Results Panel */}
      {(searching || searchResults.length > 0 || searchError) && (
        <section className="space-y-3">
          <SectionHeading
            count={searching ? undefined : searchResults.length}
            actions={
              <Button variant="ghost" size="sm" onClick={clearSearch}>
                Clear results
              </Button>
            }
          >
            Search results
          </SectionHeading>

          {searching && (
            <EmptyNote>Searching GitHub for "{manual}"...</EmptyNote>
          )}

          {searchError && (
            <EmptyNote>{searchError}</EmptyNote>
          )}

          {searchResults.length > 0 && (
            <div className="@container">
            <div className="stagger grid gap-2 @lg:grid-cols-2">
              {searchResults.map((suggestion) => (
                <SuggestionCard
                  key={`search-${suggestion.owner}/${suggestion.name}`}
                  suggestion={suggestion}
                  approved={approvedKeys.has(`${suggestion.owner}/${suggestion.name}`)}
                  pending={add.isPending}
                  onApprove={() => approve(suggestion)}
                  onOpen={() =>
                    navigate(`/repo/${suggestion.owner}/${suggestion.name}`)
                  }
                />
              ))}
            </div>
            </div>
          )}
        </section>
      )}

      {/* Discover Suggestions */}
      {!searching && searchResults.length === 0 && (
        <>
          {noLanguages && (
            <EmptyNote>Add at least one language above, then Refresh.</EmptyNote>
          )}
          {!noLanguages && loading && <EmptyNote>Loading suggestions...</EmptyNote>}
          {error && <EmptyNote>{error}</EmptyNote>}
          {!noLanguages && !loading && !error && items.length === 0 && (
            <EmptyNote>No suggestions. Try different filters and Refresh.</EmptyNote>
          )}

          {items.length > 0 && (
            <div className="@container">
            <div className="stagger grid gap-2 @lg:grid-cols-2">
              {items.map((suggestion) => (
                <SuggestionCard
                  key={`${suggestion.owner}/${suggestion.name}`}
                  suggestion={suggestion}
                  approved={approvedKeys.has(`${suggestion.owner}/${suggestion.name}`)}
                  pending={add.isPending}
                  onApprove={() => approve(suggestion)}
                  onOpen={() =>
                    navigate(`/repo/${suggestion.owner}/${suggestion.name}`)
                  }
                />
              ))}
            </div>
            </div>
          )}

          {items.length > 0 && (
            <div className="flex justify-center">
              <Button variant="outline" onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? "Loading..." : "Load more"}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
