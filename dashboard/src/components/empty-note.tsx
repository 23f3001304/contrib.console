import type { ReactNode } from "react"

export function EmptyNote({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-md border border-dashed bg-sunken/60 px-4 py-8 text-center text-sm text-muted-foreground">
      {children}
    </div>
  )
}
