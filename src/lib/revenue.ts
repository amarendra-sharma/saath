import { Platform } from "react-native";
import { openUrl } from "./share";
import { supabase } from "./supabase";

/** Revenue features (migration 018): referral partners, Bengu Care, which paid features a circle has. */
export type Partner = { id: string; kind: "transfer" | "lab" | "pharmacy" | "insurance" | "other"; name: string; blurb: string | null };
export type Features = { plus: boolean; care: boolean; report: boolean; care_paid: boolean; report_paid: boolean };

export type Med = {
  id: string; circle_id: string; person: string | null; name: string; dose: string | null; times: string[];
  with_food: "any" | "before" | "after"; start_on: string; end_on: string | null; refill_on: string | null; notes: string | null; active: boolean;
  created_by: string;
};
export type Dose = { med_id: string; circle_id: string; day: string; slot: string; given: boolean; by_user: string; at: string };
export type CareKind = "appointment" | "hospital" | "caregiver" | "test" | "note";
export type CareEvent = {
  id: string; circle_id: string; kind: CareKind; title: string; person: string | null; place: string | null;
  starts_at: string; ends_at: string | null; status: "planned" | "done" | "missed" | "cancelled"; notes: string | null; created_by: string;
};

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return data as T;
}

/** Everything on when the server doesn't know the features yet (before migration 018), so nothing disappears. */
const ALL_ON: Features = { plus: false, care: true, report: true, care_paid: false, report_paid: false };
export const loadFeatures = (circle: string) => rpc<Features | null>("saath_circle_features", { p_circle: circle }).then((f) => f ?? ALL_ON).catch(() => ALL_ON);

export const partnersFor = (kind: Partner["kind"], circle: string, country: string) =>
  rpc<Partner[]>("saath_partners_for", { p_kind: kind, p_circle: circle, p_country: country }).catch(() => [] as Partner[]);
/** Counts the click (circle + country only) and returns the partner's link. */
export const openPartnerUrl = (id: string, circle: string, country: string) =>
  rpc<string>("saath_partner_open", { p_partner: id, p_circle: circle, p_country: country });

/** Opens a partner. On the web the tab opens before the click is counted, so pop-up blockers don't stop it. */
export async function openPartner(id: string, circle: string, country: string): Promise<boolean> {
  if (Platform.OS === "web") {
    const w = (globalThis as any).window?.open("about:blank", "_blank");
    try {
      const url = await openPartnerUrl(id, circle, country);
      if (w) { try { w.opener = null; } catch { /* ignore */ } w.location.href = url; return true; }
      return openUrl(url);
    } catch (e) { try { w?.close(); } catch { /* ignore */ } throw e; }
  }
  return openUrl(await openPartnerUrl(id, circle, country));
}

export const CARE_KINDS: { kind: CareKind; icon: string }[] = [
  { kind: "appointment", icon: "medkit-outline" },
  { kind: "hospital", icon: "bed-outline" },
  { kind: "caregiver", icon: "hand-left-outline" },
  { kind: "test", icon: "flask-outline" },
  { kind: "note", icon: "create-outline" },
];
export const careIcon = (k: string) => CARE_KINDS.find((x) => x.kind === k)?.icon ?? "ellipse-outline";

export async function loadCare(circle: string, day: string) {
  const since = new Date(Date.now() - 120 * 86400000).toISOString();
  const [m, d, e] = await Promise.all([
    supabase.from("saath_care_meds").select("*").eq("circle_id", circle).order("active", { ascending: false }).order("name"),
    supabase.from("saath_care_doses").select("*").eq("circle_id", circle).eq("day", day),
    supabase.from("saath_care_events").select("*").eq("circle_id", circle).gte("starts_at", since).order("starts_at", { ascending: false }).limit(300),
  ]);
  if (m.error) throw m.error;
  if (d.error) throw d.error;
  if (e.error) throw e.error;
  return { meds: (m.data ?? []) as Med[], doses: (d.data ?? []) as Dose[], events: (e.data ?? []) as CareEvent[] };
}

/** Medicines due today, slot by slot. */
export function todaysDoses(meds: Med[], day: string) {
  const out: { med: Med; slot: string }[] = [];
  for (const m of meds) {
    if (!m.active || m.start_on > day || (m.end_on && m.end_on < day)) continue;
    for (const s of m.times.length ? m.times : []) out.push({ med: m, slot: s });
  }
  return out.sort((a, b) => a.slot.localeCompare(b.slot) || a.med.name.localeCompare(b.med.name));
}

export const daysUntil = (iso: string, from: string) => Math.round((new Date(iso + "T12:00:00").getTime() - new Date(from + "T12:00:00").getTime()) / 86400000);
export const okTime = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
/** "8", "8:00", "0800", "20.30" → "08:00" / "20:30"; null when it isn't a time. */
export function normTime(s: string): string | null {
  const m = s.trim().replace(".", ":").match(/^(\d{1,2})(?::?(\d{2}))?$/);
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2] ?? 0);
  if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}

/** Category groups for the year-end report (insurance claims, tax records). */
export const REPORT_GROUPS: { key: string; cats: string[] }[] = [
  { key: "rg_medical", cats: ["hospital", "doctor", "medicine", "tests", "nursing", "therapy", "equipment"] },
  { key: "rg_insurance", cats: ["insurance"] },
  { key: "rg_living", cats: ["rent", "food", "utilities", "services", "repairs", "lodging", "supplies"] },
  { key: "rg_travel", cats: ["travel"] },
  { key: "rg_other", cats: ["fees", "event", "donation", "pets", "other"] },
];
export const groupOf = (cat: string) => REPORT_GROUPS.find((g) => g.cats.includes(cat))?.key ?? "rg_other";
