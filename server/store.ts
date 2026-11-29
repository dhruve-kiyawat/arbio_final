// World state: the Arbio data pack, loaded as-is, plus everything Baton adds on top
// (cases, tasks, activity). The world can be reset to the 10:00 snapshot at any time.
import fs from "node:fs";
import path from "node:path";
import type { Case, Task, Activity, World } from "./types.js";

const DATA_DIR = path.resolve(process.cwd(), "data");
const load = (name: string) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, `${name}.json`), "utf8"));

const RAW = {
  units: load("units"),
  properties: load("properties"),
  reservations: load("reservations"),
  conversations: load("conversations"),
  knowledge: load("knowledge"),
  people: load("people"),
  jobs: load("cleaning_and_repairs"),
  locks: load("smart_locks"),
  emails: load("emails"),
  situations: load("situations"),
  meta: load("_meta"),
};

export const SNAPSHOT = new Date(RAW.meta.snapshotAt).getTime(); // Sat 28.11.2026 10:00 Berlin
export const TZ = "Europe/Berlin";

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

export let world: World = fresh();

function fresh(): World {
  return {
    now: SNAPSHOT,
    units: clone(RAW.units),
    properties: clone(RAW.properties),
    reservations: clone(RAW.reservations),
    conversations: clone(RAW.conversations),
    knowledge: clone(RAW.knowledge),
    people: clone(RAW.people),
    jobs: clone(RAW.jobs),
    locks: clone(RAW.locks),
    emails: clone(RAW.emails),
    situations: clone(RAW.situations),
    cases: [],
    tasks: [],
    activity: [],
    seq: { case: 1040, task: 3100, act: 1, msg: 1 },
    replay: { fired: [], skipped: [], playing: false, speed: 30, autoStaff: true },
    prevented: [],
    radarDismissed: [],
    verifications: {},
  };
}

export function resetWorld() {
  world = fresh();
}

// ---------------------------------------------------------------- time helpers
export const now = () => world.now;
export const iso = (ms: number) => new Date(ms).toISOString();

const fmt = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, ...opts });
const fmtTime = fmt({ hour: "2-digit", minute: "2-digit", hour12: false });
const fmtDay = fmt({ weekday: "short", day: "2-digit", month: "2-digit" });
const fmtDate = fmt({ year: "numeric", month: "2-digit", day: "2-digit" });
const fmtWeekday = fmt({ weekday: "long" });

export const hhmm = (ms: number) => fmtTime.format(ms);
export const dayLabel = (ms: number) => fmtDay.format(ms).replace(",", "");
export const weekday = (ms: number) => fmtWeekday.format(ms);
/** YYYY-MM-DD in Berlin time */
export const ymd = (ms: number) => {
  const p = fmtDate.formatToParts(ms);
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return `${g("year")}-${g("month")}-${g("day")}`;
};
/** Berlin local hour (0-23) */
export const localHour = (ms: number) => Number(hhmm(ms).slice(0, 2)) + Number(hhmm(ms).slice(3)) / 60;
/** Build an epoch for a Berlin local date + time (CET, +01:00 is correct for the whole data window) */
export const at = (date: string, time = "00:00") => new Date(`${date}T${time}:00+01:00`).getTime();
export const isWeekend = (ms: number) => ["Saturday", "Sunday"].includes(weekday(ms));
export const addMin = (ms: number, m: number) => ms + m * 60_000;

// ---------------------------------------------------------------- ids
export function nextId(kind: "case" | "task" | "act" | "msg") {
  world.seq[kind] += 1;
  const n = world.seq[kind];
  return kind === "case" ? `C-${n}` : kind === "task" ? `T-${n}` : kind === "act" ? `A-${n}` : `m-${n}`;
}

// ---------------------------------------------------------------- lookups
export const unitById = (id?: string | null) => world.units.find((u: any) => u.resourceId === id);
export const resById = (id?: string | null) => world.reservations.find((r: any) => r.resourceId === id);
export const convByRes = (id?: string | null) => world.conversations.find((c: any) => c.reservationResourceId === id);
export const caseById = (id?: string | null) => world.cases.find((c) => c.id === id);
export const taskById = (id?: string | null) => world.tasks.find((t) => t.id === id);
export const tasksOf = (caseId: string) => world.tasks.filter((t) => t.caseId === caseId);
export const personByName = (name?: string | null) => world.people.find((p: any) => p.name === name);
export const layerByPms = (pmsId?: string | null) => world.properties.find((p: any) => p.pmsId === pmsId);
export const lockById = (id?: string | null) => world.locks.devices.find((d: any) => d.resourceId === id);

/** unit -> [unit, building, property, city] following pmsId parents */
export function layersOf(unit: any) {
  const out: any[] = [unit];
  let parent = unit?.parent;
  while (parent) {
    const l = layerByPms(parent);
    if (!l) break;
    out.push(l);
    parent = l.parent;
  }
  return out;
}
export const buildingOf = (unit: any) => layersOf(unit).find((l) => l.layer === "building");
export const propertyOf = (unit: any) => layersOf(unit).find((l) => l.layer === "property");
export const cityOf = (unit: any) => layersOf(unit).find((l) => l.layer === "city");

export function buildingLabel(b: any) {
  const n: string = b?.operationalInfo?.notes || "";
  if (/^Front building/i.test(n)) return "front building";
  if (/^Back building/i.test(n)) return "back building";
  return "building";
}

/** Everything about a unit, with inheritance resolved (unit values win). */
export function resolveUnit(unitOrId: any) {
  const unit = typeof unitOrId === "string" ? unitById(unitOrId) : unitOrId;
  if (!unit) return null;
  const layers = layersOf(unit);
  const prop = layers.find((l) => l.layer === "property");
  const bld = layers.find((l) => l.layer === "building");
  const city = layers.find((l) => l.layer === "city");
  const steps = layers
    .flatMap((l) => l.accessInfo?.checkInSteps || [])
    .sort((a: any, b: any) => a.order - b.order);
  const ids = new Set(layers.map((l) => l.resourceId));
  const knowledge = world.knowledge.filter((k: any) => k.links.some((l: any) => ids.has(l.resourceId)));
  const notes = layers
    .map((l) => ({ layer: l.layer, id: l.resourceId, text: l.operationalInfo?.notes }))
    .filter((n) => n.text);
  return {
    id: unit.resourceId,
    name: unit.profile.name,
    unit,
    property: prop,
    building: bld,
    city,
    cityName: city?.city,
    propertyName: prop?.profile?.name,
    buildingName: `${prop?.profile?.name} ${buildingLabel(bld)}`,
    address: prop?.profile?.address?.fullAddress,
    location: unit.profile.locationInBuilding,
    wifi: unit.profile.wifiDetails || bld?.profile?.wifiDetails || null,
    technical: unit.profile.technical,
    facilities: unit.profile.facilities,
    checkInSteps: steps,
    parking: prop?.accessInfo?.parking,
    houseRules: unit.houseRules || prop?.houseRules,
    equipment: unit.equipmentAndAmenities || [],
    knowledge,
    notes,
    maxPets: unit.maxPetsAllowed,
    maxOccupancy: unit.maxOccupancy,
  };
}

export function reservationsOfUnit(unitId: string) {
  return world.reservations
    .filter((r: any) => r.unitResourceId === unitId && !["cancelled", "expired", "no_show"].includes(r.lifecycleState))
    .sort((a: any, b: any) => a.arrivalDate.localeCompare(b.arrivalDate));
}

export const arrivalMs = (r: any) => at(r.arrivalDate, r.checkInTime || "15:00");
export const departureMs = (r: any) => at(r.departureDate, r.checkOutTime || "11:00");

export function isInHouse(r: any, t = world.now) {
  return arrivalMs(r) <= t && t < departureMs(r) && !["cancelled", "no_show"].includes(r.lifecycleState);
}

export function nextArrivalAfter(unitId: string, t: number, excludeId?: string) {
  return reservationsOfUnit(unitId).find((r: any) => r.resourceId !== excludeId && arrivalMs(r) >= t - 12 * 3600_000 && arrivalMs(r) > t - 1);
}

export function guestName(r: any) {
  return r?.guest?.fullName || `${r?.guest?.firstName ?? ""} ${r?.guest?.lastName ?? ""}`.trim();
}

/** Team key from people.json team names */
export const TEAM_PEOPLE: Record<string, string> = {
  guest_comm: "guest_comm_de_at",
  pm_de: "property_management_de",
  pm_at: "property_management_at",
  guest_experience: "guest_experience",
  central_ops: "central_ops",
  finops: "finops",
};

export function teamMembers(teamName: string) {
  const team = world.people.find((p: any) => p.type === "Team" && p.name === teamName);
  if (!team) return [];
  return world.people.filter((p: any) => p.parent === team._id);
}

export function pmTeamFor(unit: any) {
  return cityOf(unit)?.city === "Wien" ? "pm_at" : "pm_de";
}

/** The person to call for a city right now (weekend on-call aware). */
export function onCallPm(unit: any): string {
  const vienna = cityOf(unit)?.city === "Wien";
  if (vienna) return "Katharina Gruber";
  return isWeekend(world.now) ? "Sophie Wendt" : "Jonas Albrecht";
}
export function cleaningPartnerFor(unit: any) {
  return cityOf(unit)?.city === "Wien" ? "Sauber & Co Wien" : "CleanCrew Berlin";
}

// ---------------------------------------------------------------- activity feed
export function log(a: Omit<Activity, "id" | "at"> & { at?: number }) {
  const entry: Activity = { id: nextId("act"), at: a.at ?? world.now, ...a } as Activity;
  world.activity.unshift(entry);
  if (world.activity.length > 600) world.activity.length = 600;
  return entry;
}

export function addCase(c: Case) {
  world.cases.unshift(c);
  return c;
}
export function addTask(t: Task) {
  world.tasks.push(t);
  return t;
}

export { RAW };
