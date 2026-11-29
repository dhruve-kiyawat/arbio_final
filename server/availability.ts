// Availability and relocation search, in the order HOW_WE_WORK §10 asks for:
// same building + same type, same building + equal or better, nearby same category, anywhere in the city.
import { world, resolveUnit, reservationsOfUnit, unitById, buildingOf, propertyOf, cityOf, at, guestName } from "./store.js";

export function overlaps(aFrom: string, aTo: string, bFrom: string, bTo: string) {
  return aFrom < bTo && bFrom < aTo; // dates as YYYY-MM-DD, departure day is free
}

export function isUnitBlocked(unitId: string, from: string, to: string) {
  return world.cases.some(
    (c) => c.status !== "closed" && c.flags.includes("unit_blocked") && c.scope.unitIds.includes(unitId) &&
      overlaps(from, to, c.facts.blockedFrom || "0000", c.facts.blockedTo || "9999"),
  );
}

export function isFree(unitId: string, from: string, to: string, ignoreResId?: string) {
  const busy = reservationsOfUnit(unitId).some((r: any) => r.resourceId !== ignoreResId && overlaps(from, to, r.arrivalDate, r.departureDate));
  return !busy && !isUnitBlocked(unitId, from, to);
}

/** Free windows of a unit between two dates (YYYY-MM-DD). */
export function freeWindows(unitId: string, from: string, to: string, ignoreResId?: string) {
  const res = reservationsOfUnit(unitId).filter((r: any) => r.resourceId !== ignoreResId && overlaps(from, to, r.arrivalDate, r.departureDate));
  const out: { from: string; to: string }[] = [];
  let cursor = from;
  for (const r of res) {
    if (r.arrivalDate > cursor) out.push({ from: cursor, to: r.arrivalDate < to ? r.arrivalDate : to });
    if (r.departureDate > cursor) cursor = r.departureDate;
  }
  if (cursor < to) out.push({ from: cursor, to });
  return out;
}

export interface Candidate { unitId: string; name: string; tier: string; tierRank: number; why: string; occupancy: number; free: boolean; windows?: { from: string; to: string }[] }

export function relocationCandidates(fromUnitId: string, from: string, to: string, guests: number, ignoreResId?: string): Candidate[] {
  const src = unitById(fromUnitId);
  const srcB = buildingOf(src)?.resourceId;
  const srcP = propertyOf(src)?.resourceId;
  const srcCity = cityOf(src)?.city;
  const out: Candidate[] = [];
  for (const u of world.units) {
    if (u.resourceId === fromUnitId) continue;
    if (cityOf(u)?.city !== srcCity) continue;
    const sameB = buildingOf(u)?.resourceId === srcB;
    const sameP = propertyOf(u)?.resourceId === srcP;
    const fits = u.maxOccupancy >= guests;
    const better = u.maxOccupancy >= src.maxOccupancy || (u.bedrooms ?? 0) >= (src.bedrooms ?? 0);
    const tierRank = sameB && u.profile.unitType === src.profile.unitType ? 1 : sameB && better ? 2 : sameP ? 3 : 4;
    const tier = ["", "Same building, same type", "Same building, equal or better", "Same property, nearby", "Elsewhere in the city"][tierRank];
    const free = isFree(u.resourceId, from, to, ignoreResId);
    out.push({
      unitId: u.resourceId,
      name: u.profile.name,
      tier,
      tierRank,
      occupancy: u.maxOccupancy,
      free: free && fits,
      why: !fits ? `Too small (max ${u.maxOccupancy})` : free ? "Free for the whole period" : "Booked in this period",
      windows: fits && !free ? freeWindows(u.resourceId, from, to, ignoreResId) : undefined,
    });
  }
  return out.sort((a, b) => Number(b.free) - Number(a.free) || a.tierRank - b.tierRank);
}

export function bestRelocation(fromUnitId: string, from: string, to: string, guests: number, ignoreResId?: string) {
  return relocationCandidates(fromUnitId, from, to, guests, ignoreResId).find((c) => c.free);
}

/** All pairs of reservations that overlap on the same unit (double bookings). */
export function doubleBookings() {
  const out: { unitId: string; a: any; b: any; from: string; to: string }[] = [];
  for (const u of world.units) {
    const rs = reservationsOfUnit(u.resourceId).filter((r: any) => !["completed", "post_checkout"].includes(r.lifecycleState));
    for (let i = 0; i < rs.length; i++)
      for (let j = i + 1; j < rs.length; j++)
        if (overlaps(rs[i].arrivalDate, rs[i].departureDate, rs[j].arrivalDate, rs[j].departureDate))
          out.push({
            unitId: u.resourceId,
            a: rs[i],
            b: rs[j],
            from: rs[i].arrivalDate > rs[j].arrivalDate ? rs[i].arrivalDate : rs[j].arrivalDate,
            to: rs[i].departureDate < rs[j].departureDate ? rs[i].departureDate : rs[j].departureDate,
          });
  }
  return out;
}

export const nightsBetween = (from: string, to: string) => Math.round((at(to) - at(from)) / 86_400_000);
export const describeRes = (r: any) => `${guestName(r)} (${r.channelName}, ${r.arrivalDate} → ${r.departureDate}, ${r.guest?.composition?.numberOfGuests ?? "?"} guests)`;
export { resolveUnit };
