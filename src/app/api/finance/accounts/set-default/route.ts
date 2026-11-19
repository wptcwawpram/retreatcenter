import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { actorHeaders } from "@/lib/audit";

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

export async function POST(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id } = await request.json();
    if (!id) return NextResponse.json({ error: "Account ID required" }, { status: 400 });

    const supabase = serviceClient(user?.id);

    await supabase.from("finance_accounts").update({ is_default: false }).neq("id", id);
    await supabase.from("finance_accounts").update({ is_default: true }).eq("id", id);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Set default account error:", error);
    return NextResponse.json({ error: "Failed to set default" }, { status: 500 });
  }
}
