import { router, useLocalSearchParams } from "expo-router";
import React, { useState } from "react";
import { Text, View } from "react-native";
import { Banner, Button, Card, Chips, Loading, Screen, Section } from "../../../components/ui";
import { notify, useApp } from "../../../lib/app";
import { Summary, loadSummary, useLoad } from "../../../lib/data";
import { esc, exportPdf } from "../../../lib/exporter";
import { dateLabel, money, todayISO } from "../../../lib/format";
import { Features, REPORT_GROUPS, groupOf, loadFeatures } from "../../../lib/revenue";
import { errText, supabase } from "../../../lib/supabase";
import { C, S, T } from "../../../lib/theme";
import { signedUrl } from "../../../lib/upload";

/** Year-end report (spending by kind, what each person put in) and an insurance / tax claim pack with the receipts. */
type Basis = "cal" | "fy";
type Bill = { id: string; title: string; amount: number; category: string; spent_on: string; vendor: string | null; saath_receipts: { path: string; mime: string | null }[] };
type Contrib = { member_id: string; kind: string; amount: number; status: string; paid_on: string };

const CSS = `body{font-family:-apple-system,"Noto Sans","Noto Sans Devanagari","Noto Sans Bengali",Arial,sans-serif;color:#0E1A2B;padding:28px;font-size:12px}
h1{color:#1A3A6E;margin:0 0 4px;font-size:22px} h2{font-size:15px;margin:22px 0 8px;color:#112850}
table{width:100%;border-collapse:collapse} th,td{padding:6px 8px;border-bottom:1px solid #E2E7EF;text-align:left;vertical-align:top} th{background:#F4F6FA;font-size:11px;text-transform:uppercase}
td.n,th.n{text-align:right} .muted{color:#63708A} .tot td{font-weight:700;border-top:2px solid #0E1A2B}
.rc{page-break-inside:avoid;margin:14px 0;border:1px solid #E2E7EF;border-radius:8px;padding:10px} .rc img{max-width:100%;max-height:820px;display:block;margin-top:8px}
.note{margin-top:24px;padding:10px;background:#F4F6FA;border-radius:8px;color:#3A4660}`;

export default function Report() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, lang } = useApp();
  const now = new Date();
  const [basis, setBasis] = useState<Basis>("cal");
  const [which, setWhich] = useState<"this" | "last">(now.getMonth() < 3 ? "last" : "this");
  const [busy, setBusy] = useState<string | null>(null);
  const [packGroup, setPackGroup] = useState("rg_medical");

  const range = (): [string, string, string] => {
    const y = now.getFullYear() - (which === "last" ? 1 : 0);
    if (basis === "cal") return [`${y}-01-01`, `${y}-12-31`, String(y)];
    // April–March (India's financial year); "this" = the one we're in
    const start = (now.getMonth() < 3 ? now.getFullYear() - 1 : now.getFullYear()) - (which === "last" ? 1 : 0);
    return [`${start}-04-01`, `${start + 1}-03-31`, `${start}–${String(start + 1).slice(2)}`];
  };
  const [from, to, label] = range();

  const d = useLoad<{ s: Summary; f: Features; bills: Bill[]; contribs: Contrib[] }>(async () => {
    const [s, f, b, c] = await Promise.all([
      loadSummary(id), loadFeatures(id),
      supabase.from("saath_expenses").select("id,title,amount,category,spent_on,vendor,saath_receipts(path,mime)").eq("circle_id", id).gte("spent_on", from).lte("spent_on", to).order("spent_on"),
      supabase.from("saath_contributions").select("member_id,kind,amount,status,paid_on").eq("circle_id", id).gte("paid_on", from).lte("paid_on", to),
    ]);
    if (b.error) throw b.error;
    if (c.error) throw c.error;
    return { s, f, bills: (b.data ?? []) as Bill[], contribs: (c.data ?? []) as Contrib[] };
  }, [id, from, to]);

  if (!d.data) return d.error ? <Screen title={t("rep_title")}><Banner tone="owe" text={errText(d.error)} /></Screen> : <Loading />;
  const { s, f, bills, contribs } = d.data;
  const cur = s.circle.currency;
  const m$ = (n: number) => money(n, cur, lang);
  const total = bills.reduce((a, b) => a + Number(b.amount), 0);
  const withReceipt = bills.filter((b) => b.saath_receipts?.length).length;
  const groups = REPORT_GROUPS.map((g) => {
    const list = bills.filter((b) => groupOf(b.category) === g.key);
    const cats = g.cats.map((c) => ({ c, sum: list.filter((b) => b.category === c).reduce((a, b) => a + Number(b.amount), 0) })).filter((x) => x.sum > 0);
    return { key: g.key, sum: list.reduce((a, b) => a + Number(b.amount), 0), n: list.length, cats };
  }).filter((g) => g.n);
  // what each person put in: confirmed payments + bills they paid themselves − money paid back to them
  const people = s.members.map((m) => {
    const mine = contribs.filter((c) => c.member_id === m.id && c.status === "confirmed");
    const paid = mine.filter((c) => c.kind !== "reimbursement").reduce((a, c) => a + Number(c.amount), 0);
    const back = mine.filter((c) => c.kind === "reimbursement").reduce((a, c) => a + Number(c.amount), 0);
    return { id: m.id, name: m.name, me: !!m.is_me, paid, back, net: paid - back };
  }).filter((p) => p.paid || p.back);
  const me = people.find((p) => p.me);
  const period = `${dateLabel(from, lang, true)} – ${dateLabel(to > todayISO() ? todayISO() : to, lang, true)}`;
  const head = (title: string) => `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>
    <h1>${esc(title)}</h1><div class="muted">${esc(s.circle.name)} · ${esc(period)} · ${esc(cur)}</div>`;
  const foot = `<div class="note">${esc(t("rep_disclaimer"))}</div><p class="muted">${esc(t("generated_by", { date: dateLabel(new Date(), lang, true) }))}</p></body></html>`;

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try { await fn(); } catch (e) { notify(t("something_wrong"), errText(e)); } finally { setBusy(null); }
  };

  const yearPdf = () => run("year", async () => {
    const html = head(t("rep_pdf_title", { year: label })) + `
      <h2>${esc(t("rep_by_kind"))}</h2>
      <table><tr><th>${esc(t("category"))}</th><th class="n">${esc(t("rep_bills"))}</th><th class="n">${esc(t("amount"))}</th></tr>
      ${groups.map((g) => `<tr><td><b>${esc(t(g.key))}</b><br><span class="muted">${g.cats.map((c) => `${esc(t("cat_" + c.c))} ${esc(m$(c.sum))}`).join(" · ")}</span></td><td class="n">${g.n}</td><td class="n">${esc(m$(g.sum))}</td></tr>`).join("")}
      <tr class="tot"><td>${esc(t("total"))}</td><td class="n">${bills.length}</td><td class="n">${esc(m$(total))}</td></tr></table>
      <p class="muted">${esc(t("rep_receipts_line", { n: withReceipt, total: bills.length }))}</p>
      <h2>${esc(t("rep_who_paid"))}</h2>
      <table><tr><th>${esc(t("name"))}</th><th class="n">${esc(t("rep_put_in"))}</th><th class="n">${esc(t("rep_paid_back"))}</th><th class="n">${esc(t("rep_net"))}</th></tr>
      ${people.map((p) => `<tr><td>${esc(p.name)}</td><td class="n">${esc(m$(p.paid))}</td><td class="n">${p.back ? esc(m$(p.back)) : "—"}</td><td class="n"><b>${esc(m$(p.net))}</b></td></tr>`).join("")}
      </table>
      <h2>${esc(t("tab_expenses"))} (${bills.length})</h2>
      <table><tr><th>${esc(t("date"))}</th><th>${esc(t("item"))}</th><th>${esc(t("category"))}</th><th class="n">${esc(t("amount"))}</th></tr>
      ${bills.map((b) => `<tr><td>${esc(dateLabel(b.spent_on, lang, true))}</td><td>${esc(b.title)}${b.vendor ? ` <span class="muted">· ${esc(b.vendor)}</span>` : ""}${b.saath_receipts?.length ? " 📎" : ""}</td><td>${esc(t("cat_" + b.category))}</td><td class="n">${esc(m$(b.amount))}</td></tr>`).join("")}
      </table>` + foot;
    await exportPdf(html, `${s.circle.name}-${label}.pdf`);
  });

  const myPdf = () => run("mine", async () => {
    if (!me) return;
    const html = head(t("rep_my_title", { name: me.name, year: label })) + `
      <p style="font-size:14px;line-height:1.6;margin-top:18px">${esc(t("rep_my_text", { name: me.name, amount: m$(me.net), circle: s.circle.name, period }))}</p>
      <table><tr><th>${esc(t("rep_put_in"))}</th><th class="n">${esc(t("rep_paid_back"))}</th><th class="n">${esc(t("rep_net"))}</th></tr>
      <tr><td>${esc(m$(me.paid))}</td><td class="n">${me.back ? esc(m$(me.back)) : "—"}</td><td class="n"><b>${esc(m$(me.net))}</b></td></tr></table>
      <h2>${esc(t("rep_spent_on"))}</h2>
      <table>${groups.map((g) => `<tr><td>${esc(t(g.key))}</td><td class="n">${esc(m$(g.sum))}</td></tr>`).join("")}
      <tr class="tot"><td>${esc(t("total"))}</td><td class="n">${esc(m$(total))}</td></tr></table>` + foot;
    await exportPdf(html, `${me.name}-${s.circle.name}-${label}.pdf`);
  });

  const pack = () => run("pack", async () => {
    const list = bills.filter((b) => groupOf(b.category) === packGroup);
    const sum = list.reduce((a, b) => a + Number(b.amount), 0);
    let imgs = 0;
    const parts: string[] = [];
    for (const b of list) {
      const rs = b.saath_receipts ?? [];
      const blocks: string[] = [];
      for (const r of rs) {
        const isImg = (r.mime ?? "").startsWith("image/") || /\.(jpe?g|png|webp)$/i.test(r.path);
        if (isImg && imgs < 80) {
          const u = await signedUrl(r.path);
          if (u) { blocks.push(`<img src="${esc(u)}">`); imgs++; continue; }
        }
        blocks.push(`<div class="muted">${esc(t("rep_pdf_in_app"))}</div>`);
      }
      parts.push(`<div class="rc"><b>${esc(dateLabel(b.spent_on, lang, true))} · ${esc(b.title)}</b> — ${esc(m$(b.amount))}
        <div class="muted">${esc(t("cat_" + b.category))}${b.vendor ? ` · ${esc(b.vendor)}` : ""}${rs.length ? "" : ` · ${esc(t("rep_no_receipt"))}`}</div>${blocks.join("")}</div>`);
    }
    const html = head(t("rep_pack_title", { what: t(packGroup) })) + `
      <h2>${esc(t("rep_pack_summary"))}</h2>
      <table><tr><th>${esc(t("date"))}</th><th>${esc(t("item"))}</th><th class="n">${esc(t("amount"))}</th></tr>
      ${list.map((b) => `<tr><td>${esc(dateLabel(b.spent_on, lang, true))}</td><td>${esc(b.title)}${b.vendor ? ` <span class="muted">· ${esc(b.vendor)}</span>` : ""}</td><td class="n">${esc(m$(b.amount))}</td></tr>`).join("")}
      <tr class="tot"><td colspan="2">${esc(t("total"))}</td><td class="n">${esc(m$(sum))}</td></tr></table>
      <h2 style="page-break-before:always">${esc(t("rep_receipts"))}</h2>${parts.join("")}` + foot;
    await exportPdf(html, `${s.circle.name}-${t(packGroup)}-${label}.pdf`);
  });

  return (
    <Screen title={t("rep_title")} subtitle={s.circle.name}>
      {!f.report ? (
        <Card tone="accent">
          <Text style={[T.h3, { color: C.ink }]}>{t("rep_locked_t")}</Text>
          <Text style={[T.small, { color: C.ink2 }]}>{t("rep_locked")}</Text>
          <Button icon="sparkles-outline" kind="accent" label={t("plus_title")} onPress={() => router.push({ pathname: "/circle/[id]/plus", params: { id } })} />
        </Card>
      ) : null}
      <Chips value={basis} onChange={setBasis} options={[{ value: "cal", label: t("rep_cal") }, { value: "fy", label: t("rep_fy") }]} />
      <Chips value={which} onChange={setWhich} options={[{ value: "this", label: t("rep_this") }, { value: "last", label: t("rep_last") }]} />
      <Card>
        <Text style={[T.small, { color: C.ink3 }]}>{period}</Text>
        <Text style={[T.hero, { color: C.ink }]}>{m$(total)}</Text>
        <Text style={[T.small, { color: C.ink2 }]}>{t("rep_summary", { n: bills.length, r: withReceipt })}</Text>
      </Card>
      {groups.length ? (
        <Section title={t("rep_by_kind")}>
          <Card>
            {groups.map((g) => (
              <View key={g.key} style={{ flexDirection: "row", gap: S.sm, paddingVertical: 4 }}>
                <Text style={[T.body, { color: C.ink, flex: 1, fontWeight: "600" }]}>{t(g.key)}</Text>
                <Text style={[T.small, { color: C.ink3 }]}>{t("n_bills", { n: g.n })}</Text>
                <Text style={[T.body, { color: C.ink, fontWeight: "700", minWidth: 90, textAlign: "right" }]}>{m$(g.sum)}</Text>
              </View>
            ))}
          </Card>
        </Section>
      ) : <Banner tone="primary" text={t("none_in_range")} />}
      {people.length ? (
        <Section title={t("rep_who_paid")}>
          <Card>
            {people.map((p) => (
              <View key={p.id} style={{ flexDirection: "row", gap: S.sm, paddingVertical: 4 }}>
                <Text style={[T.body, { color: C.ink, flex: 1 }]} numberOfLines={1}>{p.name}{p.me ? ` (${t("you")})` : ""}</Text>
                <Text style={[T.body, { color: C.ink, fontWeight: "700" }]}>{m$(p.net)}</Text>
              </View>
            ))}
          </Card>
        </Section>
      ) : null}
      <Section title={t("rep_downloads")}>
        <Button icon="document-text-outline" label={t("rep_year_pdf")} disabled={!f.report || !bills.length} loading={busy === "year"} onPress={yearPdf} />
        {me ? <Button kind="secondary" icon="person-outline" label={t("rep_my_pdf")} disabled={!f.report} loading={busy === "mine"} onPress={myPdf} /> : null}
      </Section>
      <Section title={t("rep_pack_t")}>
        <Card>
          <Text style={[T.small, { color: C.ink2 }]}>{t("rep_pack")}</Text>
          <Chips value={packGroup} onChange={setPackGroup} options={groups.map((g) => ({ value: g.key, label: t(g.key) }))} />
          <Button kind="secondary" icon="folder-open-outline" label={t("rep_pack_btn")} disabled={!f.report || !groups.some((g) => g.key === packGroup)} loading={busy === "pack"} onPress={pack} />
        </Card>
      </Section>
      <Text style={[T.tiny, { color: C.ink3 }]}>{t("rep_disclaimer")}</Text>
    </Screen>
  );
}
