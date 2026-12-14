import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { actorHeaders } from "@/lib/audit";
import { errMessage } from "@/lib/errors";

async function getAuthUser() {
  const cookieStore = await cookies();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: (c) => {
          try { c.forEach(({ name, value, options }) => cookieStore.set(name, value, options)); } catch {}
        },
      },
    },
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

export async function POST(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id, updates } = await request.json();
    if (!id || !updates) return NextResponse.json({ error: "id and updates required" }, { status: 400 });

    const supabase = serviceClient(user?.id);

    // The total owned can't drop below what's marked faulty / under repair
    if (updates.quantity !== undefined) {
      const { data: cur } = await supabase.from("inventory_items").select("qty_faulty, qty_repair").eq("id", id).maybeSingle();
      const notWorking = ((cur as { qty_faulty?: number } | null)?.qty_faulty || 0) + ((cur as { qty_repair?: number } | null)?.qty_repair || 0);
      if (Number(updates.quantity) < notWorking) {
        return NextResponse.json({ error: `${notWorking} of these are faulty or under repair, so the total can't be less than ${notWorking}. Mark them repaired or written off first.` }, { status: 400 });
      }
    }
    // Condition counts only change through Report fault / Repair / Write off
    delete updates.qty_faulty; delete updates.qty_repair; delete updates.qty_written_off;

    const { error } = await supabase.from("inventory_items").update(updates).eq("id", id);
    if (error) throw error;

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Inventory update error:", error);
    const msg = errMessage(error) || "Failed to update item";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
