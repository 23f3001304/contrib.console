import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { EmptyNote } from "@/components/empty-note"
import { cn } from "@/lib/utils"
import { useAnswerQuestion, useDismissQuestion, usePlan, useQuestions } from "@/lib/bus/hooks"
import { Link } from "react-router-dom"
import { Markdown } from "@/components/markdown"
import type { AgentQuestion } from "@/lib/bus/types"
import { ago } from "@/lib/time"
import { inScope, ScopedLayout, ScopeRail, useScope } from "@/components/scope"
import { PageHeader, SectionHeading } from "@/components/page-header"

export function QuestionsPanel() {
  const questions = useQuestions()
  const [scope] = useScope()
  const every = questions.data ?? []
  const all = every.filter((q) => inScope(scope, q.taskId))
  const open = all.filter((q) => q.status === "open")
  const done = all.filter((q) => q.status !== "open")

  return (
    <div className="space-y-6">
      <PageHeader
        title="Questions"
        description={
          <>
            When the worker needs a decision, it shows up here as well as in the
            terminal. Your answer goes straight to the agent, and every answer is
            kept in <code className="font-mono text-xs">pipeline/answers.md</code>,
            which the agent reads at the start of each run, so a restarted agent
            still knows it.
          </>
        }
      />

      <ScopedLayout
        rail={<ScopeRail label="questions" entries={every.map((q) => ({ taskId: q.taskId, attention: q.status === "open" }))} />}
      >
      <div key={`${scope.repo}#${scope.issue}`} className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200">
      <section className="space-y-2">
        <SectionHeading count={open.length}>Waiting on you</SectionHeading>
        {open.length === 0 ? (
          <EmptyNote>Nothing to answer. The worker is not waiting on you.</EmptyNote>
        ) : (
          <div className="stagger space-y-3">
            {open.map((q) => (
              <OpenQuestion key={q.id} question={q} />
            ))}
          </div>
        )}
      </section>

      {done.length > 0 && (
        <section className="space-y-2">
          <SectionHeading count={done.length}>Answered and closed</SectionHeading>
          <ul className="stagger divide-y overflow-hidden rounded-md border">
            {done.map((q) => (
              <li key={q.id} className="space-y-1 px-4 py-3 text-sm">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <SourceTag question={q} />
                  {q.taskId && <span className="font-mono">{q.taskId}</span>}
                  <span className="ml-auto">{ago(q.answeredAt ?? q.askedAt)}</span>
                </div>
                <p className="whitespace-pre-wrap text-muted-foreground">{q.question}</p>
                {q.answer ? (
                  <p className="whitespace-pre-wrap">
                    <span className="text-muted-foreground">Answer: </span>
                    {q.answer}
                  </p>
                ) : null}
                <p className="text-xs text-muted-foreground">{statusLine(q)}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      </div>
      </ScopedLayout>
    </div>
  )
}

function statusLine(q: AgentQuestion): string {
  if (q.status === "closed") return q.note ? `Closed: ${q.note}.` : "Closed."
  if (q.appliedAt) return `Applied by the agent ${ago(q.appliedAt)}.`
  if (q.deliveredAt) return `Sent to the agent ${ago(q.deliveredAt)}.`
  return "Waiting to be sent to the agent."
}

export function SourceTag({ question }: { question: AgentQuestion }) {
  return (
    <span className="rounded border px-1.5 py-px text-[11px]">
      {question.kind === "plan"
        ? "plan"
        : question.source === "terminal"
          ? question.kind === "menu"
            ? "terminal menu"
            : "terminal"
          : "agent"}
    </span>
  )
}

export function OpenQuestion({ question, compact = false }: { question: AgentQuestion; compact?: boolean }) {
  const answer = useAnswerQuestion()
  const dismiss = useDismissQuestion()
  const [text, setText] = useState("")
  const [showContext, setShowContext] = useState(false)
  const isMenu = question.kind === "menu"
  const options = question.options ?? []

  const send = (value: string) => {
    const trimmed = value.trim()
    if (!trimmed) {
      toast.error("Write an answer first")
      return
    }
    answer.mutate(
      { id: question.id, answer: trimmed },
      {
        onSuccess: () => toast.success("Answer sent to the worker"),
        onError: (err) => toast.error((err as Error).message),
      },
    )
  }

  if (question.kind === "plan") {
    return <PlanQuestion question={question} compact={compact} send={send} sending={answer.isPending} />
  }

  return (
    <article className={cn("rounded-md border bg-background", compact && "text-[13px]")}>
      <div className="flex items-center gap-2 border-b px-4 py-2 text-xs text-muted-foreground">
        <SourceTag question={question} />
        {question.taskId && <span className="font-mono">{question.taskId}</span>}
        <span className="ml-auto">asked {ago(question.askedAt)}</span>
      </div>
      <div className="space-y-3 px-4 py-3">
        <p className="whitespace-pre-wrap text-sm leading-relaxed">{question.question}</p>
        {question.context && (
          <div>
            <button
              onClick={() => setShowContext((v) => !v)}
              className="text-xs text-muted-foreground underline-offset-2 hover:underline"
            >
              {showContext ? "Hide context" : "Show context"}
            </button>
            {showContext && (
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded border bg-muted/30 p-3 font-mono text-xs">
                {question.context}
              </pre>
            )}
          </div>
        )}
        {options.length > 0 && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Choices">
            {options.map((opt, i) => (
              <Button
                key={opt}
                size="sm"
                variant={isMenu && i === question.selectedIndex ? "default" : "outline"}
                disabled={answer.isPending}
                onClick={() => send(opt)}
                className={cn("h-auto min-h-7 whitespace-normal py-1 text-left")}
              >
                {opt}
              </Button>
            ))}
          </div>
        )}
        {(!isMenu || question.freeText) && (
          <div className="space-y-2">
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={
                question.suggestion
                  ? `${question.suggestion}  (Tab to use)`
                  : options.length
                    ? "Or write your own answer"
                    : "Your answer"
              }
              rows={compact ? 2 : 3}
              onKeyDown={(e) => {
                if (e.key === "Tab" && !text && question.suggestion) {
                  e.preventDefault()
                  setText(question.suggestion)
                }
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(text)
              }}
            />
            {question.suggestion && !text && (
              <button
                onClick={() => setText(question.suggestion ?? "")}
                className="block max-w-full truncate text-left text-xs text-muted-foreground hover:text-foreground"
                title={question.suggestion}
              >
                Suggested: <span className="text-foreground/80">{question.suggestion}</span>
              </button>
            )}
            <div className="flex items-center gap-2">
              <Button size="sm" disabled={answer.isPending} onClick={() => send(text)}>
                {answer.isPending ? "Sending..." : "Send answer"}
              </Button>
              <span className="text-xs text-muted-foreground">Ctrl+Enter</span>
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto"
                disabled={dismiss.isPending}
                onClick={() => dismiss.mutate({ id: question.id })}
              >
                Dismiss
              </Button>
            </div>
          </div>
        )}
        {isMenu && !question.freeText && (
          <p className="text-xs text-muted-foreground">
            Picking an option selects it in the terminal, the same as using the arrow keys and Enter.
          </p>
        )}
      </div>
    </article>
  )
}

function PlanQuestion({
  question,
  compact,
  send,
  sending,
}: {
  question: AgentQuestion
  compact: boolean
  send: (value: string) => void
  sending: boolean
}) {
  const plan = usePlan(question.taskId ?? undefined)
  const [revising, setRevising] = useState(false)
  const [text, setText] = useState("")
  if (compact) return <PlanSummary question={question} markdown={plan.data?.markdown} send={send} sending={sending} />
  return (
    <article className={cn("rounded-md border bg-background", compact && "text-[13px]")}>
      <div className="flex items-center gap-2 border-b px-4 py-2 text-xs text-muted-foreground">
        <SourceTag question={question} />
        {question.taskId && <span className="truncate font-mono">{question.taskId}</span>}
        <span className="ml-auto shrink-0">asked {ago(question.askedAt)}</span>
      </div>
      <div className="space-y-3 px-4 py-3">
        <p className="text-sm font-medium">{question.question}</p>
        <div className={cn("overflow-auto rounded border bg-muted/20 px-4 py-3", compact ? "max-h-56" : "max-h-[28rem]")}>
          {plan.data ? (
            <div className="text-[13px] [&_h1]:mb-2 [&_h1]:mt-0 [&_h1]:text-[15px] [&_h1]:font-semibold [&_h2]:mb-1 [&_h2]:mt-4 [&_h2]:text-[13px] [&_h2]:font-semibold [&_h3]:text-[13px] [&_li]:my-0.5 [&_p]:my-1.5 [&_p]:text-[13px] [&_li]:text-[13px]">
              <Markdown>{plan.data.markdown}</Markdown>
            </div>
          ) : plan.isError ? (
            <p className="text-xs text-muted-foreground">
              The plan file {question.planPath ?? `pipeline/plans/${question.taskId}.md`} was not found.
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">Loading the plan...</p>
          )}
        </div>
        {plan.data && (
          <p className="text-xs text-muted-foreground">
            <span className="font-mono">{plan.data.path}</span>, updated {ago(plan.data.updatedAt)}
          </p>
        )}
        {revising ? (
          <div className="space-y-2">
            <Textarea
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="What should change in the plan?"
              rows={compact ? 2 : 3}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) send(`Revise plan: ${text.trim()}`)
              }}
            />
            <div className="flex items-center gap-2">
              <Button size="sm" disabled={sending || !text.trim()} onClick={() => send(`Revise plan: ${text.trim()}`)}>
                Send revision
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setRevising(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={sending || !plan.data} onClick={() => send("Approve plan")}>
              Approve plan
            </Button>
            <Button size="sm" variant="outline" disabled={sending} onClick={() => setRevising(true)}>
              Request changes
            </Button>
            <span className="ml-auto text-xs text-muted-foreground">Nothing is edited until you approve.</span>
          </div>
        )}
      </div>
    </article>
  )
}

function planSection(markdown: string, name: string): string[] {
  const lines = markdown.split(/\r?\n/)
  const start = lines.findIndex((l) => new RegExp(`^#{1,4}\\s*${name}\\b`, "i").test(l))
  if (start < 0) return []
  const out: string[] = []
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,4}\s/.test(l)) break
    if (l.trim()) out.push(l.trim())
  }
  return out
}

function PlanSummary({
  question,
  markdown,
  send,
  sending,
}: {
  question: AgentQuestion
  markdown?: string
  send: (value: string) => void
  sending: boolean
}) {
  const goal = markdown ? planSection(markdown, "Goal").join(" ").replace(/[`*_]/g, "") : ""
  const files = markdown
    ? planSection(markdown, "Files")
        .map((l) => /`([^`]+)`/.exec(l)?.[1] ?? "")
        .filter(Boolean)
        .map((f) => f.split("/").slice(-2).join("/"))
    : []
  const issue = question.taskId?.replace(/__/g, "/").replace(/\/(\w+)$/, " #$1") ?? "this task"
  return (
    <article className="rounded-md border bg-background text-[13px]">
      <div className="flex items-center gap-2 px-3 pt-2.5 text-xs text-muted-foreground">
        <SourceTag question={question} />
        <span className="min-w-0 truncate font-mono" title={question.taskId ?? undefined}>
          {issue}
        </span>
        <span className="ml-auto shrink-0">{ago(question.askedAt)}</span>
      </div>
      <div className="space-y-2 px-3 py-2.5">
        <p className="font-medium">Plan ready for approval</p>
        {goal ? (
          <p className="line-clamp-3 text-muted-foreground">{goal}</p>
        ) : (
          <p className="text-muted-foreground">{markdown === undefined ? "Loading the plan..." : question.question}</p>
        )}
        {files.length > 0 && (
          <ul className="space-y-0.5">
            {files.slice(0, 3).map((f) => (
              <li key={f} className="truncate font-mono text-xs" title={f}>
                {f}
              </li>
            ))}
            {files.length > 3 && <li className="text-xs text-muted-foreground">and {files.length - 3} more</li>}
          </ul>
        )}
        <div className="flex items-center gap-2 pt-1">
          <Button size="sm" disabled={sending || markdown === undefined} onClick={() => send("Approve plan")}>
            Approve
          </Button>
          <Button size="sm" variant="outline" asChild>
            <Link to="/questions">Review plan</Link>
          </Button>
        </div>
      </div>
    </article>
  )
}
