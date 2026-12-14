import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { selectionHasApartment, checkApartment } from "@/lib/holy-family";
import { actorHeaders } from "@/lib/audit";
import { errMessage } from "@/lib/errors";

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

// Columns added by migration-booking-discount.sql — dropped automatically if the
// migration hasn't been run yet so the rest of the edit still saves.
const OPTIONAL_COLUMNS = ["room_amount", "subtotal", "discount_type", "discount_value", "discount_amount", "selection"];

export async function PATCH(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id, updates } = await request.json();
    if (!id || !updates) return NextResponse.json({ error: "id and updates are required" }, { status: 400 });

    const supabase = serviceClient(user?.id);

    // Holy Family Apartment: reserve all its rooms when chosen, release them when removed
    if ("selection" in updates) {
      const { data: current } = await supabase
        .from("bookings")
        .select("room_ids, selection, check_in, check_out")
        .eq("id", id)
        .single();
      const wasApt = selectionHasApartment(current?.selection);
      const isApt = selectionHasApartment(updates.selection);
      if (wasApt !== isApt || isApt) {
        const checkIn = updates.check_in || current?.check_in;
        const checkOut = updates.check_out || current?.check_out;
        const apt = await checkApartment(supabase, checkIn, checkOut, id);
        const hfIds = new Set(apt.roomIds);
        const others = ((current?.room_ids as string[]) || []).filter((r) => !hfIds.has(r));
        if (isApt) {
          if (!apt.available) {
            return NextResponse.json({ error: "The Holy Family Apartment is not available for those dates (one of its rooms is already booked)." }, { status: 409 });
          }
          updates.room_ids = [...others, ...apt.roomIds];
        } else {
          updates.room_ids = others;
        }
        // keep the check-in junction table in step
        await supabase.from("booking_rooms").delete().eq("booking_id", id).then(() => {}, () => {});
        if (updates.room_ids.length) {
          await supabase.from("booking_rooms")
            .insert((updates.room_ids as string[]).map((room_id) => ({ booking_id: id, room_id })))
            .then(() => {}, () => {});
        }
      }
    }

    const doUpdate = async (payload: Record<string, unknown>) =>
      supabase.from("bookings").update(payload).eq("id", id).select().single();

    let { data, error } = await doUpdate(updates);

    // If a new column doesn't exist yet, strip the optional columns and retry
    if (error && /column/i.test(error.message)) {
      const stripped = { ...updates };
      for (const col of OPTIONAL_COLUMNS) delete stripped[col];
      ({ data, error } = await doUpdate(stripped));
    }

    if (error) throw error;
    return NextResponse.json({ success: true, data });
  } catch (error) {
    console.error("Update booking error:", error);
    const msg = errMessage(error) || "Failed to update booking";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
