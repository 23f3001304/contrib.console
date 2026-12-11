import { useCallback, useState } from "react"

let measureCtx: CanvasRenderingContext2D | null = null
const families = { sans: "", mono: "" }

export function textWidth(text: string, size: number, weight = 400, mono = false): number {
  if (!measureCtx) {
    measureCtx = document.createElement("canvas").getContext("2d")
    families.sans = getComputedStyle(document.body).fontFamily || "sans-serif"
    families.mono = getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || "monospace"
  }
  if (!measureCtx) return text.length * size * 0.62
  measureCtx.font = `${weight} ${size}px ${mono ? families.mono : families.sans}`
  return measureCtx.measureText(text).width
}

export function fit(text: string, maxPx: number, size = 11, weight = 400, fromStart = false, mono = false): string {
  if (maxPx <= 8) return ""
  if (textWidth(text, size, weight, mono) <= maxPx) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    const candidate = fromStart ? `\u2026${text.slice(text.length - mid)}` : `${text.slice(0, mid)}\u2026`
    if (textWidth(candidate, size, weight, mono) <= maxPx) lo = mid
    else hi = mid - 1
  }
  if (lo === 0) return ""
  return fromStart ? `\u2026${text.slice(text.length - lo)}` : `${text.slice(0, lo)}\u2026`
}

export function useWidth(): [(el: HTMLDivElement | null) => (() => void) | undefined, number] {
  const [width, setWidth] = useState(0)
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el) return undefined
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect.width ?? 0)
      setWidth((prev) => (prev === w ? prev : w))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width]
}

