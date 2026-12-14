// Supabase errors are plain objects, not Error instances, so `instanceof Error`
// loses their message. This reads the message from either kind.
export function errMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "message" in err) {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string" && m) return m;
  }
  return "";
}
