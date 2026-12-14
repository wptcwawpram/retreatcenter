"use client";

import { useEffect, useMemo, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NumberStepper } from "@/components/ui/number-stepper";
import { getFinanceAccounts } from "@/lib/supabase/queries";
import { formatCurrency, formatDate, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { AlertCircle, AlertTriangle, CheckCircle2, Loader2, Trash2, Wrench } from "lucide-react";
import type { FinanceAccount, InventoryItem } from "@/lib/supabase/types";

type Action = "FAULT" | "TO_REPAIR" | "REPAIRED" | "WRITE_OFF";
type From = "working" | "faulty" | "repair";

interface LogRow {
  id: string;
  at: string;
  action: Action;
  qty: number;
  from_state: From | null;
  note: string | null;
  cost: number | null;
  by_name: string | null;
}

export function conditionCounts(i: InventoryItem) {
  const faulty = i.qty_faulty || 0;
  const repair = i.qty_repair || 0;
  const working = Math.max(0, i.quantity - faulty - repair);
  return { owned: i.quantity, working, faulty, repair, writtenOff: i.qty_written_off || 0, notWorking: faulty + repair };
}

const ACTIONS: { key: Action; label: string; icon: typeof Wrench; help: string }[] = [
  { key: "FAULT", label: "Report fault", icon: AlertTriangle, help: "Some stopped working." },
  { key: "TO_REPAIR", label: "Send for repair", icon: Wrench, help: "Faulty ones taken away or being fixed." },
  { key: "REPAIRED", label: "Mark repaired", icon: CheckCircle2, help: "Back in use." },
  { key: "WRITE_OFF", label: "Write off", icon: Trash2, help: "Beyond repair or gone. Removed from the count, kept in history." },
];

const HISTORY_TEXT: Record<Action, string> = {
  FAULT: "reported faulty",
  TO_REPAIR: "sent for repair",
  REPAIRED: "repaired",
  WRITE_OFF: "written off",
};

const STATE_LABEL: Record<From, string> = { working: "Working", faulty: "Faulty", repair: "Under repair" };

export function InventoryConditionDialog({
  item,
  onOpenChange,
  onChanged,
}: {
  item: InventoryItem;
  onOpenChange: (o: boolean) => void;
  onChanged: () => void;
}) {
  const [current, setCurrent] = useState(item);
  const c = conditionCounts(current);

  const [action, setAction] = useState<Action>(c.notWorking > 0 ? (c.repair > 0 ? "REPAIRED" : "TO_REPAIR") : "FAULT");
  const [from, setFrom] = useState<From>("faulty");
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState("");
  const [cost, setCost] = useState("");
  const [accountId, setAccountId] = useState("");
  const [accounts, setAccounts] = useState<FinanceAccount[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [history, setHistory] = useState<LogRow[] | null>(null);
  const [setupNeeded, setSetupNeeded] = useState(false);

  const loadHistory = async () => {
    try {
      const res = await fetch(`/api/inventory/condition?item_id=${current.id}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setHistory(json.history || []);
      setSetupNeeded(!!json.setupNeeded);
    } catch {
      setHistory([]);
    }
  };

  useEffect(() => {
    let alive = true;
    fetch(`/api/inventory/condition?item_id=${item.id}`)
      .then((r) => r.json())
      .then((json) => {
        if (!alive) return;
        setHistory(json.history || []);
        setSetupNeeded(!!json.setupNeeded);
      })
      .catch(() => { if (alive) setHistory([]); });
    getFinanceAccounts().then((a) => { if (alive) setAccounts(a); }).catch(() => {});
    return () => { alive = false; };
  }, [item.id]);

  // Which pile the units come from, and how many are available there
  const sourceOptions: From[] = useMemo(() => {
    if (action === "FAULT") return ["working"];
    if (action === "TO_REPAIR") return ["faulty"];
    if (action === "REPAIRED") return (["repair", "faulty"] as From[]).filter((f) => c[f] > 0);
    return (["faulty", "repair", "working"] as From[]).filter((f) => c[f] > 0);
  }, [action, c]);
  const source: From = sourceOptions.includes(from) ? from : sourceOptions[0] ?? "working";
  const available = sourceOptions.length ? c[source] : 0;
  const actionDisabled = (a: Action) =>
    a === "FAULT" ? c.working === 0
    : a === "TO_REPAIR" ? c.faulty === 0
    : a === "REPAIRED" ? c.notWorking === 0
    : c.owned === 0;

  const pickAction = (a: Action) => {
    setAction(a);
    setQty(1);
    setError("");
  };

  const submit = async () => {
    setError("");
    if (available < 1) { setError("Nothing to move for this action."); return; }
    if (qty < 1 || qty > available) { setError(`Enter a number from 1 to ${available}.`); return; }
    setSaving(true);
    try {
      const res = await fetch("/api/inventory/condition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          item_id: current.id,
          action,
          qty,
          from: source,
          note,
          cost: parseFloat(cost) || 0,
          account_id: accountId || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not save the change");
      setCurrent({ ...current, ...json.item });
      toast.success(
        `${current.name}: ${qty} ${HISTORY_TEXT[action]}${json.expenseRecorded ? `. ${formatCurrency(parseFloat(cost) || 0)} added to Accounting.` : ""}`,
      );
      setQty(1); setNote(""); setCost(""); setAccountId("");
      onChanged();
      loadHistory();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the change");
    } finally {
      setSaving(false);
    }
  };

  const showCost = action === "REPAIRED" || action === "TO_REPAIR";

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{current.name}</DialogTitle>
          <DialogDescription>{current.location} · {c.owned} {current.unit} owned</DialogDescription>
        </DialogHeader>

        {setupNeeded && (
          <div className="flex items-start gap-2 p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 text-sm">
            <AlertCircle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <span>Condition tracking isn&apos;t switched on yet. Run <code className="text-xs">migration-inventory-condition.sql</code> in Supabase first.</span>
          </div>
        )}

        {/* Counts */}
        <div className="grid grid-cols-3 gap-2">
          {([
            { k: "working", label: "Working", n: c.working, cls: "text-emerald-600" },
            { k: "faulty", label: "Faulty", n: c.faulty, cls: c.faulty ? "text-red-600" : "text-muted-foreground" },
            { k: "repair", label: "Under repair", n: c.repair, cls: c.repair ? "text-amber-600" : "text-muted-foreground" },
          ]).map((s) => (
            <div key={s.k} className="rounded-xl border border-border/60 bg-card p-3 text-center">
              <p className={cn("text-2xl font-bold tabular-nums", s.cls)}>{s.n}</p>
              <p className="text-[11px] text-muted-foreground">{s.label}</p>
            </div>
          ))}
        </div>
        {c.writtenOff > 0 && (
          <p className="text-xs text-muted-foreground -mt-1">{c.writtenOff} written off in the past (not counted above).</p>
        )}

        {/* What happened */}
        <div className="space-y-3 rounded-xl border border-border/60 p-4">
          <p className="text-sm font-semibold">What happened?</p>
          <div className="grid grid-cols-2 gap-2">
            {ACTIONS.map((a) => {
              const disabled = actionDisabled(a.key);
              return (
                <button
                  key={a.key}
                  type="button"
                  disabled={disabled}
                  onClick={() => pickAction(a.key)}
                  className={cn(
                    "flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    action === a.key ? "border-primary bg-primary/10 text-primary" : "border-border hover:bg-muted/50",
                    disabled && "opacity-40 cursor-not-allowed hover:bg-transparent",
                  )}
                >
                  <a.icon className="h-3.5 w-3.5 shrink-0" />
                  {a.label}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">{ACTIONS.find((a) => a.key === action)?.help}</p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {sourceOptions.length > 1 && (
              <div className="space-y-1.5">
                <Label className="text-xs">From</Label>
                <select
                  value={source}
                  onChange={(e) => { setFrom(e.target.value as From); setQty(1); }}
                  className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  {sourceOptions.map((f) => <option key={f} value={f}>{STATE_LABEL[f]} ({c[f]})</option>)}
                </select>
              </div>
            )}
            <div className="space-y-1.5">
              <Label className="text-xs">How many? <span className="text-muted-foreground font-normal">(max {available})</span></Label>
              <NumberStepper value={Math.min(qty, Math.max(1, available))} onChange={setQty} min={1} max={Math.max(1, available)} />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Note</Label>
            <Textarea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={action === "FAULT" ? "e.g. drum not spinning" : action === "WRITE_OFF" ? "e.g. motor burnt, not worth fixing" : "e.g. fixed by Kwame, new belt"}
            />
          </div>

          {showCost && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">Repair cost (GH₵, optional)</Label>
                <Input type="number" min="0" step="0.01" placeholder="0.00" value={cost} onChange={(e) => setCost(e.target.value)} className="h-9" />
              </div>
              {(parseFloat(cost) || 0) > 0 && (
                <div className="space-y-1.5">
                  <Label className="text-xs">Paid from</Label>
                  <select
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                  >
                    <option value="">Cash (no account)</option>
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </div>
              )}
              {(parseFloat(cost) || 0) > 0 && (
                <p className="sm:col-span-2 text-[11px] text-muted-foreground">Saved in Accounting as a Maintenance &amp; Repairs expense.</p>
              )}
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-sm text-red-600">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />{error}
            </div>
          )}

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Close</Button>
            <Button onClick={submit} disabled={saving || available < 1 || setupNeeded}>
              {saving ? <><Loader2 className="h-4 w-4 animate-spin mr-1.5" />Saving...</> : "Save"}
            </Button>
          </div>
        </div>

        {/* History */}
        <div className="space-y-2">
          <p className="text-sm font-semibold">History</p>
          {history === null ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground py-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />Loading history...
            </div>
          ) : history.length === 0 ? (
            <p className="text-xs text-muted-foreground">Nothing recorded yet.</p>
          ) : (
            <ul className="space-y-2">
              {history.map((h) => (
                <li key={h.id} className="text-xs border-l-2 border-border pl-3">
                  <p>
                    <span className="font-medium">{h.qty} {HISTORY_TEXT[h.action]}</span>
                    {h.action === "REPAIRED" || h.action === "WRITE_OFF" ? (h.from_state ? <span className="text-muted-foreground"> (was {STATE_LABEL[h.from_state].toLowerCase()})</span> : null) : null}
                    {h.cost ? <span className="text-muted-foreground"> · {formatCurrency(Number(h.cost))}</span> : null}
                  </p>
                  {h.note && <p className="text-muted-foreground">{h.note}</p>}
                  <p className="text-[10px] text-muted-foreground">{formatDate(h.at)} {formatTime(h.at)}{h.by_name ? ` · ${h.by_name}` : ""}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
