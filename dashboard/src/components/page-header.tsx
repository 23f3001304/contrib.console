import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  return (
    <header
      className={cn(
        "flex items-end justify-between gap-6 border-b pb-4",
        className,
      )}
    >
      <div className="min-w-0">
        <h1 className="text-xl font-semibold text-foreground">{title}</h1>
        {description && (
          <p className="mt-1 max-w-[70ch] text-sm text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  )
}

export function SectionHeading({
  children,
  count,
  icon,
  actions,
  className,
}: {
  children: ReactNode
  count?: ReactNode
  icon?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex h-7 items-center gap-2", className)}>
      {icon && (
        <span className="flex text-muted-foreground [&_svg]:size-4">{icon}</span>
      )}
      <h2 className="text-sm font-semibold text-foreground">{children}</h2>
      {count !== undefined && (
        <span className="tnum rounded-full bg-muted px-1.5 font-mono text-2xs leading-[18px] text-muted-foreground">
          {count}
        </span>
      )}
      {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
    </div>
  )
}
