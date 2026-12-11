import { useState } from "react"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { EmptyNote } from "@/components/empty-note"
import { PageHeader } from "@/components/page-header"
import { IssuesPicker } from "@/components/issues-picker"
import { useRepos } from "@/lib/bus/hooks"

export function IssuesRoute() {
  const repos = useRepos()
  const [selected, setSelected] = useState("")
  const approved = repos.data ?? []
  const [owner, name] = selected ? selected.split("/") : [undefined, undefined]

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pick issue"
        description="Choose an approved repo, filter its issues, and queue the ones to work on."
      />

      {approved.length === 0 ? (
        <EmptyNote>Approve a repo on Discover first.</EmptyNote>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <Label className="text-[13px] font-medium">Repository</Label>
            <Select value={selected} onValueChange={setSelected}>
              <SelectTrigger className="w-72 font-mono">
                <SelectValue placeholder="Select an approved repo" />
              </SelectTrigger>
              <SelectContent>
                {approved.map((repo) => (
                  <SelectItem
                    key={`${repo.owner}/${repo.name}`}
                    value={`${repo.owner}/${repo.name}`}
                    className="font-mono"
                  >
                    {repo.owner}/{repo.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {owner && name ? (
            <IssuesPicker owner={owner} name={name} />
          ) : (
            <EmptyNote>Select a repo to load its open issues.</EmptyNote>
          )}
        </>
      )}
    </div>
  )
}
