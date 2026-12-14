import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { actorHeaders } from "@/lib/audit";
import { errMessage } from "@/lib/errors";

// Track how many of an item actually work: report faults, send for repair,
// mark repaired, write off. Each action is logged with who/when/note/cost.

async function getAuthUser() {
  const cookieStore = await cookies();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { cookies: { getAll: () => cookieStore.getAll(), setAll: (c) => { try { c.forEach(({ name, value, options }) => cookieStore.set(name, value, options)); } catch {} } } },
  );
  const { data: { user } } = await supabase.auth.getUser();
  return user;
}

function serviceClient(actorId?: string | null) {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { cookies: { getAll: () => [], setAll: () => {} }, global: { headers: actorHeaders(actorId) } },
  );
}

const SETUP_MSG = "Condition tracking isn't switched on yet. Run migration-inventory-condition.sql in Supabase (SQL Editor).";
const isMissingSetup = (m: string) => /qty_faulty|qty_repair|qty_written_off|inventory_condition_log|does not exist|schema cache/i.test(m);

type Item = { id: string; name: string; quantity: number; qty_faulty: number; qty_repair: number; qty_written_off: number };
type From = "working" | "faulty" | "repair";
const ACTIONS = ["FAULT", "TO_REPAIR", "REPAIRED", "WRITE_OFF"] as const;
type Action = (typeof ACTIONS)[number];

export async function GET(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return NextResponse.json({ error: "Your session has expired. Please sign in again." }, { status: 401 });
    const itemId = request.nextUrl.searchParams.get("item_id");
    if (!itemId) return NextResponse.json({ error: "item_id is required" }, { status: 400 });

    const supabase = serviceClient();
    const { data, error } = await supabase
      .from("inventory_condition_log")
      .select("*")
      .eq("item_id", itemId)
      .order("at", { ascending: false })
      .limit(100);
    if (error) {
      if (isMissingSetup(error.message)) return NextResponse.json({ setupNeeded: true, history: [] });
      throw error;
    }
    return NextResponse.json({ history: data || [] });
  } catch (error) {
    console.error("Inventory condition history error:", error);
    return NextResponse.json({ error: errMessage(error) || "Could not load the history" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return NextResponse.json({ error: "Your session has expired. Please sign in again." }, { status: 401 });

    const body = await request.json();
    const action = body.action as Action;
    const qty = Math.floor(Number(body.qty));
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
    const cost = Math.max(0, Number(body.cost) || 0);
    if (!body.item_id || !ACTIONS.includes(action)) return NextResponse.json({ error: "Choose what happened." }, { status: 400 });
    if (!Number.isFinite(qty) || qty < 1) return NextResponse.json({ error: "Enter how many (at least 1)." }, { status: 400 });

    const supabase = serviceClient(user.id);
    const { data: raw, error: getErr } = await supabase
      .from("inventory_items")
      .select("id, name, quantity, qty_faulty, qty_repair, qty_written_off")
      .eq("id", body.item_id)
      .single();
    if (getErr) {
      if (isMissingSetup(getErr.message)) return NextResponse.json({ error: SETUP_MSG }, { status: 409 });
      return NextResponse.json({ error: "Item not found." }, { status: 404 });
    }
    const item = raw as Item;
    const faulty = item.qty_faulty || 0;
    const repair = item.qty_repair || 0;
    const working = Math.max(0, item.quantity - faulty - repair);
    const avail: Record<From, number> = { working, faulty, repair };

    let from: From;
    if (action === "FAULT") from = "working";
    else if (action === "TO_REPAIR") from = "faulty";
    else if (action === "REPAIRED") from = body.from === "faulty" ? "faulty" : body.from === "repair" ? "repair" : repair > 0 ? "repair" : "faulty";
    else from = body.from === "working" || body.from === "faulty" || body.from === "repair" ? body.from : faulty > 0 ? "faulty" : repair > 0 ? "repair" : "working";

    const label: Record<From, string> = { working: "working", faulty: "faulty", repair: "under repair" };
    if (qty > avail[from]) {
      return NextResponse.json({ error: `Only ${avail[from]} ${label[from]}. You can't move ${qty}.` }, { status: 400 });
    }

    const next = { quantity: item.quantity, qty_faulty: faulty, qty_repair: repair, qty_written_off: item.qty_written_off || 0 };
    const take = (f: From) => { if (f === "faulty") next.qty_faulty -= qty; if (f === "repair") next.qty_repair -= qty; };
    if (action === "FAULT") next.qty_faulty += qty;
    if (action === "TO_REPAIR") { next.qty_faulty -= qty; next.qty_repair += qty; }
    if (action === "REPAIRED") take(from);
    if (action === "WRITE_OFF") { take(from); next.quantity -= qty; next.qty_written_off += qty; }

    // Only apply if nobody changed the counts in the meantime
    const { data: updated, error: upErr } = await supabase
      .from("inventory_items")
      .update(next)
      .eq("id", item.id)
      .eq("quantity", item.quantity)
      .eq("qty_faulty", faulty)
      .eq("qty_repair", repair)
      .select("id");
    if (upErr) throw upErr;
    if (!updated || updated.length === 0) {
      return NextResponse.json({ error: "Someone else just changed this item. Close and try again." }, { status: 409 });
    }

    const { data: prof } = await supabase.from("profiles").select("full_name").eq("id", user.id).maybeSingle();
    const byName = (prof as { full_name?: string } | null)?.full_name ?? null;

    const { error: logErr } = await supabase.from("inventory_condition_log").insert({
      item_id: item.id, action, qty, from_state: from, note: note || null, cost: cost || null, by_id: user.id, by_name: byName,
    });
    if (logErr) console.error("Condition log insert failed:", logErr);

    // Repair cost goes into Accounting as an expense
    let expenseRecorded = false;
    if (cost > 0) {
      const { data: cat } = await supabase.from("finance_categories").select("id").eq("type", "EXPENSE").ilike("name", "Maintenance%").limit(1).maybeSingle();
      const verb = action === "WRITE_OFF" ? "Write-off" : "Repair";
      const fin: Record<string, unknown> = {
        type: "EXPENSE",
        category: "Maintenance & Repairs",
        category_id: (cat as { id?: string } | null)?.id ?? null,
        description: `${verb}: ${item.name}${qty > 1 ? ` x${qty}` : ""}${note ? ` - ${note}` : ""}`.slice(0, 300),
        amount: cost,
        date: new Date().toISOString().split("T")[0],
        recorded_by: user.id,
        account_id: body.account_id || null,
      };
      let { error: finErr } = await supabase.from("finance_records").insert(fin);
      if (finErr && /column/i.test(finErr.message)) {
        delete fin.category_id; delete fin.account_id;
        ({ error: finErr } = await supabase.from("finance_records").insert(fin));
      }
      if (finErr) console.error("Repair expense failed:", finErr);
      else {
        expenseRecorded = true;
        if (body.account_id) {
          const { data: acct } = await supabase.from("finance_accounts").select("balance").eq("id", body.account_id).single();
          if (acct) {
            await supabase.from("finance_accounts")
              .update({ balance: Number((acct as { balance: number }).balance) - cost, updated_at: new Date().toISOString() })
              .eq("id", body.account_id);
          }
        }
      }
    }

    return NextResponse.json({ success: true, item: { ...item, ...next }, expenseRecorded });
  } catch (error) {
    console.error("Inventory condition error:", error);
    const msg = errMessage(error);
    if (isMissingSetup(msg)) return NextResponse.json({ error: SETUP_MSG }, { status: 409 });
    return NextResponse.json({ error: msg || "Could not save the change" }, { status: 500 });
  }
}
