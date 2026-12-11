import { useMemo, useState, type ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { Play, RotateCcw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { ChipField } from "@/components/chip-field"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  useRunScheduleNow,
  useSchedule,
  useScheduleState,
  useUpdateSchedule,
  useWorkerControl,
  useWorkerStatus,
} from "@/lib/bus/hooks"
import type { WorkerSchedule } from "@/lib/bus/types"
import { ago } from "@/lib/time"
import { cn } from "@/lib/utils"

const AGENTS = [
  { id: "claude", label: "Claude Code", command: "claude" },
  { id: "codex", label: "Codex CLI", command: "codex" },
  { id: "gemini", label: "Gemini CLI", command: "gemini" },
  { id: "agy", label: "Antigravity CLI", command: "agy" },
  { id: "aider", label: "Aider", command: "aider" },
  { id: "custom", label: "Other command", command: "" },
]

function agentId(cmd?: string): string {
  const first = (cmd ?? "").trim().split(/\s+/)[0]?.replace(/\.exe$/i, "").toLowerCase()
  return AGENTS.find((a) => a.id !== "custom" && a.command === first)?.id ?? "custom"
}

function validTime(value: string): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return null
  return `${String(h).padStart(2, "0")}:${m[2]}`
}

function nextRun(form: WorkerSchedule, lastInterval?: string | null): Date | null {
  if (!form.enabled) return null
  const now = new Date()
  const candidates: Date[] = []
  for (const t of form.times) {
    const [h, m] = t.split(":").map(Number)
    const d = new Date(now)
    d.setHours(h, m, 0, 0)
    if (d <= now) d.setDate(d.getDate() + 1)
    candidates.push(d)
  }
  if (form.intervalMinutes > 0) {
    const base = lastInterval ? new Date(lastInterval).getTime() : now.getTime()
    candidates.push(new Date(Math.max(now.getTime(), base + form.intervalMinutes * 60000)))
  }
  return candidates.sort((a, b) => a.getTime() - b.getTime())[0] ?? null
}

function slotLabel(slot: string): string {
  if (slot === "manual") return "Run now"
  if (slot === "review") return "after a review"
  if (!/^\d{2}:\d{2}$/.test(slot)) return slot
  return `daily at ${slot}`
}

export function AutomationSettings() {
  const { data } = useSchedule()
  if (!data) return null
  return <AutomationForm key={JSON.stringify(data)} saved={data} />
}

function AutomationForm({ saved }: { saved: WorkerSchedule }) {
  const qc = useQueryClient()
  const update = useUpdateSchedule()
  const runNow = useRunScheduleNow()
  const state = useScheduleState()
  const control = useWorkerControl()
  const worker = useWorkerStatus()
  const [form, setForm] = useState<WorkerSchedule>(saved)
  const [timeDraft, setTimeDraft] = useState("")
  const [timeError, setTimeError] = useState("")
  const [agentChoice, setAgentChoice] = useState(agentId(saved.agentCommand))

  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(saved), [form, saved])
  const set = (patch: Partial<WorkerSchedule>) => setForm((f) => ({ ...f, ...patch }))
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const commandMissing = !form.agentCommand?.trim()
  const upcoming = nextRun(saved, state.data?.lastIntervalFire)
  const last = state.data?.lastRun
  const busy = worker.data?.state === "running"
  const paused = control.data?.paused === true

  function addTime() {
    const t = validTime(timeDraft)
    if (!t) {
      setTimeError(timeDraft.trim() ? "Use 24-hour time, like 09:30 or 21:00." : "")
      return
    }
    setTimeError("")
    setTimeDraft("")
    if (!form.times.includes(t)) set({ times: [...form.times, t].sort() })
  }

  const save = () =>
    update.mutate(form, {
      onSuccess: () => toast.success("Automation saved"),
      onError: (err) => toast.error(err.message),
    })

  const start = () =>
    runNow.mutate(undefined, {
      onSuccess: () => {
        qc.invalidateQueries({ queryKey: ["worker-control"] })
        toast.success(
          paused
            ? "Resumed. The run starts once the agent is quiet."
            : busy
              ? "Queued. The run starts once the agent is quiet."
              : "Starting a run in the terminal",
        )
      },
      onError: (err) => toast.error(err.message),
    })

  return (
    <Card>
      <CardHeader>
        <CardTitle>Automation</CardTitle>
        <CardDescription>
          The worker starts your agent CLI in the terminal and gives it the start prompt. The agent works through the
          queue one reviewed commit at a time, and nothing is pushed without your approval.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <dl className="grid gap-x-6 gap-y-1 rounded-md border bg-muted/30 px-3 py-2 text-xs sm:grid-cols-3">
          <Status label="Next run">
            {paused
              ? "paused"
              : upcoming
                ? upcoming.toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })
                : "none scheduled"}
          </Status>
          <Status label="Last run">
            {last ? `${ago(last.at)}, ${slotLabel(last.slot)}: ${last.result}` : "none yet"}
          </Status>
          <Status label="Agent">
            {worker.data?.state === "off"
              ? "terminal host is off"
              : worker.data?.agent
                ? `${worker.data.agent.name.replace(/\.exe$/i, "")}, ${busy ? "working" : "waiting"}`
                : "not running"}
          </Status>
        </dl>

        <Group title="Agent">
          <div className="grid gap-4 sm:grid-cols-[220px_minmax(0,1fr)]">
            <Field label="Agent CLI" htmlFor="agent-type">
              <Select
                value={agentChoice}
                onValueChange={(id) => {
                  setAgentChoice(id)
                  const a = AGENTS.find((x) => x.id === id)
                  if (a?.command) set({ agentCommand: a.command })
                }}
              >
                <SelectTrigger id="agent-type" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AGENTS.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field
              label="Launch command"
              htmlFor="agent-cmd"
              hint={
                commandMissing
                  ? "Required: the command you would type to start the agent."
                  : "Typed into the terminal as written. Known CLIs also get their permission and session flags."
              }
              error={commandMissing}
            >
              <Input
                id="agent-cmd"
                className="font-mono"
                value={form.agentCommand ?? ""}
                placeholder="e.g. claude"
                onChange={(e) => {
                  set({ agentCommand: e.target.value })
                  setAgentChoice(agentId(e.target.value))
                }}
              />
            </Field>
          </div>
          <Toggle
            id="auto-launch"
            checked={form.autoLaunch !== false}
            onChange={(v) => set({ autoLaunch: v })}
            label="Start the agent when the terminal opens"
            hint="Skipped while the worker is paused."
          />
          <Toggle
            id="bypass"
            checked={form.bypassPermissions}
            onChange={(v) => set({ bypassPermissions: v })}
            label="Let the agent use tools without asking each time"
            hint="Adds the CLI's own skip-approval flag. The commit limits in the git hooks still apply."
          />
        </Group>

        <Group title="Schedule">
          <Toggle
            id="enabled"
            checked={form.enabled}
            onChange={(v) => set({ enabled: v })}
            label="Run on a schedule"
            hint="A scheduled run is skipped when nothing is queued."
          />
          <div className={cn("grid gap-4 sm:grid-cols-[minmax(0,1fr)_200px]", !form.enabled && "opacity-50")}>
            <div className="space-y-1.5">
              <ChipField
                label="Daily start times"
                items={form.times}
                draft={timeDraft}
                onDraft={(v) => {
                  setTimeDraft(v)
                  setTimeError("")
                }}
                onAdd={addTime}
                onRemove={(t) => set({ times: form.times.filter((x) => x !== t) })}
                placeholder="09:00"
              />
              <p className={cn("text-xs", timeError ? "text-danger" : "text-muted-foreground")}>
                {timeError || `24-hour time in ${tz}. Press Enter to add.`}
              </p>
            </div>
            <Field label="Also every" htmlFor="interval" hint="0 turns this off.">
              <div className="flex items-center gap-2">
                <Input
                  id="interval"
                  type="number"
                  min={0}
                  step={0.5}
                  className="tnum w-24"
                  value={form.intervalMinutes ? form.intervalMinutes / 60 : 0}
                  onChange={(e) =>
                    set({ intervalMinutes: Math.round(Math.max(0, Number(e.target.value) || 0) * 60) })
                  }
                />
                <span className="text-sm text-muted-foreground">hours</span>
              </div>
            </Field>
          </div>
        </Group>

        <Group title="Each run">
          <Toggle
            id="plan"
            checked={form.planApproval !== false}
            onChange={(v) => set({ planApproval: v })}
            label="Ask me to approve a plan before editing"
            hint="The agent writes a plan for each task and waits in Questions until you approve it."
          />
          <Toggle
            id="parallel"
            checked={form.parallelism === true}
            onChange={(v) => set({ parallelism: v })}
            label="Work on several issues at once"
            hint="Each queued issue gets its own terminal and agent. When off, one agent takes one issue per run."
          />
          {form.parallelism === true && (
            <Field label="Agents at once" htmlFor="max-parallel" hint="Other queued issues wait for a free terminal.">
              <Input
                id="max-parallel"
                type="number"
                min={1}
                max={8}
                className="tnum w-24"
                value={form.maxParallel ?? 3}
                onChange={(e) => set({ maxParallel: Math.max(1, Math.min(8, Math.floor(Number(e.target.value) || 1))) })}
              />
            </Field>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Time limit per run"
              htmlFor="max-minutes"
              hint="At the limit the agent is interrupted and asked to note its progress. 0 means no limit."
            >
              <div className="flex items-center gap-2">
                <Input
                  id="max-minutes"
                  type="number"
                  min={0}
                  className="tnum w-24"
                  value={form.maxMinutes ?? 0}
                  onChange={(e) => set({ maxMinutes: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
                />
                <span className="text-sm text-muted-foreground">minutes</span>
              </div>
            </Field>
            <Field
              label="Interrupt key"
              htmlFor="interrupt-key"
              hint="The key Pause, Stop and the time limit send to your agent."
            >
              <Select
                value={form.interruptKey ?? "esc"}
                onValueChange={(v) => set({ interruptKey: v as "esc" | "ctrl+c" })}
              >
                <SelectTrigger id="interrupt-key" className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="esc">Esc</SelectItem>
                  <SelectItem value="ctrl+c">Ctrl+C</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>
          <Field
            label="Start prompt"
            htmlFor="start-prompt"
            hint="Sent at the start of every run. The plan and question instructions are added for you."
          >
            <Textarea id="start-prompt" rows={4} value={form.prompt} onChange={(e) => set({ prompt: e.target.value })} />
          </Field>
        </Group>

        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          <Button
            variant="outline"
            disabled={runNow.isPending || dirty || commandMissing}
            title={dirty ? "Save your changes first" : undefined}
            onClick={start}
          >
            <Play /> {paused ? "Resume and run" : "Run now"}
          </Button>
          {dirty && <span className="text-xs text-muted-foreground">Unsaved changes</span>}
          <div className="ml-auto flex gap-2">
            {dirty && (
              <Button variant="ghost" onClick={() => setForm(saved)}>
                <RotateCcw /> Discard
              </Button>
            )}
            <Button onClick={save} disabled={!dirty || update.isPending || commandMissing}>
              {update.isPending ? "Saving..." : "Save"}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

function Status({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="inline text-foreground">{label}: </dt>
      <dd className="inline text-muted-foreground">{children}</dd>
    </div>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      <div className="space-y-4">{children}</div>
    </section>
  )
}

function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  label: string
  htmlFor: string
  hint?: string
  error?: boolean
  children: ReactNode
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className="text-[13px] font-medium">
        {label}
      </Label>
      {children}
      {hint && <p className={cn("text-xs", error ? "text-danger" : "text-muted-foreground")}>{hint}</p>}
    </div>
  )
}

function Toggle({
  id,
  checked,
  onChange,
  label,
  hint,
}: {
  id: string
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  hint?: string
}) {
  return (
    <div className="flex items-start gap-3">
      <Switch id={id} checked={checked} onCheckedChange={onChange} className="mt-0.5" />
      <div className="min-w-0">
        <Label htmlFor={id} className="cursor-pointer text-[13px] font-normal">
          {label}
        </Label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  )
}
