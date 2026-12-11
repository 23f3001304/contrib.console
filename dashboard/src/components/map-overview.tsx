import type { ReactNode } from "react"
import { Badge } from "@/components/ui/badge"
import { MermaidDiagram } from "@/components/mermaid-diagram"
import type { RepoMap } from "@/lib/bus/types"
import { ago, dateTime } from "@/lib/time"

export function MapOverview({ map }: { map: RepoMap }) {
  return (
    <div className="space-y-6">
      <Section label="Summary">
        <p className="max-w-[75ch] text-sm text-foreground/90">{map.summary}</p>
        <div className="flex flex-wrap gap-1.5">
          {map.stack.map((tech) => (
            <Badge key={tech} variant="secondary" className="font-normal">
              {tech}
            </Badge>
          ))}
        </div>
      </Section>

      <Section label="Diagram">
        <div className="rounded-md border bg-sunken p-4">
          <MermaidDiagram code={map.diagram} />
        </div>
      </Section>

      <Section label="Architecture">
        <p className="whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
          {map.architecture}
        </p>
      </Section>

      <Section label="Data flow">
        <p className="whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
          {map.flow}
        </p>
      </Section>

      <div className="grid gap-4 sm:grid-cols-2">
        <Section label="Run">
          <pre className="overflow-auto rounded-md border bg-sunken p-3 font-mono text-xs">
            {map.run}
          </pre>
        </Section>
        <Section label="Test">
          <pre className="overflow-auto rounded-md border bg-sunken p-3 font-mono text-xs">
            {map.test}
          </pre>
        </Section>
      </div>

      <Section label="Where to start">
        {Array.isArray(map.contributionTips) ? (
          <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted-foreground marker:text-muted-foreground/70">
            {map.contributionTips.map((tip, i) => (
              <li key={i}>{tip}</li>
            ))}
          </ul>
        ) : (
          <p className="whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
            {map.contributionTips}
          </p>
        )}
      </Section>

      <p className="text-xs text-muted-foreground" title={dateTime(map.generatedAt)}>
        Generated {ago(map.generatedAt)}
      </p>
    </div>
  )
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold text-foreground">{label}</h3>
      {children}
    </section>
  )
}
