import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

export async function POST(request: NextRequest) {
  try {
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
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { full_name, phone, email } = await request.json();
    if (!full_name?.trim()) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }

    const service = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { cookies: { getAll: () => [], setAll: () => {} } },
    );

    const updates: Record<string, string | null> = { full_name: full_name.trim(), phone: phone || null };

    // Keep the auth login email in sync with the profile email. Without this the
    // two diverge and phone login + email 2FA break (they resolve the auth email).
    if (email?.trim()) {
      updates.email = email.trim();
      const { error: authErr } = await service.auth.admin.updateUserById(user.id, {
        email: email.trim(),
        email_confirm: true,
      });
      if (authErr) {
        return NextResponse.json({ error: "That email is already in use or invalid." }, { status: 400 });
      }
    }

    const { error } = await service
      .from("profiles")
      .update(updates)
      .eq("id", user.id);

    if (error) throw error;

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Update profile error:", error);
    return NextResponse.json({ error: "Failed to update profile" }, { status: 500 });
  }
}
