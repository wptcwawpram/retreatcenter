import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { errMessage } from "@/lib/errors";

// Read-only access to the audit log. Admins, or staff given "Audit Log" access.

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

function serviceClient() {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { cookies: { getAll: () => [], setAll: () => {} } },
  );
}

const PAGE_SIZE = 50;

export async function GET(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return NextResponse.json({ error: "Your session has expired. Please sign in again." }, { status: 401 });

    const supabase = serviceClient();
    const { data: me } = await supabase.from("profiles").select("role, dashboard_access").eq("id", user.id).maybeSingle();
    const role = (me as { role?: string } | null)?.role;
    const access = ((me as { dashboard_access?: string[] | null } | null)?.dashboard_access) || [];
    const allowed = role === "admin" || role === "super_admin" || access.includes("*") || access.includes("audit");
    if (!allowed) return NextResponse.json({ error: "Only administrators can view the audit log." }, { status: 403 });

    const sp = request.nextUrl.searchParams;
    const page = Math.max(1, Number(sp.get("page")) || 1);
    const table = sp.get("table");
    const action = sp.get("action");
    const actor = sp.get("actor");
    const source = sp.get("source");
    const record = sp.get("record");
    const q = (sp.get("q") || "").trim();
    const from = sp.get("from");
    const to = sp.get("to");

    let query = supabase
      .from("audit_logs")
      .select("*", { count: "exact" })
      .order("at", { ascending: false })
      .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
    if (table) query = query.eq("table_name", table);
    if (action) query = query.eq("action", action);
    if (actor) query = query.eq("actor_id", actor);
    if (source) query = query.eq("source", source);
    if (record) query = query.eq("record_id", record);
    if (from) query = query.gte("at", `${from}T00:00:00Z`);
    if (to) query = query.lte("at", `${to}T23:59:59Z`);
    if (q) {
      const safe = q.replace(/[%,()]/g, " ");
      query = query.or(`summary.ilike.%${safe}%,record_id.ilike.%${safe}%,actor_name.ilike.%${safe}%`);
    }

    const { data, error, count } = await query;
    if (error) {
      if (/does not exist|relation .*audit_logs/i.test(error.message)) {
        return NextResponse.json({ setupNeeded: true, rows: [], total: 0, pageSize: PAGE_SIZE, staff: [] });
      }
      throw new Error(error.message);
    }

    const { data: staff } = await supabase.from("profiles").select("id, full_name").order("full_name");

    return NextResponse.json({ rows: data || [], total: count || 0, pageSize: PAGE_SIZE, staff: staff || [] });
  } catch (error) {
    console.error("Audit log error:", error);
    return NextResponse.json({ error: errMessage(error) || "Could not load the audit log" }, { status: 500 });
  }
}
