import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { actorHeaders } from "@/lib/audit";
import { errMessage } from "@/lib/errors";

// Staff guest register. Runs server-side with the service role so it works for
// every signed-in staff role regardless of table policies, and gives clear errors.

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

const FIELDS = ["full_name", "phone", "email", "nationality", "id_type", "id_number", "address", "notes"] as const;

function clean(input: Record<string, unknown>) {
  const out: Record<string, string | null> = {};
  for (const f of FIELDS) {
    if (!(f in input)) continue;
    const v = typeof input[f] === "string" ? (input[f] as string).trim() : input[f] == null ? "" : String(input[f]);
    out[f] = v === "" ? null : v;
  }
  if ("nationality" in out && !out.nationality) out.nationality = "Ghanaian";
  return out;
}

export async function POST(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return NextResponse.json({ error: "Your session has expired. Please sign in again." }, { status: 401 });

    const guest = clean(await request.json());
    if (!guest.full_name || !guest.phone) {
      return NextResponse.json({ error: "Full name and phone are required." }, { status: 400 });
    }
    if (!guest.nationality) guest.nationality = "Ghanaian";

    const supabase = serviceClient(user?.id);
    const { data: existing } = await supabase
      .from("guests")
      .select("id, full_name")
      .eq("phone", guest.phone)
      .limit(1)
      .maybeSingle();
    if (existing) {
      return NextResponse.json(
        { error: `A guest with this phone is already registered (${existing.full_name}). Search for them in the list instead.` },
        { status: 409 },
      );
    }

    const { data, error } = await supabase.from("guests").insert(guest).select().single();
    if (error) throw new Error(error.message);
    return NextResponse.json({ success: true, guest: data });
  } catch (error) {
    console.error("Create guest error:", error);
    const msg = errMessage(error) || "Could not register the guest";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return NextResponse.json({ error: "Your session has expired. Please sign in again." }, { status: 401 });

    const body = await request.json();
    const id = body?.id as string | undefined;
    if (!id) return NextResponse.json({ error: "Guest id is required." }, { status: 400 });

    const updates = clean(body.updates || {});
    if ("full_name" in updates && !updates.full_name) return NextResponse.json({ error: "Full name is required." }, { status: 400 });
    if ("phone" in updates && !updates.phone) return NextResponse.json({ error: "Phone is required." }, { status: 400 });

    const supabase = serviceClient(user?.id);
    const { error } = await supabase.from("guests").update(updates).eq("id", id);
    if (error) throw new Error(error.message);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Update guest error:", error);
    const msg = errMessage(error) || "Could not update the guest";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
