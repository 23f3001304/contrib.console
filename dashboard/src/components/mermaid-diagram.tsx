import { useEffect, useId, useRef, useState } from "react"
import mermaid from "mermaid"
import { useTheme } from "@/lib/theme"

const LIGHT_THEMES = new Set(["light", "solarized-light"])

export function MermaidDiagram({ code }: { code: string }) {
  const rawId = useId()
  const { theme, resolvedDark } = useTheme()
  const dark = theme === "system" ? resolvedDark : !LIGHT_THEMES.has(theme)
  const id = `m-${rawId.replace(/[^a-zA-Z0-9]/g, "")}-${dark ? "d" : "l"}`
  const ref = useRef<HTMLDivElement>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    let cancelled = false
    mermaid.initialize({
      startOnLoad: false,
      theme: dark ? "dark" : "default",
      securityLevel: "loose",
      fontFamily: "JetBrains Mono Variable, monospace",
    })
    mermaid
      .render(id, code)
      .then(({ svg }) => {
        if (cancelled) return
        setError(false)
        if (ref.current) ref.current.innerHTML = svg
      })
      .catch(() => {
        if (!cancelled) setError(true)
      })
    return () => {
      cancelled = true
    }
  }, [code, id, dark])

  if (error) {
    return (
      <pre className="overflow-auto font-mono text-[11px] leading-relaxed text-muted-foreground">
        {code}
      </pre>
    )
  }
  return <div ref={ref} className="flex justify-center overflow-auto [&_svg]:max-w-full" />
}
