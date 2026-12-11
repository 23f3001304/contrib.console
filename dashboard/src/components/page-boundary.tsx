import { Component, type ErrorInfo, type ReactNode } from "react"
import { Outlet, useLocation } from "react-router-dom"
import { CircleAlert, RotateCw } from "lucide-react"
import { Button } from "@/components/ui/button"

interface State {
  error: Error | null
}

class PageErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Page error", error, info.componentStack)
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div role="alert" className="mx-auto max-w-xl space-y-3 rounded-lg border border-danger/30 bg-danger/[0.05] p-5">
        <h1 className="flex items-center gap-2 text-base font-semibold">
          <CircleAlert className="size-4 text-danger" /> This page hit an error
        </h1>
        <p className="text-sm text-muted-foreground">
          The rest of the console still works. Reload to try again; if it keeps happening, the message below says what broke.
        </p>
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-sunken p-3 font-mono text-xs">
          {error.message || String(error)}
        </pre>
        <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
          <RotateCw /> Reload
        </Button>
      </div>
    )
  }
}

// Wraps the routed page only, so the sidebar and status bar survive a crash.
// Keyed by path so moving to another page clears the error.
export function PageBoundary() {
  const location = useLocation()
  return (
    <PageErrorBoundary key={location.pathname}>
      <Outlet />
    </PageErrorBoundary>
  )
}
