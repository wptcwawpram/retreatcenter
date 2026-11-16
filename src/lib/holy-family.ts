import type { createServerClient } from "@supabase/ssr";

// Holy Family Apartment = the whole Holy Family building (all its bedrooms plus
// hall, dining and kitchen) sold as ONE unit, priced per night from
// Settings > Pricing (price_apartment). The individual rooms (HF1/HF2/HF3) stay
// bookable on their own; booking the apartment reserves every one of them, and
// any single room being taken makes the apartment unavailable.

export const HF_BUILDING = "Holy Family";
export const APARTMENT_LABEL = "Holy Family Apartment";
export const APARTMENT_SLUG = "holy-family-apartment";
export const DEFAULT_APARTMENT_PRICE = 1000;

type SC = ReturnType<typeof createServerClient>;

type Selection = {
  selectedRoom?: string;
  roomQuantities?: Record<string, number>;
} | null | undefined;

export function selectionHasApartment(sel: Selection): boolean {
  if (!sel) return false;
  return sel.selectedRoom === APARTMENT_LABEL || (sel.roomQuantities?.[APARTMENT_LABEL] ?? 0) > 0;
}

export async function getApartmentPrice(sb: SC): Promise<number> {
  const { data } = await sb.from("settings").select("value").eq("key", "price_apartment").maybeSingle();
  const v = data?.value != null ? Number(data.value) : NaN;
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_APARTMENT_PRICE;
}

// Every bedroom in the Holy Family building, regardless of status
export async function getHolyFamilyRooms(sb: SC): Promise<{ id: string; status: string }[]> {
  const { data } = await sb.from("rooms").select("id, status, type").eq("building", HF_BUILDING);
  const rows = (data || []) as { id: string; status: string; type: string }[];
  return rows.filter((r) => r.type !== "KITCHEN").map((r) => ({ id: r.id, status: r.status }));
}

// Room ids held by other bookings that overlap the given dates
export async function bookedRoomIdsBetween(sb: SC, checkIn: string, checkOut: string, excludeBookingId?: string): Promise<Set<string>> {
  let q = sb
    .from("bookings")
    .select("id, room_ids")
    .lt("check_in", checkOut)
    .gt("check_out", checkIn)
    .in("status", ["PENDING", "CONFIRMED", "CHECKED_IN"]);
  if (excludeBookingId) q = q.neq("id", excludeBookingId);
  const { data } = await q;
  const overlapping = (data || []) as { id: string; room_ids: string[] | null }[];
  const ids = new Set<string>();
  overlapping.forEach((b) => (b.room_ids || []).forEach((id) => ids.add(id)));
  const bookingIds = overlapping.map((b) => b.id);
  if (bookingIds.length) {
    const { data: jr } = await sb.from("booking_rooms").select("room_id").in("booking_id", bookingIds);
    ((jr || []) as { room_id: string }[]).forEach((r) => ids.add(r.room_id));
  }
  return ids;
}

// Is the whole apartment free for these dates? Returns its room ids if so.
export async function checkApartment(sb: SC, checkIn: string, checkOut: string, excludeBookingId?: string) {
  const rooms = await getHolyFamilyRooms(sb);
  if (rooms.length === 0) return { available: false, roomIds: [] as string[] };
  const booked = await bookedRoomIdsBetween(sb, checkIn, checkOut, excludeBookingId);
  const blocked = rooms.some((r) => booked.has(r.id) || ["MAINTENANCE", "BLOCKED"].includes(r.status));
  return { available: !blocked, roomIds: rooms.map((r) => r.id) };
}
