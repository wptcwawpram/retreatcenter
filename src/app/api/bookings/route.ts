import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { notifyAdmin } from "@/lib/notify-admin";
import { selectionHasApartment, checkApartment } from "@/lib/holy-family";

// Use service role key so public booking form can insert without auth
function createServiceClient() {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { cookies: { getAll: () => [], setAll: () => {} } },
  );
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { guest, booking, source: bookingSource } = body;

    if (!guest?.full_name || !guest?.phone || !booking?.check_in || !booking?.check_out) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    const supabase = createServiceClient();

    // Holy Family Apartment = whole building: reserve all its rooms, or refuse if any is taken
    let reservedRoomIds: string[] = Array.isArray(booking.room_ids) ? booking.room_ids : [];
    if (selectionHasApartment(booking.selection)) {
      const apt = await checkApartment(supabase, booking.check_in, booking.check_out);
      if (!apt.available) {
        return NextResponse.json({ error: "Sorry, the Holy Family Apartment is not available for those dates. Please choose different dates or another room." }, { status: 409 });
      }
      reservedRoomIds = Array.from(new Set([...reservedRoomIds, ...apt.roomIds]));
    }

    // 1. Find or create guest
    let guestRecord;
    const { data: existing } = await supabase
      .from("guests")
      .select("*")
      .eq("phone", guest.phone)
      .maybeSingle();

    if (existing) {
      guestRecord = existing;
      // Update name/email if provided
      await supabase
        .from("guests")
        .update({ full_name: guest.full_name, email: guest.email || existing.email })
        .eq("id", existing.id);
    } else {
      const { data, error } = await supabase
        .from("guests")
        .insert({
          full_name: guest.full_name,
          email: guest.email || null,
          phone: guest.phone,
          id_type: guest.id_type || null,
          id_number: guest.id_number || null,
          nationality: guest.nationality || "Ghanaian",
        })
        .select()
        .single();
      if (error) throw error;
      guestRecord = data;
    }

    // 2. Create booking (NO SMS here — SMS is sent only after payment succeeds)
    const totalAmount = Number(booking.total_amount) || 0;
    const baseInsert = {
      guest_id: guestRecord.id,
      room_ids: reservedRoomIds,
      check_in: booking.check_in,
      check_out: booking.check_out,
      nights: booking.nights || 1,
      adults: booking.adults || 1,
      children: booking.children || 0,
      total_amount: totalAmount,
      paid_amount: 0,
      balance: totalAmount,
      status: "PENDING",
      booking_type: booking.booking_type || "INDIVIDUAL",
      special_requests: booking.special_requests || null,
      hall_id: booking.hall_id || null,
      hall_days: booking.hall_days || 0,
      hall_amount: booking.hall_amount || 0,
      payment_status: "UNPAID",
      source: bookingSource || "WEBSITE",
    };
    // Optional columns from migration-booking-discount.sql — dropped on retry if absent
    const fullInsert = {
      ...baseInsert,
      room_amount: Number(booking.room_amount) || 0,
      subtotal: Number(booking.subtotal) || totalAmount,
      discount_type: booking.discount_type || null,
      discount_value: Number(booking.discount_value) || 0,
      discount_amount: Number(booking.discount_amount) || 0,
      selection: booking.selection || null,
    };

    let bookingRecord;
    {
      const { data, error } = await supabase.from("bookings").insert(fullInsert).select().single();
      if (error && /column/i.test(error.message)) {
        const { data: d2, error: e2 } = await supabase.from("bookings").insert(baseInsert).select().single();
        if (e2) throw e2;
        bookingRecord = d2;
      } else if (error) {
        throw error;
      } else {
        bookingRecord = data;
      }
    }

    // Mirror reserved rooms into the junction table used by check-in
    if (reservedRoomIds.length > 0) {
      await supabase
        .from("booking_rooms")
        .insert(reservedRoomIds.map((room_id) => ({ booking_id: bookingRecord.id, room_id })))
        .then(() => {}, () => {});
    }

    // 3. Notify admin (non-blocking) - income is only recorded when payment is actually received
    notifyAdmin({
      type: "booking",
      subject: `New Booking: ${bookingRecord.reference}`,
      message: `${guest.full_name} booked ${booking.booking_type || "INDIVIDUAL"} for ${booking.check_in} to ${booking.check_out}. Total: GH₵${totalAmount}. Phone: ${guest.phone}`,
    }).catch(() => {});

    // 5. Initialize Paystack payment so frontend can open inline popup
    const paystackKey = process.env.PAYSTACK_SECRET_KEY;
    let paymentAccessCode: string | null = null;
    let paymentReference: string | null = null;

    const depositAmount = Math.ceil(totalAmount * 0.3);
    if (paystackKey && depositAmount > 0 && guest.email) {
      try {
        const payRef = `PAY-${bookingRecord.reference}-${Date.now()}`;
        const origin = request.nextUrl.origin;
        const payRes = await fetch("https://api.paystack.co/transaction/initialize", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${paystackKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            email: guest.email,
            amount: Math.round(depositAmount * 100), // pesewas
            reference: payRef,
            callback_url: `${origin}/booking/payment-callback`,
            currency: "GHS",
            metadata: {
              booking_reference: bookingRecord.reference,
              guest_name: guest.full_name,
              guest_phone: guest.phone,
              check_in: booking.check_in,
              check_out: booking.check_out,
              custom_fields: [
                { display_name: "Booking Reference", variable_name: "booking_ref", value: bookingRecord.reference },
                { display_name: "Guest Name", variable_name: "guest_name", value: guest.full_name },
              ],
            },
          }),
        });
        const payData = await payRes.json();
        if (payData.status && payData.data) {
          paymentAccessCode = payData.data.access_code;
          paymentReference = payData.data.reference;
          // Persist the reference so admins can re-check this payment later
          await supabase.from("bookings").update({ payment_reference: payRef }).eq("id", bookingRecord.id).then(() => {}, () => {});
        }
      } catch (payError) {
        console.error("Paystack init failed (non-blocking):", payError);
      }
    }

    return NextResponse.json({
      success: true,
      booking: {
        id: bookingRecord.id,
        reference: bookingRecord.reference,
        total_amount: totalAmount,
        deposit: depositAmount,
      },
      payment: paymentAccessCode
        ? { access_code: paymentAccessCode, reference: paymentReference }
        : null,
    });
  } catch (error: unknown) {
    console.error("Booking creation error:", error);
    const message = error instanceof Error ? error.message : "Failed to create booking";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
