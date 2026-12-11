function toMs(value?: string | number | Date | null): number | null {
  if (value === null || value === undefined || value === "") return null
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isNaN(t) ? null : t
}

// Agents sometimes write local time with a trailing Z, which lands in the
// future. Treat anything ahead of the clock as "now" for sorting and display.
export function clampToNow(value?: string | number | Date | null): number {
  const t = toMs(value)
  const now = Date.now()
  return t === null ? 0 : Math.min(t, now)
}

export function ago(iso?: string | null): string {
  const t = toMs(iso)
  if (t === null) return ""
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}

// Clock time in the user's locale, no leading zero: "5:41 PM".
export function clockTime(value?: string | number | Date | null, opts: { seconds?: boolean } = {}): string {
  const t = toMs(value)
  if (t === null) return ""
  return new Date(Math.min(t, Date.now())).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    ...(opts.seconds ? { second: "2-digit" } : {}),
  })
}

// Date and clock time: "Dec 11, 5:41 PM".
export function dateTime(value?: string | number | Date | null): string {
  const t = toMs(value)
  if (t === null) return ""
  return new Date(Math.min(t, Date.now())).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
}

// One source for the timezone name shown next to times.
export function timeZoneName(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return "local time"
  }
}
