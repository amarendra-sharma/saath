import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Banner, Button, Card, Chips, Empty, Field, Icon, Loading, Pill, Row, Screen, Section, Segmented, Sheet, Toggle } from "../../../components/ui";
import { confirm, notify, useApp } from "../../../lib/app";
import { Summary, loadSummary, useLoad } from "../../../lib/data";
import { dateLabel, todayISO } from "../../../lib/format";
import {
  CARE_KINDS, CareEvent, CareKind, Dose, Features, Med, Partner, careIcon, daysUntil, loadCare, loadFeatures, normTime, openPartner, partnersFor, todaysDoses,
} from "../../../lib/revenue";
import { errText, supabase } from "../../../lib/supabase";
import { C, R, S, T } from "../../../lib/theme";

type Tab = "today" | "meds" | "visits";
const okDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s + "T12:00:00").getTime());
const hhmm = (iso: string) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const localDay = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

export default function Care() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, lang } = useApp();
  const today = todayISO();
  const [tab, setTab] = useState<Tab>("today");
  const [medEdit, setMedEdit] = useState<Partial<Med> | null>(null);
  const [evEdit, setEvEdit] = useState<Partial<CareEvent> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const d = useLoad<{ s: Summary; f: Features; care: Awaited<ReturnType<typeof loadCare>>; partners: Partner[] }>(async () => {
    const s = await loadSummary(id);
    const country = s.circle.country || "";
    const [f, care, labs, pharm] = await Promise.all([loadFeatures(id), loadCare(id, today), partnersFor("lab", id, country), partnersFor("pharmacy", id, country)]);
    return { s, f, care, partners: [...labs, ...pharm] };
  }, [id, today]);

  if (!d.data) return d.error ? <Screen title={t("care_title")}><Banner tone="owe" text={errText(d.error)} /></Screen> : <Loading />;
  const { s, f, care, partners } = d.data;
  const can = f.care;
  const persons = [...new Set([...care.meds.map((m) => m.person), ...care.events.map((e) => e.person)].filter(Boolean) as string[])];

  const tick = async (m: Med, slot: string, done: Dose | undefined) => {
    if (!can) return;
    setBusy(m.id + slot);
    try {
      if (done) {
        const { error } = await supabase.from("saath_care_doses").delete().match({ med_id: m.id, day: today, slot });
        if (error) throw error;
      } else {
        const { error } = await supabase.from("saath_care_doses").upsert({ med_id: m.id, circle_id: id, day: today, slot, given: true });
        if (error) throw error;
      }
      d.reload();
    } catch (e) { notify(t("something_wrong"), errText(e)); } finally { setBusy(null); }
  };
  const setStatus = async (e: CareEvent, status: CareEvent["status"]) => {
    if (!can) return;
    setBusy(e.id);
    try {
      const { error } = await supabase.from("saath_care_events").update({ status }).eq("id", e.id);
      if (error) throw error;
      d.reload();
    } catch (x) { notify(t("something_wrong"), errText(x)); } finally { setBusy(null); }
  };

  const addBtn = can ? (tab === "meds"
    ? <Button icon="add" label={t("care_add_med")} onPress={() => setMedEdit({ times: [], with_food: "any", active: true, start_on: today })} />
    : <Button icon="add" label={t("care_add_visit")} onPress={() => setEvEdit({ kind: tab === "today" ? "appointment" : "caregiver", status: "planned", starts_at: new Date().toISOString() })} />)
    : undefined;

  return (
    <Screen title={t("care_title")} subtitle={s.circle.name} footer={addBtn}>
      {!can ? (
        <Card tone="accent">
          <Text style={[T.h3, { color: C.ink }]}>{t("care_locked_t")}</Text>
          <Text style={[T.small, { color: C.ink2 }]}>{t("care_locked")}</Text>
          <Button icon="sparkles-outline" kind="accent" label={t("plus_title")} onPress={() => router.push({ pathname: "/circle/[id]/plus", params: { id } })} />
        </Card>
      ) : null}
      <Segmented value={tab} onChange={setTab} options={[
        { value: "today", label: t("care_today") }, { value: "meds", label: t("care_meds") }, { value: "visits", label: t("care_visits") },
      ]} />
      {tab === "today" ? <Today /> : tab === "meds" ? <Meds /> : <Visits />}
      <MedSheet edit={medEdit} persons={persons} onClose={() => setMedEdit(null)} onSaved={() => { setMedEdit(null); d.reload(); }} />
      <EventSheet edit={evEdit} persons={persons} onClose={() => setEvEdit(null)} onSaved={() => { setEvEdit(null); d.reload(); }} />
    </Screen>
  );

  // ─────────────── Today
  function Today() {
    const slots = todaysDoses(care.meds, today);
    const given = slots.filter((x) => care.doses.some((g) => g.med_id === x.med.id && g.slot === x.slot)).length;
    const soon = care.events.filter((e) => e.status === "planned" && e.kind !== "note" && daysUntil(localDay(e.starts_at), today) >= -1 && daysUntil(localDay(e.starts_at), today) <= 7)
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    const stays = care.events.filter((e) => e.kind === "hospital" && e.status !== "cancelled" && localDay(e.starts_at) <= today && (!e.ends_at || localDay(e.ends_at) >= today));
    const refills = care.meds.filter((m) => m.active && m.refill_on && daysUntil(m.refill_on, today) <= 7).sort((a, b) => a.refill_on!.localeCompare(b.refill_on!));
    const empty = !slots.length && !soon.length && !stays.length && !refills.length;
    return (
      <>
        {stays.map((e) => (
          <Banner key={e.id} tone="owe" icon="bed-outline" text={t("care_in_hospital", { who: e.person || t("care_someone"), place: e.place || e.title, days: Math.max(1, daysUntil(today, localDay(e.starts_at)) + 1) })} />
        ))}
        {refills.map((m) => {
          const n = daysUntil(m.refill_on!, today);
          return <Banner key={m.id} tone={n < 0 ? "owe" : "pending"} icon="refresh-outline" text={n < 0 ? t("care_refill_late", { name: m.name, date: dateLabel(m.refill_on, lang) }) : n === 0 ? t("care_refill_today", { name: m.name }) : t("care_refill_soon", { name: m.name, n })} />;
        })}
        {slots.length ? (
          <Section title={t("care_doses_today", { done: given, total: slots.length })}>
            <Card style={{ paddingVertical: 4 }}>
              {slots.map(({ med, slot }, i) => {
                const done = care.doses.find((g) => g.med_id === med.id && g.slot === slot);
                return (
                  <Pressable key={med.id + slot} disabled={!can || busy === med.id + slot} onPress={() => tick(med, slot, done)} accessibilityRole="checkbox" accessibilityState={{ checked: !!done }}
                    style={[{ flexDirection: "row", alignItems: "center", gap: S.md, paddingVertical: S.md }, i < slots.length - 1 && { borderBottomWidth: 1, borderBottomColor: C.line }]}>
                    <Text style={[T.h3, { color: C.ink3, width: 54 }]}>{slot}</Text>
                    <View style={{ flex: 1 }}>
                      <Text style={[T.body, { color: C.ink, fontWeight: "600", textDecorationLine: done ? "line-through" : "none" }]} numberOfLines={1}>{med.name}{med.dose ? ` · ${med.dose}` : ""}</Text>
                      <Text style={[T.tiny, { color: C.ink3 }]} numberOfLines={1}>{[med.person, med.with_food !== "any" ? t("care_food_" + med.with_food) : null, done ? t("care_given_at", { time: hhmm(done.at) }) : null].filter(Boolean).join(" · ")}</Text>
                    </View>
                    <Icon name={done ? "checkmark-circle" : "ellipse-outline"} size={30} color={done ? C.ok : C.ink3} />
                  </Pressable>
                );
              })}
            </Card>
            <Text style={[T.tiny, { color: C.ink3 }]}>{t("care_tick_hint")}</Text>
          </Section>
        ) : null}
        {soon.length ? (
          <Section title={t("care_coming_up")}>
            <Card style={{ paddingVertical: 4 }}>{soon.map((e, i) => <EventRow key={e.id} e={e} last={i === soon.length - 1} />)}</Card>
          </Section>
        ) : null}
        {empty ? <Empty icon="heart-outline" title={t("care_empty_t")} text={t("care_empty")} /> : null}
        {partners.length ? (
          <Section title={t("care_save_t")}>
            <Card>
              <Text style={[T.small, { color: C.ink2 }]}>{t("care_save")}</Text>
              {partners.map((p) => (
                <Row key={p.id} title={p.name} subtitle={p.blurb ?? t("care_kind_partner_" + p.kind)} left={<Icon name={p.kind === "lab" ? "flask-outline" : "bandage-outline"} color={C.primary} />}
                  onPress={async () => { try { if (!(await openPartner(p.id, id, s.circle.country || ""))) notify(t("couldnt_open", { name: p.name })); } catch (e) { notify(t("couldnt_open", { name: p.name }), errText(e)); } }} />
              ))}
              <Text style={[T.tiny, { color: C.ink3 }]}>{t("partner_disclosure")}</Text>
            </Card>
          </Section>
        ) : null}
      </>
    );
  }

  // ─────────────── Medicines
  function Meds() {
    if (!care.meds.length) return <Empty icon="bandage-outline" title={t("care_no_meds_t")} text={t("care_no_meds")} />;
    const groups: [string, Med[]][] = [[t("care_active"), care.meds.filter((m) => m.active)], [t("care_stopped"), care.meds.filter((m) => !m.active)]];
    return (
      <>
        {groups.filter(([, l]) => l.length).map(([title, list]) => (
          <Section key={title} title={title}>
            <Card style={{ paddingVertical: 4 }}>
              {list.map((m, i) => (
                <Row key={m.id} last={i === list.length - 1} onPress={can ? () => setMedEdit({ ...m }) : undefined}
                  left={<Icon name="bandage-outline" color={m.active ? C.primary : C.ink3} />}
                  title={`${m.name}${m.dose ? ` · ${m.dose}` : ""}`}
                  subtitle={[m.person, m.times.length ? m.times.join(", ") : t("care_as_needed"), m.with_food !== "any" ? t("care_food_" + m.with_food) : null,
                    m.refill_on ? t("care_refill_on", { date: dateLabel(m.refill_on, lang) }) : null, m.end_on ? t("care_until", { date: dateLabel(m.end_on, lang) }) : null].filter(Boolean).join(" · ")} />
              ))}
            </Card>
          </Section>
        ))}
        <Text style={[T.tiny, { color: C.ink3 }]}>{t("care_med_note")}</Text>
      </>
    );
  }

  // ─────────────── Visits, stays, caregiver attendance
  function Visits() {
    const month = today.slice(0, 7);
    const cg = care.events.filter((e) => e.kind === "caregiver" && localDay(e.starts_at).startsWith(month));
    const came = cg.filter((e) => e.status === "done").length, missed = cg.filter((e) => e.status === "missed").length;
    const upcoming = care.events.filter((e) => e.status === "planned").sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    const past = care.events.filter((e) => e.status !== "planned");
    if (!care.events.length) return <Empty icon="calendar-outline" title={t("care_no_visits_t")} text={t("care_no_visits")} />;
    return (
      <>
        {cg.length ? (
          <Card>
            <Text style={[T.h3, { color: C.ink }]}>{t("care_attendance_t")}</Text>
            <Text style={[T.small, { color: C.ink2 }]}>{t("care_attendance", { came, missed, total: cg.length })}</Text>
          </Card>
        ) : null}
        {upcoming.length ? <Section title={t("care_planned")}><Card style={{ paddingVertical: 4 }}>{upcoming.map((e, i) => <EventRow key={e.id} e={e} last={i === upcoming.length - 1} />)}</Card></Section> : null}
        {past.length ? <Section title={t("care_history")}><Card style={{ paddingVertical: 4 }}>{past.map((e, i) => <EventRow key={e.id} e={e} last={i === past.length - 1} />)}</Card></Section> : null}
      </>
    );
  }

  function EventRow({ e, last }: { e: CareEvent; last: boolean }) {
    const tone = e.status === "done" ? "ok" : e.status === "missed" ? "owe" : e.status === "cancelled" ? "neutral" : "primary";
    const when = `${dateLabel(e.starts_at, lang)} ${hhmm(e.starts_at)}${e.ends_at ? ` – ${dateLabel(e.ends_at, lang)}` : ""}`;
    return (
      <View style={[{ paddingVertical: S.md, gap: S.sm }, !last && { borderBottomWidth: 1, borderBottomColor: C.line }]}>
        <Pressable disabled={!can} onPress={() => setEvEdit({ ...e })} style={{ flexDirection: "row", alignItems: "center", gap: S.md }}>
          <View style={{ width: 38, height: 38, borderRadius: 11, backgroundColor: C.primarySoft, alignItems: "center", justifyContent: "center" }}>
            <Icon name={careIcon(e.kind)} size={19} color={C.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[T.body, { color: C.ink, fontWeight: "600" }]} numberOfLines={1}>{e.title}</Text>
            <Text style={[T.tiny, { color: C.ink3 }]} numberOfLines={2}>{[when, e.person, e.place].filter(Boolean).join(" · ")}</Text>
          </View>
          <Pill tone={tone as any} text={t(e.kind === "caregiver" && e.status !== "planned" ? "care_cg_" + e.status : "care_st_" + e.status)} />
        </Pressable>
        {can && e.status === "planned" && e.kind !== "note" ? (
          <View style={{ flexDirection: "row", gap: S.sm, marginLeft: 50 }}>
            <Button small icon="checkmark" label={t(e.kind === "caregiver" ? "care_cg_done" : "care_mark_done")} loading={busy === e.id} onPress={() => setStatus(e, "done")} />
            <Button small kind="danger" label={t(e.kind === "caregiver" ? "care_cg_missed" : "care_mark_missed")} onPress={() => setStatus(e, "missed")} />
          </View>
        ) : null}
      </View>
    );
  }
}

// ─────────────── add / edit a medicine
function MedSheet({ edit, persons, onClose, onSaved }: { edit: Partial<Med> | null; persons: string[]; onClose: () => void; onSaved: () => void }) {
  const { t } = useApp();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [f, setF] = useState({ name: "", dose: "", person: "", times: "", with_food: "any" as Med["with_food"], refill_on: "", end_on: "", notes: "", active: true });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (edit) setF({ name: edit.name ?? "", dose: edit.dose ?? "", person: edit.person ?? persons[0] ?? "", times: (edit.times ?? []).join(", "),
      with_food: edit.with_food ?? "any", refill_on: edit.refill_on ?? "", end_on: edit.end_on ?? "", notes: edit.notes ?? "", active: edit.active ?? true });
  }, [edit]); // eslint-disable-line
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = async () => {
    if (!f.name.trim()) { notify(t("care_need_name")); return; }
    const raw = f.times.split(/[,;\s]+/).filter(Boolean);
    const times = raw.map(normTime);
    if (times.some((x) => !x)) { notify(t("care_bad_time")); return; }
    if ((f.refill_on && !okDate(f.refill_on)) || (f.end_on && !okDate(f.end_on))) { notify(t("bad_date")); return; }
    setBusy(true);
    try {
      const row = { name: f.name.trim(), dose: f.dose.trim() || null, person: f.person.trim() || null, times: [...new Set(times as string[])].sort(),
        with_food: f.with_food, refill_on: f.refill_on || null, end_on: f.end_on || null, notes: f.notes.trim() || null, active: f.active };
      const { error } = edit?.id ? await supabase.from("saath_care_meds").update(row).eq("id", edit.id)
        : await supabase.from("saath_care_meds").insert({ circle_id: id, ...row, start_on: edit?.start_on ?? todayISO() });
      if (error) throw error;
      onSaved();
    } catch (e) { notify(t("something_wrong"), errText(e)); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!edit?.id || !(await confirm(t("care_delete_med_q"), t("care_delete_med"), t("delete"), t("cancel"), true))) return;
    const { error } = await supabase.from("saath_care_meds").delete().eq("id", edit.id);
    if (error) notify(t("something_wrong"), errText(error)); else onSaved();
  };
  return (
    <Sheet visible={!!edit} onClose={onClose} title={edit?.id ? t("care_edit_med") : t("care_add_med")}>
      <Field label={t("care_med_name")} value={f.name} onChangeText={(v) => set("name", v)} placeholder={t("care_med_name_ph")} />
      <View style={{ flexDirection: "row", gap: S.md }}>
        <View style={{ flex: 1 }}><Field label={t("care_dose")} value={f.dose} onChangeText={(v) => set("dose", v)} placeholder={t("care_dose_ph")} /></View>
        <View style={{ flex: 1 }}><Field label={t("care_for_whom")} value={f.person} onChangeText={(v) => set("person", v)} placeholder={t("care_for_whom_ph")} /></View>
      </View>
      <Field label={t("care_times")} value={f.times} onChangeText={(v) => set("times", v)} placeholder="08:00, 20:00" hint={t("care_times_hint")} />
      <Chips value={f.with_food} onChange={(v) => set("with_food", v)} options={(["any", "before", "after"] as const).map((k) => ({ value: k, label: t("care_food_" + k) }))} />
      <View style={{ flexDirection: "row", gap: S.md }}>
        <View style={{ flex: 1 }}><Field label={t("care_refill")} value={f.refill_on} onChangeText={(v) => set("refill_on", v)} placeholder="YYYY-MM-DD" /></View>
        <View style={{ flex: 1 }}><Field label={t("care_end")} value={f.end_on} onChangeText={(v) => set("end_on", v)} placeholder="YYYY-MM-DD" /></View>
      </View>
      <Field label={t("notes_optional")} value={f.notes} onChangeText={(v) => set("notes", v)} multiline />
      {edit?.id ? <Toggle label={t("care_still_taking")} value={f.active} onChange={(v) => set("active", v)} /> : null}
      <Button label={t("save")} icon="checkmark" loading={busy} onPress={save} />
      {edit?.id ? <Button kind="ghost" icon="trash-outline" label={t("delete")} onPress={remove} /> : null}
    </Sheet>
  );
}

// ─────────────── add / edit a visit, stay, caregiver visit, test or note
function EventSheet({ edit, persons, onClose, onSaved }: { edit: Partial<CareEvent> | null; persons: string[]; onClose: () => void; onSaved: () => void }) {
  const { t } = useApp();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [f, setF] = useState({ kind: "appointment" as CareKind, title: "", person: "", place: "", day: todayISO(), time: "10:00", end: "", notes: "", status: "planned" as CareEvent["status"] });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!edit) return;
    const st = edit.starts_at ? new Date(edit.starts_at) : new Date();
    setF({ kind: edit.kind ?? "appointment", title: edit.title ?? "", person: edit.person ?? persons[0] ?? "", place: edit.place ?? "",
      day: edit.starts_at ? localDay(edit.starts_at) : todayISO(), time: edit.id ? hhmm(st.toISOString()) : "10:00",
      end: edit.ends_at ? localDay(edit.ends_at) : "", notes: edit.notes ?? "", status: edit.status ?? "planned" });
  }, [edit]); // eslint-disable-line
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const titleFor = useMemo(() => t("care_kind_" + f.kind), [f.kind, t]);
  const save = async () => {
    const tm = normTime(f.time);
    if (!okDate(f.day) || !tm || (f.end && !okDate(f.end))) { notify(t("bad_date")); return; }
    if (f.end && f.end < f.day) { notify(t("care_end_before")); return; }
    setBusy(true);
    try {
      const row = { kind: f.kind, title: (f.title.trim() || titleFor).slice(0, 120), person: f.person.trim() || null, place: f.place.trim() || null,
        starts_at: new Date(`${f.day}T${tm}:00`).toISOString(), ends_at: f.end ? new Date(`${f.end}T12:00:00`).toISOString() : null,
        notes: f.notes.trim() || null, status: f.status };
      const { error } = edit?.id ? await supabase.from("saath_care_events").update(row).eq("id", edit.id)
        : await supabase.from("saath_care_events").insert({ circle_id: id, ...row });
      if (error) throw error;
      onSaved();
    } catch (e) { notify(t("something_wrong"), errText(e)); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!edit?.id || !(await confirm(t("care_delete_ev_q"), t("care_delete_ev"), t("delete"), t("cancel"), true))) return;
    const { error } = await supabase.from("saath_care_events").delete().eq("id", edit.id);
    if (error) notify(t("something_wrong"), errText(error)); else onSaved();
  };
  return (
    <Sheet visible={!!edit} onClose={onClose} title={edit?.id ? t("care_edit_visit") : t("care_add_visit")}>
      <Chips value={f.kind} onChange={(v) => set("kind", v)} options={CARE_KINDS.map((k) => ({ value: k.kind, label: t("care_kind_" + k.kind), icon: k.icon }))} />
      <Field label={t("care_what")} value={f.title} onChangeText={(v) => set("title", v)} placeholder={titleFor} />
      <View style={{ flexDirection: "row", gap: S.md }}>
        <View style={{ flex: 3 }}><Field label={f.kind === "hospital" ? t("care_admitted") : t("date")} value={f.day} onChangeText={(v) => set("day", v)} placeholder="YYYY-MM-DD" /></View>
        <View style={{ flex: 2 }}><Field label={t("care_time")} value={f.time} onChangeText={(v) => set("time", v)} placeholder="10:00" /></View>
      </View>
      {f.kind === "hospital" ? <Field label={t("care_discharged")} value={f.end} onChangeText={(v) => set("end", v)} placeholder="YYYY-MM-DD" hint={t("care_discharged_hint")} /> : null}
      <View style={{ flexDirection: "row", gap: S.md }}>
        <View style={{ flex: 1 }}><Field label={t("care_for_whom")} value={f.person} onChangeText={(v) => set("person", v)} placeholder={t("care_for_whom_ph")} /></View>
        <View style={{ flex: 1 }}><Field label={f.kind === "caregiver" ? t("care_caregiver_name") : t("care_place")} value={f.place} onChangeText={(v) => set("place", v)} /></View>
      </View>
      <Field label={t("notes_optional")} value={f.notes} onChangeText={(v) => set("notes", v)} multiline />
      {edit?.id && f.kind !== "note" ? (
        <Chips value={f.status} onChange={(v) => set("status", v)} options={(["planned", "done", "missed", "cancelled"] as const).map((k) => ({ value: k, label: t("care_st_" + k) }))} />
      ) : null}
      <Button label={t("save")} icon="checkmark" loading={busy} onPress={save} />
      {edit?.id ? <Button kind="ghost" icon="trash-outline" label={t("delete")} onPress={remove} /> : null}
    </Sheet>
  );
}
