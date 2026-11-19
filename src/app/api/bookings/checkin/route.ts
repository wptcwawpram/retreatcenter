import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { sendSms } from "@/lib/hubtel-sms";
import { notifyAdmin } from "@/lib/notify-admin";
import { renderMessage } from "@/lib/message-templates";
import { cookies } from "next/headers";
import { actorHeaders } from "@/lib/audit";

function createServiceClient(actorId?: string | null) {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { cookies: { getAll: () => [], setAll: () => {} }, global: { headers: actorHeaders(actorId) } },
  );
}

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

export async function POST(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return NextResponse.json({ error: "Your session has expired. Please sign in again." }, { status: 401 });

    const { booking_id, action, room_ids, silent } = await request.json();

    if (!booking_id || !action) {
      return NextResponse.json({ error: "Missing booking_id or action" }, { status: 400 });
    }

    const supabase = createServiceClient(user?.id);

    const { data: booking, error: fetchError } = await supabase
      .from("bookings")
      .select("*, guest:guests(*)")
      .eq("id", booking_id)
      .single();

    if (fetchError || !booking) {
      return NextResponse.json({ error: "Booking not found" }, { status: 404 });
    }

    // record = staff ticked "past stay, record only": no messages, stamp the
    //   booking's own dates, and leave today's room statuses alone.
    // quiet = no SMS / admin alert. Also automatic once the stay has ended, so an
    //   old booking never texts the guest.
    const todayStr = new Date().toISOString().split("T")[0];
    const record = !!silent;
    const quiet = record || String(booking.check_out).slice(0, 10) < todayStr;

    if (action === "checkin") {
      if (!["CONFIRMED", "PENDING"].includes(booking.status)) {
        return NextResponse.json({ error: `Cannot check in a booking with status: ${booking.status}` }, { status: 400 });
      }

      await supabase
        .from("bookings")
        .update({ status: "CHECKED_IN", checked_in_at: record ? `${String(booking.check_in).slice(0, 10)}T12:00:00Z` : new Date().toISOString() })
        .eq("id", booking_id);

      if (room_ids && room_ids.length > 0) {
        // Validate room types match the booking's expected room type
        const { data: existingAssigned } = await supabase
          .from("booking_rooms")
          .select("room:rooms(type)")
          .eq("booking_id", booking_id);
        const expectedType = (existingAssigned?.[0]?.room as { type?: string } | null)?.type;
        if (expectedType) {
          const suiteTypes = new Set(["SUITE_FAN", "SUITE_AC"]);
          const { data: selectedRoomData } = await supabase
            .from("rooms")
            .select("id, type")
            .in("id", room_ids);
          const wrongType = (selectedRoomData || []).find((r) => {
            // Suite (Fan) and Suite (AC) bookings can use either physical suite room
            if (suiteTypes.has(expectedType) && suiteTypes.has(r.type)) return false;
            return r.type !== expectedType;
          });
          if (wrongType) {
            return NextResponse.json({ error: `Room type mismatch: this booking requires ${expectedType.replace(/_/g, " ")} rooms. Please select the correct room type.` }, { status: 400 });
          }
        }

        // A past stay must not mark rooms occupied today (someone else may be in them)
        if (!record) {
          await supabase
            .from("rooms")
            .update({ status: "OCCUPIED" })
            .in("id", room_ids);
        }

        const existingRooms = await supabase
          .from("booking_rooms")
          .select("room_id")
          .eq("booking_id", booking_id);

        const existingIds = new Set((existingRooms.data || []).map((r) => r.room_id));
        const newRoomIds = room_ids.filter((id: string) => !existingIds.has(id));

        if (newRoomIds.length > 0) {
          await supabase.from("booking_rooms").insert(
            newRoomIds.map((room_id: string) => ({ booking_id, room_id })),
          );
        }

        // Keep bookings.room_ids in sync so the calendar reflects the assignment
        const allAssigned = Array.from(new Set([...(existingRooms.data || []).map((r) => r.room_id), ...room_ids]));
        await supabase.from("bookings").update({ room_ids: allAssigned }).eq("id", booking_id);
      }

      const guest = booking.guest;
      if (guest?.phone && !quiet) {
        const checkOutFmt = new Date(booking.check_out).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
        const balanceNote = booking.balance > 0 ? `Outstanding balance: GH₵${booking.balance}. ` : "";
        renderMessage("msg_checkin_welcome", { guest_name: guest.full_name, check_out: checkOutFmt, balance_note: balanceNote })
          .then((msg) => sendSms({ to: guest.phone, message: msg }))
          .catch((err) => console.error("Check-in SMS failed:", err));
      }

      if (!quiet) notifyAdmin({
        type: "booking",
        subject: `Check-in: ${booking.reference}`,
        message: `${guest?.full_name || "Guest"} has been checked in for booking ${booking.reference}.`,
      }).catch(() => {});

      return NextResponse.json({ success: true, status: "CHECKED_IN" });
    }

    if (action === "checkout") {
      if (booking.status !== "CHECKED_IN") {
        return NextResponse.json({ error: `Cannot check out a booking with status: ${booking.status}` }, { status: 400 });
      }

      await supabase
        .from("bookings")
        .update({ status: "CHECKED_OUT", checked_out_at: record ? `${String(booking.check_out).slice(0, 10)}T12:00:00Z` : new Date().toISOString() })
        .eq("id", booking_id);

      const { data: bookingRooms } = await supabase
        .from("booking_rooms")
        .select("room_id")
        .eq("booking_id", booking_id);

      if (!record && bookingRooms && bookingRooms.length > 0) {
        const roomIds = bookingRooms.map((r) => r.room_id);
        await supabase
          .from("rooms")
          .update({ status: "CLEANING" })
          .in("id", roomIds);
      }

      const guest = booking.guest;
      if (guest?.phone && !quiet) {
        const balanceNote = booking.balance > 0 ? `Please note your outstanding balance of GH₵${booking.balance}. ` : "";
        renderMessage("msg_checkout_farewell", { guest_name: guest.full_name, balance_note: balanceNote })
          .then((msg) => sendSms({ to: guest.phone, message: msg }))
          .catch((err) => console.error("Check-out SMS failed:", err));
      }

      if (!quiet) notifyAdmin({
        type: "booking",
        subject: `Check-out: ${booking.reference}`,
        message: `${guest?.full_name || "Guest"} has checked out from booking ${booking.reference}.${booking.balance > 0 ? ` Outstanding balance: GH₵${booking.balance}.` : ""}`,
      }).catch(() => {});

      return NextResponse.json({ success: true, status: "CHECKED_OUT" });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (error) {
    console.error("Check-in/out error:", error);
    return NextResponse.json({ error: "Operation failed" }, { status: 500 });
  }
}
