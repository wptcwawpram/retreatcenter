// Audit log support. The database trigger (migration-audit-log.sql) records every
// change; server routes using the service key tell it WHO is acting via headers.

export function actorHeaders(actorId?: string | null, source?: string): Record<string, string> {
  const h: Record<string, string> = {};
  if (actorId) h["x-actor-id"] = actorId;
  if (source) h["x-actor-source"] = source;
  return h;
}
