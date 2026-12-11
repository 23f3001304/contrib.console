import { useState } from "react"
import { toast } from "sonner"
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
import { usePreferences, useUpdatePreferences } from "@/lib/bus/hooks"
import { AutomationSettings } from "@/components/automation-settings"
import { PageHeader } from "@/components/page-header"
import { SetupChecklist } from "@/components/setup-checklist"
import { ThemePicker } from "@/components/theme-picker"

export function SettingsPanel() {
  const { data } = usePreferences()
  const update = useUpdatePreferences()
  const [nameDraft, setName] = useState<string | null>(null)
  const [emailDraft, setEmail] = useState<string | null>(null)
  const [showEmail, setShowEmail] = useState(false)
  const name = nameDraft ?? data?.git.name ?? ""
  const email = emailDraft ?? data?.git.email ?? ""

  function save() {
    if (!data) return
    update.mutate(
      { ...data, git: { name, email } },
      {
        onSuccess: () => toast.success("Identity saved"),
        onError: (err) => toast.error(err.message),
      },
    )
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Workspace files, the identity your commits use, and when the worker runs."
      />

      <SetupChecklist />

      <Card>
        <CardHeader>
          <CardTitle>Git identity</CardTitle>
          <CardDescription>
            Commits and PRs are authored as this person. No bot identity, no AI
            attribution. Saved to pipeline/preferences.json.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="git-name" className="text-[13px] font-medium">
                Name
              </Label>
              <Input
                id="git-name"
                value={name}
                placeholder="Your Name"
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="git-email" className="text-[13px] font-medium">
                  Email
                </Label>
                {email && (
                  <button
                    type="button"
                    onClick={() => setShowEmail((v) => !v)}
                    aria-pressed={showEmail}
                    className="text-xs text-muted-foreground hover:text-foreground"
                  >
                    {showEmail ? "Hide" : "Show"}
                  </button>
                )}
              </div>
              {showEmail || !email ? (
                <Input
                  id="git-email"
                  type="email"
                  value={email}
                  placeholder="you@example.com"
                  onChange={(e) => setEmail(e.target.value)}
                />
              ) : (
                <Input
                  id="git-email"
                  readOnly
                  value={maskEmail(email)}
                  onFocus={() => setShowEmail(true)}
                  title="Hidden. Click Show to see or edit it."
                  className="text-muted-foreground"
                />
              )}
            </div>
          </div>
          <div className="flex justify-end">
            <Button onClick={save} disabled={update.isPending}>
              {update.isPending ? "Saving..." : "Save identity"}
            </Button>
          </div>
        </CardContent>
      </Card>

      <AutomationSettings />

      <Card>
        <CardHeader>
          <CardTitle>Appearance</CardTitle>
          <CardDescription>
            Theme for this browser. Saved locally.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ThemePicker />
        </CardContent>
      </Card>
    </div>
  )
}

// "someone@gmail.com" -> "s•••@gmail.com"
function maskEmail(email: string): string {
  const at = email.indexOf("@")
  if (at < 1) return "•••"
  return `${email[0]}•••${email.slice(at)}`
}
