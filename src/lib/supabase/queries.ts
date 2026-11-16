import { createClient } from "./client";
import type {
  Room,
  Guest,
  Booking,
  Payment,
  HousekeepingTask,
  Complaint,
  InventoryItem,
  Event,
  FinanceRecord,
  FinanceAccount,
  FinanceCategory,
  FinanceTransfer,
  Profile,
} from "./types";

async function adminDelete(table: string, id: string) {
  const res = await fetch("/api/admin/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ table, id }),
  });
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.error || "Delete failed");
  }
}

function supabase() {
  return createClient();
}

// ═══════════════════════════════════════════════════════════════
// ROOMS
// ═══════════════════════════════════════════════════════════════

export async function getRooms() {
  const { data, error } = await supabase()
    .from("rooms")
    .select("*")
    .order("number");
  if (error) throw error;
  return data as Room[];
}

export async function getRoomById(id: string) {
  const { data, error } = await supabase()
    .from("rooms")
    .select("*")
    .eq("id", id)
    .single();
  if (error) throw error;
  return data as Room;
}

export async function createRoom(room: Omit<Room, "id" | "created_at" | "updated_at" | "display_order"> & { display_order?: number | null }) {
  const { data, error } = await supabase()
    .from("rooms")
    .insert(room)
    .select()
    .single();
  if (error) throw error;
  return data as Room;
}

export async function updateRoom(id: string, updates: Partial<Omit<Room, "id" | "created_at" | "updated_at">>) {
  const res = await fetch("/api/rooms/update", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, updates }),
  });
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.error || "Update failed");
  }
}

export async function updateRoomStatus(id: string, status: Room["status"]) {
  const res = await fetch("/api/rooms/update", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, updates: { status } }),
  });
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.error || "Status update failed");
  }
}

export async function deleteRoom(id: string) {
  await adminDelete("rooms", id);
}

// ═══════════════════════════════════════════════════════════════
// GUESTS
// ═══════════════════════════════════════════════════════════════

export async function getGuests() {
  const { data, error } = await supabase()
    .from("guests")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data as Guest[];
}

// Guest writes go through /api/guests (server, service role) so they work for
// every staff role and return readable errors.
export async function createGuest(guest: Omit<Guest, "id" | "created_at" | "updated_at">) {
  const res = await fetch("/api/guests", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(guest),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || "Could not register the guest");
  return json.guest as Guest;
}

export async function updateGuest(id: string, updates: Partial<Omit<Guest, "id" | "created_at" | "updated_at">>) {
  const res = await fetch("/api/guests", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, updates }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || "Could not update the guest");
}

export async function deleteGuest(id: string) {
  await adminDelete("guests", id);
}

export async function getGuestByPhone(phone: string) {
  const { data } = await supabase()
    .from("guests")
    .select("*")
    .eq("phone", phone)
    .maybeSingle();
  return data as Guest | null;
}

// ═══════════════════════════════════════════════════════════════
// BOOKINGS
// ═══════════════════════════════════════════════════════════════

export async function getBookings() {
  const { data, error } = await supabase()
    .from("bookings")
    .select("*, guest:guests(*)")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data as (Booking & { guest: Guest })[];
}

// Bookings with room assignments merged from both stores (array + junction),
// so the calendar reflects rooms assigned directly or at check-in.
export async function getBookingsWithRooms() {
  const client = supabase();
  const { data, error } = await client
    .from("bookings")
    .select("*, guest:guests(*), booking_rooms(room_id)")
    .order("created_at", { ascending: false });
  if (error) {
    // Fallback if booking_rooms relationship isn't available
    const res = await client.from("bookings").select("*, guest:guests(*)").order("created_at", { ascending: false });
    if (res.error) throw res.error;
    return (res.data || []) as (Booking & { guest: Guest })[];
  }
  return (data || []).map((b: Record<string, unknown>) => {
    const arrayIds = Array.isArray(b.room_ids) ? (b.room_ids as string[]) : [];
    const junctionIds = Array.isArray(b.booking_rooms)
      ? (b.booking_rooms as { room_id: string }[]).map((r) => r.room_id)
      : [];
    const merged = Array.from(new Set([...arrayIds, ...junctionIds]));
    return { ...b, room_ids: merged } as unknown as Booking & { guest: Guest };
  });
}

export async function assignBookingRooms(bookingId: string, roomIds: string[]) {
  const res = await fetch("/api/bookings/assign-rooms", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ booking_id: bookingId, room_ids: roomIds }),
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.error || "Failed to assign rooms");
  }
  return (await res.json()).room_ids as string[];
}

export async function getBookingByReference(reference: string) {
  const { data, error } = await supabase()
    .from("bookings")
    .select("*, guest:guests(*)")
    .eq("reference", reference)
    .single();
  if (error) throw error;
  return data as Booking & { guest: Guest };
}

export async function createBooking(booking: Omit<Booking, "id" | "reference" | "created_at" | "updated_at">) {
  const { data, error } = await supabase()
    .from("bookings")
    .insert(booking)
    .select()
    .single();
  if (error) throw error;
  return data as Booking;
}

export async function updateBookingStatus(id: string, status: Booking["status"]) {
  const { error } = await supabase()
    .from("bookings")
    .update({ status })
    .eq("id", id);
  if (error) throw error;
}

export async function updateBooking(id: string, updates: Partial<Omit<Booking, "id" | "reference" | "created_at" | "updated_at">>) {
  const { error } = await supabase()
    .from("bookings")
    .update(updates)
    .eq("id", id);
  if (error) throw error;
}

// Full edit save — routes through a resilient service-role API that drops the
// discount/selection columns if the migration hasn't been run yet.
export async function updateBookingFull(id: string, updates: Partial<Omit<Booking, "id" | "reference" | "created_at" | "updated_at">>) {
  const res = await fetch("/api/bookings/update", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, updates }),
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.error || "Failed to update booking");
  }
  return (await res.json()).data as Booking;
}

export async function recheckBookingPayment(id: string) {
  const res = await fetch("/api/bookings/recheck-payment", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ booking_id: id }),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || "Failed to re-check payment");
  return d as { paid: boolean; message?: string; amount?: number; payStatus?: string };
}

export async function updateBookingPayment(id: string, paidAmount: number, totalAmount: number, paymentStatus: Booking["payment_status"]) {
  const balance = Math.max(0, totalAmount - paidAmount);
  const { error } = await supabase()
    .from("bookings")
    .update({ paid_amount: paidAmount, balance, payment_status: paymentStatus })
    .eq("id", id);
  if (error) throw error;
}

export async function deleteBooking(id: string) {
  await adminDelete("bookings", id);
}

// ═══════════════════════════════════════════════════════════════
// PAYMENTS
// ═══════════════════════════════════════════════════════════════

export async function getPayments() {
  const { data, error } = await supabase()
    .from("payments")
    .select("*, booking:bookings(reference, guest_id, guest:guests(full_name))")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data as (Payment & { booking: { reference: string; guest_id: string; guest: { full_name: string } } })[];
}

export async function createPayment(payment: Omit<Payment, "id" | "created_at">) {
  const { data, error } = await supabase()
    .from("payments")
    .insert(payment)
    .select()
    .single();
  if (error) throw error;
  return data as Payment;
}

export async function deletePayment(id: string) {
  // Route through manage endpoint so the booking + income + account balance are reversed
  const res = await fetch("/api/payments/manage", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.error || "Failed to delete payment");
  }
}

export async function updatePaymentFull(id: string, updates: {
  amount?: number; method?: string; status?: string; account_id?: string | null; booking_id?: string; notes?: string | null;
}) {
  const res = await fetch("/api/payments/manage", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, ...updates }),
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.error || "Failed to update payment");
  }
}

// ═══════════════════════════════════════════════════════════════
// HOUSEKEEPING
// ═══════════════════════════════════════════════════════════════

export async function getHousekeepingTasks() {
  const { data, error } = await supabase()
    .from("housekeeping_tasks")
    .select("*, room:rooms(number, name), assignee:profiles(full_name)")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data as (HousekeepingTask & { room: { number: string; name: string }; assignee: { full_name: string } | null })[];
}

export async function createHousekeepingTask(task: Omit<HousekeepingTask, "id" | "created_at" | "completed_at" | "room" | "assignee">) {
  const { data, error } = await supabase()
    .from("housekeeping_tasks")
    .insert(task)
    .select()
    .single();
  if (error) throw error;
  return data as HousekeepingTask;
}

export async function updateHousekeepingStatus(id: string, status: HousekeepingTask["status"]) {
  const updates: Record<string, unknown> = { status };
  if (status === "COMPLETED") updates.completed_at = new Date().toISOString();
  const { error } = await supabase()
    .from("housekeeping_tasks")
    .update(updates)
    .eq("id", id);
  if (error) throw error;
}

export async function deleteHousekeepingTask(id: string) {
  await adminDelete("housekeeping_tasks", id);
}

// ═══════════════════════════════════════════════════════════════
// COMPLAINTS
// ═══════════════════════════════════════════════════════════════

export async function getComplaints() {
  const { data, error } = await supabase()
    .from("complaints")
    .select("*, guest:guests(full_name)")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data as (Complaint & { guest: { full_name: string } | null })[];
}

export async function createComplaint(complaint: Omit<Complaint, "id" | "created_at" | "resolved_at" | "guest">) {
  const { data, error } = await supabase()
    .from("complaints")
    .insert(complaint)
    .select()
    .single();
  if (error) throw error;
  return data as Complaint;
}

export async function updateComplaint(id: string, updates: Partial<Omit<Complaint, "id" | "created_at" | "guest">>) {
  const { error } = await supabase()
    .from("complaints")
    .update(updates)
    .eq("id", id);
  if (error) throw error;
}

export async function deleteComplaint(id: string) {
  await adminDelete("complaints", id);
}

// ═══════════════════════════════════════════════════════════════
// INVENTORY
// ═══════════════════════════════════════════════════════════════

export async function getInventoryItems() {
  const { data, error } = await supabase()
    .from("inventory_items")
    .select("*")
    .order("name");
  if (error) throw error;
  return data as InventoryItem[];
}

export async function createInventoryItem(item: Omit<InventoryItem, "id" | "created_at">) {
  const res = await fetch("/api/inventory/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(item),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Failed to create item");
  return data.item as InventoryItem;
}

export async function updateInventoryItem(id: string, updates: Partial<Omit<InventoryItem, "id" | "created_at">>) {
  const res = await fetch("/api/inventory/update", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, updates }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Failed to update item");
}

export async function deleteInventoryItem(id: string) {
  await adminDelete("inventory_items", id);
}

// ═══════════════════════════════════════════════════════════════
// EVENTS
// ═══════════════════════════════════════════════════════════════

export async function getEvents() {
  const { data, error } = await supabase()
    .from("events")
    .select("*, venue:venues(name)")
    .order("start_date", { ascending: false });
  if (error) throw error;
  return data as (Event & { venue: { name: string } | null })[];
}

export async function createEvent(event: Omit<Event, "id" | "created_at">) {
  const { data, error } = await supabase()
    .from("events")
    .insert(event)
    .select()
    .single();
  if (error) throw error;
  return data as Event;
}

export async function updateEvent(id: string, updates: Partial<Omit<Event, "id" | "created_at">>) {
  const { error } = await supabase()
    .from("events")
    .update(updates)
    .eq("id", id);
  if (error) throw error;
}

export async function deleteEvent(id: string) {
  await adminDelete("events", id);
}

// ═══════════════════════════════════════════════════════════════
// FINANCE
// ═══════════════════════════════════════════════════════════════

export async function getFinanceRecords() {
  try {
    const { data, error } = await supabase()
      .from("finance_records")
      .select("*")
      .order("date", { ascending: false });
    if (error) {
      console.error("Finance records query error:", error.message);
      return [] as FinanceRecord[];
    }
    return data as FinanceRecord[];
  } catch {
    return [] as FinanceRecord[];
  }
}

export async function createFinanceRecord(record: Omit<FinanceRecord, "id" | "created_at">) {
  const res = await fetch("/api/finance/records", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(record),
  });
  if (!res.ok) {
    const d = await res.json();
    throw new Error(d.error || "Failed to create record");
  }
  return (await res.json()).data as FinanceRecord;
}

export async function updateFinanceRecord(id: string, updates: Partial<FinanceRecord>) {
  const res = await fetch("/api/finance/records", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, ...updates }),
  });
  if (!res.ok) {
    const d = await res.json();
    throw new Error(d.error || "Failed to update record");
  }
  return (await res.json()).data as FinanceRecord;
}

export async function deleteFinanceRecord(id: string) {
  const res = await fetch("/api/finance/records", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  if (!res.ok) {
    const d = await res.json();
    throw new Error(d.error || "Failed to delete record");
  }
}

// ── Finance Accounts ─────────────────────────────────────────

export async function getFinanceAccounts() {
  try {
    const { data, error } = await supabase()
      .from("finance_accounts")
      .select("*")
      .order("is_default", { ascending: false })
      .order("name");
    if (error) return [] as FinanceAccount[];
    return data as FinanceAccount[];
  } catch {
    return [] as FinanceAccount[];
  }
}

export async function createFinanceAccount(account: Omit<FinanceAccount, "id" | "created_at" | "updated_at">) {
  const res = await fetch("/api/finance/accounts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(account),
  });
  if (!res.ok) {
    const d = await res.json();
    throw new Error(d.error || "Failed to create account");
  }
  return (await res.json()).data as FinanceAccount;
}

export async function updateFinanceAccount(id: string, updates: Partial<FinanceAccount>) {
  const res = await fetch("/api/finance/accounts", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, ...updates }),
  });
  if (!res.ok) {
    const d = await res.json();
    throw new Error(d.error || "Failed to update account");
  }
}

export async function setDefaultFinanceAccount(id: string) {
  // Clear all defaults first, then set the one
  const res = await fetch("/api/finance/accounts/set-default", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  if (!res.ok) throw new Error("Failed to set default");
}

export async function deleteFinanceAccount(id: string) {
  await adminDelete("finance_accounts", id);
}

// ── Finance Categories ───────────────────────────────────────

export async function getFinanceCategories() {
  try {
    const { data, error } = await supabase()
      .from("finance_categories")
      .select("*")
      .order("sort_order");
    if (error) return [] as FinanceCategory[];
    return data as FinanceCategory[];
  } catch {
    return [] as FinanceCategory[];
  }
}

export async function createFinanceCategory(cat: Omit<FinanceCategory, "id" | "created_at">) {
  const res = await fetch("/api/finance/categories", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cat),
  });
  if (!res.ok) {
    const d = await res.json();
    throw new Error(d.error || "Failed to create category");
  }
  return (await res.json()).data as FinanceCategory;
}

export async function deleteFinanceCategory(id: string) {
  await adminDelete("finance_categories", id);
}

// ── Finance Transfers ────────────────────────────────────────

export async function getFinanceTransfers() {
  try {
    const { data, error } = await supabase()
      .from("finance_transfers")
      .select("*, from_account:finance_accounts!from_account_id(*), to_account:finance_accounts!to_account_id(*)")
      .order("created_at", { ascending: false });
    if (error) return [] as FinanceTransfer[];
    return data as FinanceTransfer[];
  } catch {
    return [] as FinanceTransfer[];
  }
}

export async function createFinanceTransfer(transfer: { from_account_id: string; to_account_id: string; amount: number; description?: string }) {
  const res = await fetch("/api/finance/transfers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(transfer),
  });
  if (!res.ok) {
    const d = await res.json();
    throw new Error(d.error || "Transfer failed");
  }
  return (await res.json()).data as FinanceTransfer;
}

// ═══════════════════════════════════════════════════════════════
// PROFILES / EMPLOYEES
// ═══════════════════════════════════════════════════════════════

export async function getProfiles() {
  const { data, error } = await supabase()
    .from("profiles")
    .select("*")
    .order("full_name");
  if (error) throw error;
  return data as Profile[];
}

export async function getCurrentProfile() {
  const { data: { user } } = await supabase().auth.getUser();
  if (!user) return null;
  const { data } = await supabase()
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single();
  return data as Profile | null;
}

export async function updateProfile(id: string, updates: Partial<Omit<Profile, "id" | "created_at" | "updated_at">>) {
  const { error } = await supabase()
    .from("profiles")
    .update(updates)
    .eq("id", id);
  if (error) throw error;
}

// ═══════════════════════════════════════════════════════════════
// VENUES
// ═══════════════════════════════════════════════════════════════

export async function getVenues() {
  const { data, error } = await supabase()
    .from("venues")
    .select("*")
    .order("name");
  if (error) throw error;
  return data as { id: string; name: string; description: string | null; capacity: number; price_per_day: number; amenities: string[]; is_available: boolean }[];
}

// ═══════════════════════════════════════════════════════════════
// DASHBOARD STATS (aggregated)
// ═══════════════════════════════════════════════════════════════

export async function getDashboardStats() {
  const sb = supabase();
  const today = new Date().toISOString().split("T")[0];

  const [roomsRes, bookingsRes, paymentsRes, complaintsRes, housekeepingRes] = await Promise.all([
    sb.from("rooms").select("status"),
    sb.from("bookings").select("status, check_in, check_out, total_amount, paid_amount"),
    sb.from("payments").select("amount, status, created_at").eq("status", "COMPLETED"),
    sb.from("complaints").select("status").in("status", ["OPEN", "IN_PROGRESS"]),
    sb.from("housekeeping_tasks").select("status").in("status", ["PENDING"]),
  ]);

  const rooms = roomsRes.data || [];
  const bookings = bookingsRes.data || [];
  const payments = paymentsRes.data || [];
  const complaints = complaintsRes.data || [];
  const housekeeping = housekeepingRes.data || [];

  const totalRooms = rooms.length;
  const occupied = rooms.filter((r) => r.status === "OCCUPIED").length;
  const available = rooms.filter((r) => r.status === "AVAILABLE").length;
  const cleaning = rooms.filter((r) => r.status === "CLEANING").length;
  const maintenance = rooms.filter((r) => r.status === "MAINTENANCE").length;

  const checkInsToday = bookings.filter((b) => b.check_in === today && (b.status === "CONFIRMED" || b.status === "PENDING")).length;
  const checkOutsToday = bookings.filter((b) => b.check_out === today && b.status === "CHECKED_IN").length;
  const activeBookings = bookings.filter((b) => ["PENDING", "CONFIRMED", "CHECKED_IN"].includes(b.status)).length;
  const pendingPayments = bookings.filter((b) => b.paid_amount < b.total_amount && ["CONFIRMED", "CHECKED_IN"].includes(b.status)).length;

  const todayPayments = payments.filter((p) => p.created_at?.startsWith(today));
  const incomeToday = todayPayments.reduce((s, p) => s + Number(p.amount), 0);

  const occupancyRate = totalRooms > 0 ? Math.round((occupied / totalRooms) * 100) : 0;

  return {
    totalRooms,
    occupiedRooms: occupied,
    availableRooms: available,
    cleaningRooms: cleaning,
    maintenanceRooms: maintenance,
    bookingsToday: activeBookings,
    expectedCheckIns: checkInsToday,
    expectedCheckOuts: checkOutsToday,
    pendingPayments,
    incomeToday,
    openComplaints: complaints.length,
    dirtyRooms: housekeeping.length,
    occupancyRate,
    roomStatusData: [
      { status: "AVAILABLE", count: available },
      { status: "OCCUPIED", count: occupied },
      { status: "CLEANING", count: cleaning },
      { status: "MAINTENANCE", count: maintenance },
    ],
  };
}

// ═══════════════════════════════════════════════════════════════
// BOOKING API (public - for website booking form)
// ═══════════════════════════════════════════════════════════════

export interface CreateBookingFromWebsite {
  guest: {
    full_name: string;
    email: string;
    phone: string;
    id_type?: string;
    id_number?: string;
    nationality?: string;
  };
  booking: {
    check_in: string;
    check_out: string;
    nights: number;
    adults: number;
    children: number;
    total_amount: number;
    booking_type: "INDIVIDUAL" | "GROUP";
    special_requests?: string;
    hall_id?: string;
    hall_days?: number;
    hall_amount?: number;
    room_ids?: string[];
  };
}
