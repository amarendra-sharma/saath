import { router, useLocalSearchParams } from "expo-router";
import React, { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { Banner, Button, Card, Field, Icon, Loading, Screen, Section } from "../../../components/ui";
import { notify, useApp } from "../../../lib/app";
import { Summary, loadSummary, useLoad } from "../../../lib/data";
import { errText, supabase } from "../../../lib/supabase";
import { C, S, T } from "../../../lib/theme";

/** Add many people at once (a housing society, temple, club or class): one person per line, "Name, phone, email".
 *  New people start at 0% share; the organiser sets shares afterwards, so no existing bill is re-split here. */
type Line = { name: string; phone: string | null; email: string | null; error: string | null; dup: boolean };
// a local 10-digit number gets the circle's country code (India, Nepal, Bangladesh, US/Canada); anything else needs "+"
const DIAL: Record<string, string> = { IN: "91", NP: "977", BD: "880", US: "1", CA: "1" };
const normPhone = (s: string, country: string) => {
  let d = s.replace(/[^\d+]/g, "");
  if (!d) return "";
  if (d.startsWith("+")) return d;
  if (d.startsWith("00")) return "+" + d.slice(2);
  d = d.replace(/^0/, "");
  return DIAL[country] && d.length === 10 ? `+${DIAL[country]}${d}` : "+" + d;
};

export default function Bulk() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, lang } = useApp();
  const sum = useLoad<Summary>(() => loadSummary(id), [id]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const s = sum.data;
  const known = useMemo(() => new Set((s?.members ?? []).flatMap((m) => [m.name.toLowerCase(), m.phone ?? "", m.email ?? ""]).filter(Boolean)), [s]);
  const lines: Line[] = useMemo(() => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 300).map((l) => {
    const parts = l.split(/[,;\t]/).map((x) => x.trim()).filter(Boolean);
    const name = parts.find((x) => !/@/.test(x) && !/^\+?[\d\s()-]{7,}$/.test(x)) ?? "";
    const phoneRaw = parts.find((x) => /^\+?[\d\s()-]{7,}$/.test(x)) ?? "";
    const email = (parts.find((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)) ?? "").toLowerCase();
    const phone = phoneRaw ? normPhone(phoneRaw, (s?.circle.country || "").toUpperCase()) : "";
    let error: string | null = null;
    if (!name || name.length > 80) error = t("bulk_no_name");
    else if (phone && !/^\+\d{8,15}$/.test(phone)) error = t("bad_phone");
    const dup = known.has(name.toLowerCase()) || (!!phone && known.has(phone)) || (!!email && known.has(email));
    return { name, phone: phone || null, email: email || null, error, dup };
  }), [text, known, t, s]);
  if (!s) return <Loading />;
  if (!s.is_admin) return <Screen title={t("bulk_title")}><Banner tone="owe" text={t("bulk_admin_only")} /></Screen>;
  const good = lines.filter((l) => !l.error && !l.dup);

  const add = async () => {
    if (!good.length) return;
    setBusy(true);
    try {
      const rows = good.map((l) => ({ circle_id: id, display_name: l.name, phone: l.phone, email: l.email, role: "member", language: lang,
        notify_whatsapp: !!l.phone, notify_email: !!l.email }));
      for (let i = 0; i < rows.length; i += 50) {
        const { error } = await supabase.from("saath_members").insert(rows.slice(i, i + 50));
        if (error) throw error;
      }
      notify(t("bulk_done", { n: rows.length }), t("bulk_done_next"));
      router.replace({ pathname: "/circle/[id]/shares", params: { id } });
    } catch (e) { notify(t("something_wrong"), errText(e)); } finally { setBusy(false); }
  };

  return (
    <Screen title={t("bulk_title")} subtitle={s.circle.name}
      footer={<Button icon="person-add-outline" label={t("bulk_add", { n: good.length })} disabled={!good.length} loading={busy} onPress={add} />}>
      <Text style={[T.small, { color: C.ink2 }]}>{t("bulk_intro")}</Text>
      <Field label={t("bulk_paste")} value={text} onChangeText={setText} multiline style={{ minHeight: 180 }}
        placeholder={"Asha Sharma, 98765 43210\nRavi Kumar, +977 9841234567, ravi@example.com\nFlat 4B – Mehta"} autoCapitalize="words" />
      <Banner tone="primary" icon="pie-chart-outline" text={t("bulk_shares_note")} />
      {lines.length ? (
        <Section title={t("bulk_preview", { n: lines.length })}>
          <Card style={{ paddingVertical: 4 }}>
            {lines.map((l, i) => (
              <View key={i} style={[{ flexDirection: "row", gap: S.sm, paddingVertical: 8, alignItems: "center" }, i < lines.length - 1 && { borderBottomWidth: 1, borderBottomColor: C.line }]}>
                <Icon name={l.error ? "alert-circle" : l.dup ? "copy-outline" : "checkmark-circle"} size={20} color={l.error ? C.owe : l.dup ? C.pending : C.ok} />
                <View style={{ flex: 1 }}>
                  <Text style={[T.body, { color: C.ink, fontWeight: "600" }]} numberOfLines={1}>{l.name || "—"}</Text>
                  <Text style={[T.tiny, { color: l.error ? C.owe : C.ink3 }]} numberOfLines={1}>{l.error ?? (l.dup ? t("bulk_dup") : [l.phone, l.email].filter(Boolean).join(" · ") || t("bulk_no_contact"))}</Text>
                </View>
              </View>
            ))}
          </Card>
        </Section>
      ) : null}
    </Screen>
  );
}
