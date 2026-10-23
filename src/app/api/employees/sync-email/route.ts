import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

// Admin edits a staff email: update BOTH the auth login email and the profile
// email so they never diverge (divergence breaks phone login + email 2FA).
export async function POST(request: NextRequest) {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { cookies: { getAll: () => cookieStore.getAll(), setAll: (c) => { try { c.forEach(({ name, value, options }) => cookieStore.set(name, value, options)); } catch {} } } },
    );
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const service = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { cookies: { getAll: () => [], setAll: () => {} } },
    );

    // Caller must be an admin / super_admin
    const { data: me } = await service.from("profiles").select("role").eq("id", user.id).maybeSingle();
    if (!me || !["admin", "super_admin"].includes(me.role)) {
      return NextResponse.json({ error: "Not allowed" }, { status: 403 });
    }

    const { id, email } = await request.json();
    if (!id || !email?.trim()) {
      return NextResponse.json({ error: "id and email are required" }, { status: 400 });
    }
    const clean = email.trim();

    // Only a super_admin may edit a super_admin's email
    const { data: target } = await service.from("profiles").select("role").eq("id", id).maybeSingle();
    if (target?.role === "super_admin" && me.role !== "super_admin") {
      return NextResponse.json({ error: "Not allowed to edit this account" }, { status: 403 });
    }

    const { error: authErr } = await service.auth.admin.updateUserById(id, { email: clean, email_confirm: true });
    if (authErr) {
      return NextResponse.json({ error: "That email is already in use or invalid." }, { status: 400 });
    }

    await service.from("profiles").update({ email: clean }).eq("id", id);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Sync email error:", error);
    return NextResponse.json({ error: "Failed to update email" }, { status: 500 });
  }
}
