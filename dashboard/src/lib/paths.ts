// Show the user folder as "~" so the account name stays off screen.
export function homePath(p?: string | null): string {
  return (p ?? "")
    .replace(/^[A-Za-z]:[\\/]Users[\\/][^\\/]+/i, "~")
    .replace(/^\/(?:home|Users)\/[^/]+/, "~")
}
