import { Check } from "lucide-react"
import { cn } from "@/lib/utils"
import { useTheme, type ThemeId } from "@/lib/theme"

const SWATCH: Record<ThemeId, { bg: string; panel: string; fg: string; accent: string }> = {
  system: { bg: "linear-gradient(135deg,#ffffff 50%,#1e1e1e 50%)", panel: "transparent", fg: "#5c6670", accent: "#0a66c2" },
  dark: { bg: "#1e1e1e", panel: "#181818", fg: "#e2e2e2", accent: "#4da3f0" },
  light: { bg: "#ffffff", panel: "#f6f7f9", fg: "#1f2328", accent: "#0a66c2" },
  "dark-dimmed": { bg: "#22272e", panel: "#1c2128", fg: "#c5d1de", accent: "#539bf5" },
  "high-contrast": { bg: "#000000", panel: "#0a0a0a", fg: "#ffffff", accent: "#71b7ff" },
  "solarized-light": { bg: "#fdf6e3", panel: "#f5eedb", fg: "#2f4148", accent: "#1f6fae" },
}

export function ThemePicker() {
  const { theme, setTheme, themes } = useTheme()
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {themes.map((t) => {
        const s = SWATCH[t.id]
        const active = theme === t.id
        return (
          <button
            key={t.id}
            onClick={() => setTheme(t.id)}
            aria-pressed={active}
            className={cn(
              "overflow-hidden rounded-md border text-left transition-colors hover:border-foreground/30",
              active && "border-primary ring-1 ring-primary",
            )}
          >
            <div className="flex h-14 gap-1.5 p-2" style={{ background: s.bg }}>
              <div className="w-5 rounded-sm" style={{ background: s.panel }} />
              <div className="flex flex-1 flex-col justify-center gap-1">
                <div className="h-1.5 w-3/4 rounded-full" style={{ background: s.fg, opacity: 0.8 }} />
                <div className="h-1.5 w-1/2 rounded-full" style={{ background: s.fg, opacity: 0.4 }} />
                <div className="h-1.5 w-1/4 rounded-full" style={{ background: s.accent }} />
              </div>
            </div>
            <div className="flex items-center gap-1.5 border-t px-2 py-1.5 text-xs">
              {t.label}
              {active && <Check className="ml-auto size-3.5" />}
            </div>
          </button>
        )
      })}
    </div>
  )
}
