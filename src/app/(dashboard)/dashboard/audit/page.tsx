"use client";

import { useCallback, useEffect, useState } from "react";
import { PageHeader } from "@/components/dashboard/page-header";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { formatDate, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  Loader2, Search, ChevronDown, ChevronRight, AlertCircle, History, RefreshCw,
  Plus, Pencil, Trash2, User, Globe, Cpu, Database, CreditCard,
} from "lucide-react";

interface AuditRow {
  id: number;
  at: string;
  actor_id: string | null;
  actor_name: string | null;
  source: string;
  action: "INSERT" | "UPDATE" | "DELETE";
  table_name: string;
  record_id: string | null;
  summary: string | null;
  changes: Record<string, unknown> | null;
}

const TABLE_LABELS: Record<string, string> = {
  bookings: "Booking",
  payments: "Payment",
  guests: "Guest",
  rooms: "Room",
  venues: "Venue",
  events: "Event",
  finance_records: "Accounting entry",
  finance_accounts: "Account",
  finance_transfers: "Transfer",
  finance_categories: "Category",
  settings: "Setting",
  profiles: "Staff member",
  inventory_items: "Inventory item",
  complaints: "Complaint",
  housekeeping_tasks: "Housekeeping task",
  inventory_condition_log: "Item condition note",
};

const ACTION_META = {
  INSERT: { verb: "added", icon: Plus, cls: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20" },
  UPDATE: { verb: "changed", icon: Pencil, cls: "bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/20" },
  DELETE: { verb: "deleted", icon: Trash2, cls: "bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/20" },
} as const;

// Internal columns that aren't worth showing to people
const HIDDEN_FIELDS = new Set(["id", "guest_id", "booking_id", "recorded_by", "updated_by", "payment_id", "account_id", "invite_token"]);

function fieldLabel(k: string) {
  const s = k.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function show(v: unknown): string {
  if (v === null || v === undefined || v === "") return "(empty)";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string") {
    if (/^\d{4}-\d{2}-\d{2}T/.test(v)) return `${formatDate(v)} ${formatTime(v)}`;
    return v;
  }
  if (Array.isArray(v)) return v.length ? v.map(show).join(", ") : "(none)";
  return JSON.stringify(v);
}

function actorDisplay(r: AuditRow) {
  if (r.actor_id) return { name: r.actor_name || "Staff member", icon: User };
  switch (r.source) {
    case "website": return { name: "Website guest", icon: Globe };
    case "paystack": return { name: "Paystack (online payment)", icon: CreditCard };
    case "onboarding": return { name: "Staff onboarding", icon: User };
    case "import": return { name: "Inventory import", icon: Database };
    case "database": return { name: "Direct database edit", icon: Database };
    default: return { name: "System", icon: Cpu };
  }
}

export default function AuditLogPage() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [staff, setStaff] = useState<{ id: string; full_name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [open, setOpen] = useState<Set<number>>(new Set());

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [table, setTable] = useState("");
  const [action, setAction] = useState("");
  const [actor, setActor] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const sp = new URLSearchParams({ page: String(page) });
      if (q) sp.set("q", q);
      if (table) sp.set("table", table);
      if (action) sp.set("action", action);
      if (actor === "website" || actor === "system" || actor === "paystack") sp.set("source", actor);
      else if (actor) sp.set("actor", actor);
      if (from) sp.set("from", from);
      if (to) sp.set("to", to);
      const res = await fetch(`/api/audit?${sp}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not load the audit log");
      setRows(json.rows || []);
      setTotal(json.total || 0);
      setPageSize(json.pageSize || 50);
      setStaff(json.staff || []);
      setSetupNeeded(!!json.setupNeeded);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the audit log");
    } finally {
      setLoading(false);
    }
  }, [page, q, table, action, actor, from, to]);

  useEffect(() => { load(); }, [load]);

  // search on a short pause after typing
  useEffect(() => {
    const t = setTimeout(() => { setPage(1); setQ(search); }, 400);
    return () => clearTimeout(t);
  }, [search]);

  const toggle = (id: number) => setOpen((prev) => {
    const n = new Set(prev);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const selectCls = "h-9 rounded-md border border-input bg-background px-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring";

  // group by day
  const groups: { day: string; items: AuditRow[] }[] = [];
  rows.forEach((r) => {
    const day = formatDate(r.at);
    const g = groups[groups.length - 1];
    if (g && g.day === day) g.items.push(r); else groups.push({ day, items: [r] });
  });

  return (
    <div className="space-y-5">
      <PageHeader title="Audit Log" description="Every change to bookings, payments, guests, rooms, accounts and settings: who did it and when. Entries cannot be edited or deleted.">
        <Button variant="outline" size="sm" className="gap-1.5" onClick={load} disabled={loading}>
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          {loading ? "Loading..." : "Refresh"}
        </Button>
      </PageHeader>

      {setupNeeded && (
        <div className="flex items-start gap-3 p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 text-sm">
          <AlertCircle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">The audit log is not switched on yet</p>
            <p className="text-muted-foreground mt-0.5">
              Run <code className="text-xs">src/lib/supabase/migration-audit-log.sql</code> once in Supabase (SQL Editor). Changes are recorded from that moment on.
            </p>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap gap-2 items-end">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search reference, name, staff..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9 h-9" />
        </div>
        <select className={selectCls} value={table} onChange={(e) => { setPage(1); setTable(e.target.value); }} aria-label="What changed">
          <option value="">Everything</option>
          {Object.entries(TABLE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}s</option>)}
        </select>
        <select className={selectCls} value={action} onChange={(e) => { setPage(1); setAction(e.target.value); }} aria-label="Action">
          <option value="">Any action</option>
          <option value="INSERT">Added</option>
          <option value="UPDATE">Changed</option>
          <option value="DELETE">Deleted</option>
        </select>
        <select className={selectCls} value={actor} onChange={(e) => { setPage(1); setActor(e.target.value); }} aria-label="Who">
          <option value="">Anyone</option>
          <option value="website">Website guests</option>
          <option value="paystack">Paystack</option>
          <option value="system">System</option>
          {staff.map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}
        </select>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Input type="date" value={from} onChange={(e) => { setPage(1); setFrom(e.target.value); }} className="h-9 w-[140px]" aria-label="From date" />
          to
          <Input type="date" value={to} onChange={(e) => { setPage(1); setTo(e.target.value); }} className="h-9 w-[140px]" aria-label="To date" />
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-sm text-red-600">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />{error}
        </div>
      )}

      {loading && rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 gap-2 text-muted-foreground">
          <Loader2 className="h-7 w-7 animate-spin text-primary" />
          <p className="text-sm">Loading the audit log...</p>
        </div>
      ) : rows.length === 0 && !setupNeeded ? (
        <div className="text-center py-16 text-muted-foreground">
          <History className="h-10 w-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">No changes found</p>
          <p className="text-xs mt-1">Try a different filter or date range.</p>
        </div>
      ) : (
        <div className={cn("space-y-5 transition-opacity", loading && "opacity-60")}>
          {groups.map((g) => (
            <section key={g.day} className="space-y-1.5">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground px-1">{g.day}</h2>
              <div className="rounded-xl border border-border/60 bg-card divide-y divide-border/60 overflow-hidden">
                {g.items.map((r) => {
                  const meta = ACTION_META[r.action] || ACTION_META.UPDATE;
                  const who = actorDisplay(r);
                  const changes = Object.entries(r.changes || {}).filter(([k]) => !HIDDEN_FIELDS.has(k));
                  const isOpen = open.has(r.id);
                  const preview = r.action === "UPDATE" ? changes.map(([k]) => fieldLabel(k).toLowerCase()).slice(0, 4).join(", ") : "";
                  return (
                    <div key={r.id}>
                      <button
                        type="button"
                        onClick={() => toggle(r.id)}
                        className="w-full flex items-start gap-3 px-4 py-3 text-left hover:bg-accent/40 transition-colors focus-visible:outline-none focus-visible:bg-accent/60"
                        aria-expanded={isOpen}
                      >
                        <span className={cn("mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border", meta.cls)}>
                          <meta.icon className="h-3 w-3" />
                        </span>
                        <span className="flex-1 min-w-0">
                          <span className="block text-sm">
                            <span className="font-semibold">{who.name}</span>{" "}
                            {meta.verb} {(TABLE_LABELS[r.table_name] || fieldLabel(r.table_name)).toLowerCase()}{" "}
                            {r.summary && <span className="font-medium">{r.summary}</span>}
                          </span>
                          {preview && (
                            <span className="block text-xs text-muted-foreground truncate">
                              {preview}{changes.length > 4 ? ` +${changes.length - 4} more` : ""}
                            </span>
                          )}
                        </span>
                        <span className="text-xs text-muted-foreground tabular-nums shrink-0 mt-0.5">{formatTime(r.at)}</span>
                        {isOpen ? <ChevronDown className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" /> : <ChevronRight className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />}
                      </button>
                      {isOpen && (
                        <div className="px-4 pb-4 pl-[3.25rem]">
                          {changes.length === 0 ? (
                            <p className="text-xs text-muted-foreground">No visible details.</p>
                          ) : (
                            <div className="overflow-x-auto">
                              <table className="w-full text-xs">
                                <tbody>
                                  {changes.map(([k, v]) => (
                                    <tr key={k} className="border-t border-border/40 first:border-t-0 align-top">
                                      <td className="py-1.5 pr-4 text-muted-foreground whitespace-nowrap">{fieldLabel(k)}</td>
                                      {r.action === "UPDATE" && Array.isArray(v) ? (
                                        <td className="py-1.5 break-words">
                                          <span className="text-red-600/80 line-through decoration-red-400/60">{show(v[0])}</span>
                                          <span className="mx-1.5 text-muted-foreground">→</span>
                                          <span className="text-emerald-700 dark:text-emerald-400 font-medium">{show(v[1])}</span>
                                        </td>
                                      ) : (
                                        <td className="py-1.5 break-words">{show(v)}</td>
                                      )}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                          <p className="mt-2 text-[10px] text-muted-foreground">
                            {formatDate(r.at)} {formatTime(r.at)}{r.record_id ? ` · record ${r.record_id.slice(0, 8)}` : ""}
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground tabular-nums">Page {page} of {pages} · {total} changes</span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)}>Newer</Button>
            <Button variant="outline" size="sm" disabled={page >= pages || loading} onClick={() => setPage((p) => p + 1)}>Older</Button>
          </div>
        </div>
      )}
    </div>
  );
}
