import { useState } from "react"
import { Check, Circle } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useInitSetup, useSetup } from "@/lib/bus/hooks"
import { homePath } from "@/lib/paths"

export function SetupChecklist() {
  const setup = useSetup()
  const init = useInitSetup()
  const [gitName, setGitName] = useState("")
  const [gitEmail, setGitEmail] = useState("")
  const data = setup.data
  if (!data) return null

  const needsIdentity = data.items.some((i) => i.id === "preferences" && !i.ok)
  const missing = data.items.filter((i) => !i.ok).length

  const run = () =>
    init.mutate(
      { gitName, gitEmail },
      {
        onSuccess: (res) =>
          toast.success(
            res.created && res.created.length
              ? `Created ${res.created.join(", ")}`
              : "Everything was already in place",
          ),
        onError: (err) => toast.error((err as Error).message),
      },
    )

  return (
    <section className="rounded-lg border bg-card">
      <header className="flex items-center gap-3 border-b px-4 py-3">
        <h2 className="text-sm font-semibold">Workspace setup</h2>
        <span className="text-xs text-muted-foreground">
          {data.ready ? "Ready for the worker" : `${missing} item${missing === 1 ? "" : "s"} missing`}
        </span>
        <span className="ml-auto truncate font-mono text-[11px] text-muted-foreground" title={homePath(data.root)}>
          {homePath(data.root)}
        </span>
      </header>
      <ul className="divide-y">
        {data.items.map((item) => (
          <li key={item.id} className="flex items-start gap-3 px-4 py-2">
            {item.ok ? (
              <Check className="mt-0.5 size-3.5 shrink-0 text-success" />
            ) : (
              <Circle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="text-sm">{item.label}</span>
                <span className="truncate font-mono text-[11px] text-muted-foreground" title={homePath(item.path)}>
                  {homePath(item.path)}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">{item.detail}</p>
            </div>
          </li>
        ))}
      </ul>
      {!data.ready && (
        <div className="space-y-3 border-t px-4 py-3">
          {needsIdentity && (
            <div className="grid gap-2 sm:grid-cols-2">
              <Input value={gitName} onChange={(e) => setGitName(e.target.value)} placeholder="Git name for commits" />
              <Input
                value={gitEmail}
                onChange={(e) => setGitEmail(e.target.value)}
                placeholder="Git email (a GitHub noreply address keeps yours private)"
              />
            </div>
          )}
          <div className="flex items-center gap-3">
            <Button size="sm" onClick={run} disabled={init.isPending}>
              {init.isPending ? "Creating..." : "Create missing files"}
            </Button>
            <span className="text-xs text-muted-foreground">Existing files are never overwritten.</span>
          </div>
        </div>
      )}
    </section>
  )
}
