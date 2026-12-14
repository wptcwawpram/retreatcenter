import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { actorHeaders } from "@/lib/audit";
import { notifyAdmin } from "@/lib/notify-admin";
import { selectionHasApartment, checkApartment } from "@/lib/holy-family";
import { errMessage } from "@/lib/errors";

// Use service role key so public booking form can insert without auth
function createServiceClient(actorId?: string | null, source?: string) {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { cookies: { getAll: () => [], setAll: () => {} }, global: { headers: actorHeaders(actorId, source) } },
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

const RECORD_STATUSES = ["CHECKED_OUT", "CHECKED_IN", "CONFIRMED", "CANCELLED"];
const PAY_METHODS = ["CASH", "MOBILE_MONEY", "CARD", "BANK_TRANSFER"];

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { guest, booking, source: bookingSource } = body;

    // "Past record" from the dashboard: an old stay entered for the books.
    // Staff only. No SMS, no admin alert, no payment link, no availability refusal.
    const recordOnly = body.record_only && typeof body.record_only === "object" ? body.record_only : null;
    // Staff creating a booking from the dashboard are signed in; website guests are not.
    const staffUser = await getAuthUser().catch(() => null);
    const recordUserId: string | null = staffUser?.id ?? null;
    if (recordOnly) {
      if (!staffUser) return NextResponse.json({ error: "Your session has expired. Please sign in again." }, { status: 401 });
      if (!RECORD_STATUSES.includes(recordOnly.status)) {
        return NextResponse.json({ error: "Choose a valid stay status for the past record." }, { status: 400 });
      }
    }

    if (!guest?.full_name || !guest?.phone || !booking?.check_in || !booking?.check_out) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    const supabase = createServiceClient(recordUserId, recordUserId ? undefined : "website");

    // Holy Family Apartment = whole building: reserve all its rooms, or refuse if any is taken
    let reservedRoomIds: string[] = Array.isArray(booking.room_ids) ? booking.room_ids : [];
    if (selectionHasApartment(booking.selection)) {
      const apt = await checkApartment(supabase, booking.check_in, booking.check_out);
      if (!apt.available && !recordOnly) {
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
    let enteredByName: string | null = null;
    if (recordOnly && recordUserId) {
      const { data: prof } = await supabase.from("profiles").select("full_name").eq("id", recordUserId).maybeSingle();
      enteredByName = (prof as { full_name?: string } | null)?.full_name ?? null;
    }
    const totalAmount = Number(booking.total_amount) || 0;
    const recordPaid = recordOnly ? Math.min(Math.max(Number(recordOnly.paid_amount) || 0, 0), totalAmount) : 0;
    const recordStatus = recordOnly?.status as string | undefined;
    const baseInsert: Record<string, unknown> = {
      guest_id: guestRecord.id,
      room_ids: reservedRoomIds,
      check_in: booking.check_in,
      check_out: booking.check_out,
      nights: booking.nights || 1,
      adults: booking.adults || 1,
      children: booking.children || 0,
      total_amount: totalAmount,
      paid_amount: recordPaid,
      balance: Math.max(0, totalAmount - recordPaid),
      status: recordStatus || "PENDING",
      booking_type: booking.booking_type || "INDIVIDUAL",
      special_requests: booking.special_requests || null,
      hall_id: booking.hall_id || null,
      hall_days: booking.hall_days || 0,
      hall_amount: booking.hall_amount || 0,
      payment_status: recordPaid <= 0 ? "UNPAID" : recordPaid >= totalAmount ? "PAID" : "PARTIAL",
      source: bookingSource || "WEBSITE",
    };
    if (recordOnly) {
      // The booking shows the date it was actually made, not the day it was typed in.
      // When it was entered (and by whom) is kept in selection.pastRecord + the audit log.
      const bookedOn = /^\d{4}-\d{2}-\d{2}$/.test(String(recordOnly.booked_on || "")) ? String(recordOnly.booked_on) : booking.check_in;
      baseInsert.created_at = `${bookedOn}T12:00:00Z`;
      // Stamp the stay's own dates, not today
      if (recordStatus === "CHECKED_IN" || recordStatus === "CHECKED_OUT") baseInsert.checked_in_at = `${booking.check_in}T12:00:00Z`;
      if (recordStatus === "CHECKED_OUT") baseInsert.checked_out_at = `${booking.check_out}T12:00:00Z`;
    }
    // Optional columns from migration-booking-discount.sql — dropped on retry if absent
    const fullInsert = {
      ...baseInsert,
      room_amount: Number(booking.room_amount) || 0,
      subtotal: Number(booking.subtotal) || totalAmount,
      discount_type: booking.discount_type || null,
      discount_value: Number(booking.discount_value) || 0,
      discount_amount: Number(booking.discount_amount) || 0,
      selection: booking.selection || recordOnly
        ? {
            ...(booking.selection || {}),
            ...(recordOnly ? { pastRecord: { entered_at: new Date().toISOString(), entered_by: recordUserId, entered_by_name: enteredByName } } : {}),
          }
        : null,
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

    if (recordOnly) {
      // Payment already received at the time: log it on its own date so Payments
      // and Accounting are complete. Not added to any account balance (that money
      // was handled back then). Nothing is sent to anyone.
      if (recordPaid > 0) {
        const method = PAY_METHODS.includes(recordOnly.method) ? recordOnly.method : "CASH";
        const paidOn = /^\d{4}-\d{2}-\d{2}$/.test(String(recordOnly.paid_on || "")) ? String(recordOnly.paid_on) : booking.check_in;
        const { data: payment, error: payErr } = await supabase
          .from("payments")
          .insert({
            booking_id: bookingRecord.id,
            amount: recordPaid,
            method,
            status: "COMPLETED",
            reference: `REC-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            notes: "Past record entered by staff",
            recorded_by: recordUserId,
            created_at: `${paidOn}T12:00:00Z`,
          })
          .select()
          .single();
        if (payErr) console.error("Past record payment error:", payErr);
        const fin: Record<string, unknown> = {
          type: "INCOME",
          category: "Booking Payment",
          description: `${method} payment for booking ${bookingRecord.reference} (${guest.full_name}) - past record`,
          amount: recordPaid,
          date: paidOn,
          booking_id: bookingRecord.id,
          account_id: null,
          reference: bookingRecord.reference,
          payment_method: method,
          recorded_by: recordUserId,
          payment_id: payment?.id || null,
        };
        const { error: finErr } = await supabase.from("finance_records").insert(fin);
        if (finErr && /column/i.test(finErr.message)) {
          delete fin.payment_id;
          await supabase.from("finance_records").insert(fin);
        } else if (finErr) {
          console.error("Past record finance error:", finErr);
        }
      }
      return NextResponse.json({
        success: true,
        booking: { id: bookingRecord.id, reference: bookingRecord.reference, total_amount: totalAmount, deposit: 0 },
        payment: null,
      });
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
    const message = errMessage(error) || "Failed to create booking";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
