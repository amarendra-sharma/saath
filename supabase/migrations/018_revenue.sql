-- 018: revenue features. Additive only: nothing existing changes, no existing data is touched.
-- * saath_partners / saath_partner_clicks : referral partners (money transfer, labs, pharmacies). The app shows a partner,
--   the person taps it, the click is counted (circle + country only, no person) and the partner's (referral) link opens.
-- * Bengu Care: medicines + dose log, appointments / hospital stays / caregiver visits / tests.
-- * Feature switches: care_paid_enabled / report_paid_enabled (off = free for everyone, as today).
-- * Organisation price per member per month on saath_pricing.

-- ───────── partners
create table if not exists public.saath_partners (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('transfer','lab','pharmacy','insurance','other')),
  name       text not null check (length(btrim(name)) between 1 and 60),
  url        text not null check (url ~ '^https://'),
  blurb      text check (length(blurb) <= 200),
  countries  text[] not null default '{}',   -- transfer: countries sent FROM; health: the circle's country. empty = everywhere
  purposes   text[] not null default '{}',   -- circle purposes it fits. empty = all
  active     boolean not null default true,
  sort       smallint not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.saath_partners enable row level security;
revoke all on public.saath_partners from anon, authenticated;

create table if not exists public.saath_partner_clicks (
  id         bigserial primary key,
  partner_id uuid not null references public.saath_partners(id) on delete cascade,
  circle_id  uuid references public.saath_circles(id) on delete set null,
  country    text,
  created_at timestamptz not null default now()
);
create index if not exists saath_partner_clicks_p on public.saath_partner_clicks(partner_id, created_at desc);
alter table public.saath_partner_clicks enable row level security;
revoke all on public.saath_partner_clicks from anon, authenticated;

-- today's three transfer links, unchanged; replace the URLs with referral links in the admin console once signed up
insert into public.saath_partners (kind, name, url, sort)
select v.kind, v.name, v.url, v.sort from (values
  ('transfer', 'Wise', 'https://wise.com/send', 1),
  ('transfer', 'Remitly', 'https://www.remitly.com', 2),
  ('transfer', 'Western Union', 'https://www.westernunion.com', 3)) v(kind, name, url, sort)
where not exists (select 1 from public.saath_partners p where p.name = v.name and p.kind = v.kind);

-- partners to show in a circle (no URL: the link comes from saath_partner_open so the click is counted)
create or replace function public.saath_partners_for(p_kind text, p_circle uuid, p_country text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare pur text;
begin
  if not public.saath_is_member(p_circle) then raise exception 'not a member'; end if;
  select purpose into pur from public.saath_circles where id = p_circle;
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'kind', p.kind, 'name', p.name, 'blurb', p.blurb) order by p.sort, p.name)
    from public.saath_partners p
   where p.active and p.kind = p_kind
     and (cardinality(p.countries) = 0 or upper(coalesce(p_country, '')) = any(p.countries))
     and (cardinality(p.purposes) = 0 or pur = any(p.purposes))), '[]'::jsonb);
end $$;
revoke all on function public.saath_partners_for(text, uuid, text) from public, anon;
grant execute on function public.saath_partners_for(text, uuid, text) to authenticated;

create or replace function public.saath_partner_open(p_partner uuid, p_circle uuid, p_country text)
returns text language plpgsql security definer set search_path = '' as $$
declare u text;
begin
  if not public.saath_is_member(p_circle) then raise exception 'not a member'; end if;
  select url into u from public.saath_partners where id = p_partner and active;
  if u is null then raise exception 'not_found'; end if;
  insert into public.saath_partner_clicks (partner_id, circle_id, country) values (p_partner, p_circle, left(upper(p_country), 2));
  return u;
end $$;
revoke all on function public.saath_partner_open(uuid, uuid, text) from public, anon;
grant execute on function public.saath_partner_open(uuid, uuid, text) to authenticated;

create or replace function public.saath_admin_partners()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.saath_admin_guard();
  return coalesce((select jsonb_agg(to_jsonb(p) || jsonb_build_object(
      'clicks_30d', (select count(*) from public.saath_partner_clicks k where k.partner_id = p.id and k.created_at > now() - interval '30 days'),
      'clicks_all', (select count(*) from public.saath_partner_clicks k where k.partner_id = p.id)) order by p.kind, p.sort, p.name)
    from public.saath_partners p), '[]'::jsonb);
end $$;
revoke all on function public.saath_admin_partners() from public, anon;
grant execute on function public.saath_admin_partners() to authenticated;

create or replace function public.saath_admin_save_partner(p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare i uuid := nullif(p ->> 'id', '')::uuid;
  cs text[] := coalesce((select array_agg(upper(btrim(x))) from jsonb_array_elements_text(coalesce(p -> 'countries', '[]'::jsonb)) x where btrim(x) <> ''), '{}');
  ps text[] := coalesce((select array_agg(btrim(x)) from jsonb_array_elements_text(coalesce(p -> 'purposes', '[]'::jsonb)) x where btrim(x) <> ''), '{}');
begin
  perform public.saath_admin_guard();
  if i is null then
    insert into public.saath_partners (kind, name, url, blurb, countries, purposes, active, sort)
    values (p ->> 'kind', btrim(p ->> 'name'), btrim(p ->> 'url'), nullif(btrim(coalesce(p ->> 'blurb', '')), ''), cs, ps,
            coalesce((p ->> 'active')::boolean, true), coalesce((p ->> 'sort')::smallint, 0))
    returning id into i;
  else
    update public.saath_partners set kind = p ->> 'kind', name = btrim(p ->> 'name'), url = btrim(p ->> 'url'),
      blurb = nullif(btrim(coalesce(p ->> 'blurb', '')), ''), countries = cs, purposes = ps,
      active = coalesce((p ->> 'active')::boolean, true), sort = coalesce((p ->> 'sort')::smallint, 0), updated_at = now()
     where id = i;
  end if;
  return i;
end $$;
revoke all on function public.saath_admin_save_partner(jsonb) from public, anon;
grant execute on function public.saath_admin_save_partner(jsonb) to authenticated;

-- ───────── feature switches (off = free for everyone)
insert into public.saath_ai_config (key, value, note) values
  ('care_paid_enabled',   'false', 'Bengu Care (medicines, visits, hospital stays) needs Plus: true = Plus only, false = free for everyone'),
  ('report_paid_enabled', 'false', 'Year-end report and claim pack need Plus: true = Plus only, false = free for everyone')
on conflict (key) do nothing;

create or replace function public.saath_circle_features(p_circle uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare c public.saath_circles; plus_on boolean; care_paid boolean; report_paid boolean;
begin
  if coalesce(auth.role(), '') <> 'service_role' and not public.saath_is_member(p_circle) and not public.saath_is_admin() then
    raise exception 'not a member';
  end if;
  select * into c from public.saath_circles where id = p_circle;
  if c.id is null then return null; end if;
  select coalesce((value)::text::boolean, false) into care_paid from public.saath_ai_config where key = 'care_paid_enabled';
  select coalesce((value)::text::boolean, false) into report_paid from public.saath_ai_config where key = 'report_paid_enabled';
  plus_on := c.plan = 'plus' and (c.plus_until is null or c.plus_until > now());
  return jsonb_build_object('plus', plus_on,
    'care', plus_on or not coalesce(care_paid, false) or public.saath_is_admin(),
    'report', plus_on or not coalesce(report_paid, false) or public.saath_is_admin(),
    'care_paid', coalesce(care_paid, false), 'report_paid', coalesce(report_paid, false));
end $$;
revoke all on function public.saath_circle_features(uuid) from public, anon;
grant execute on function public.saath_circle_features(uuid) to authenticated, service_role;

create or replace function public.saath_care_on(p_circle uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((public.saath_circle_features(p_circle) ->> 'care')::boolean, false);
$$;
revoke all on function public.saath_care_on(uuid) from public, anon;
grant execute on function public.saath_care_on(uuid) to authenticated;

-- ───────── Bengu Care
create table if not exists public.saath_care_meds (
  id         uuid primary key default gen_random_uuid(),
  circle_id  uuid not null references public.saath_circles(id) on delete cascade,
  person     text check (length(person) <= 80),             -- who it is for (a circle can care for two parents)
  name       text not null check (length(btrim(name)) between 1 and 120),
  dose       text check (length(dose) <= 80),
  times      text[] not null default '{}',                    -- 'HH:MM' slots
  with_food  text not null default 'any' check (with_food in ('any','before','after')),
  start_on   date not null default current_date,
  end_on     date,
  refill_on  date,
  notes      text check (length(notes) <= 500),
  active     boolean not null default true,
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists saath_care_meds_c on public.saath_care_meds(circle_id);

create table if not exists public.saath_care_doses (
  med_id     uuid not null references public.saath_care_meds(id) on delete cascade,
  circle_id  uuid not null references public.saath_circles(id) on delete cascade,
  day        date not null,
  slot       text not null,
  given      boolean not null default true,
  by_user    uuid not null default auth.uid(),
  at         timestamptz not null default now(),
  primary key (med_id, day, slot)
);
create index if not exists saath_care_doses_c on public.saath_care_doses(circle_id, day);

create table if not exists public.saath_care_events (
  id         uuid primary key default gen_random_uuid(),
  circle_id  uuid not null references public.saath_circles(id) on delete cascade,
  kind       text not null check (kind in ('appointment','hospital','caregiver','test','note')),
  title      text not null check (length(btrim(title)) between 1 and 120),
  person     text check (length(person) <= 80),
  place      text check (length(place) <= 120),
  starts_at  timestamptz not null,
  ends_at    timestamptz,
  status     text not null default 'planned' check (status in ('planned','done','missed','cancelled')),
  notes      text check (length(notes) <= 1000),
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists saath_care_events_c on public.saath_care_events(circle_id, starts_at desc);

alter table public.saath_care_meds   enable row level security;
alter table public.saath_care_doses  enable row level security;
alter table public.saath_care_events enable row level security;

-- every member can read; members can add and update while Care is on for the circle (reading always works,
-- so nothing is lost if a plan ends); only the person who added a row or an organiser can delete it
do $$ declare t text; begin
  foreach t in array array['saath_care_meds','saath_care_doses','saath_care_events'] loop
    execute format('drop policy if exists %1$s_read on public.%1$s', t);
    execute format('drop policy if exists %1$s_insert on public.%1$s', t);
    execute format('drop policy if exists %1$s_update on public.%1$s', t);
    execute format('create policy %1$s_read on public.%1$s for select to authenticated using (public.saath_is_member(circle_id))', t);
    execute format('create policy %1$s_insert on public.%1$s for insert to authenticated with check (public.saath_is_member(circle_id) and public.saath_care_on(circle_id))', t);
    execute format('create policy %1$s_update on public.%1$s for update to authenticated using (public.saath_is_member(circle_id)) with check (public.saath_is_member(circle_id) and public.saath_care_on(circle_id))', t);
  end loop;
end $$;
drop policy if exists saath_care_meds_delete on public.saath_care_meds;
create policy saath_care_meds_delete on public.saath_care_meds for delete to authenticated
  using (public.saath_is_member(circle_id) and (created_by = auth.uid() or public.saath_is_admin(circle_id)));
drop policy if exists saath_care_events_delete on public.saath_care_events;
create policy saath_care_events_delete on public.saath_care_events for delete to authenticated
  using (public.saath_is_member(circle_id) and (created_by = auth.uid() or public.saath_is_admin(circle_id)));
drop policy if exists saath_care_doses_delete on public.saath_care_doses;
create policy saath_care_doses_delete on public.saath_care_doses for delete to authenticated
  using (public.saath_is_member(circle_id) and (by_user = auth.uid() or public.saath_is_admin(circle_id)));
grant select, insert, update, delete on public.saath_care_meds, public.saath_care_doses, public.saath_care_events to authenticated;

-- dose ticks are always written by the person ticking
create or replace function public.saath_care_dose_owner()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.by_user := auth.uid(); new.at := now();
  if not exists (select 1 from public.saath_care_meds m where m.id = new.med_id and m.circle_id = new.circle_id) then raise exception 'bad_med'; end if;
  return new;
end $$;
drop trigger if exists saath_care_dose_owner on public.saath_care_doses;
create trigger saath_care_dose_owner before insert or update on public.saath_care_doses
  for each row execute function public.saath_care_dose_owner();
revoke all on function public.saath_care_dose_owner() from public, anon, authenticated;

-- care rows: creator can't be spoofed, updated_at kept current
create or replace function public.saath_care_touch()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then new.created_by := auth.uid(); else new.created_by := old.created_by; new.circle_id := old.circle_id; end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists saath_care_meds_touch on public.saath_care_meds;
create trigger saath_care_meds_touch before insert or update on public.saath_care_meds for each row execute function public.saath_care_touch();
drop trigger if exists saath_care_events_touch on public.saath_care_events;
create trigger saath_care_events_touch before insert or update on public.saath_care_events for each row execute function public.saath_care_touch();
revoke all on function public.saath_care_touch() from public, anon, authenticated;

-- ───────── organisations (housing societies, temples, clubs): price per member per month
alter table public.saath_pricing add column if not exists org_per_member numeric not null default 0 check (org_per_member >= 0);
update public.saath_pricing set org_per_member = case tier when 'A' then 0.30 when 'B' then 0.15 when 'C' then 0.10 else 0.05 end
 where org_per_member = 0;

create or replace function public.saath_admin_set_org_price(p_country text, p_value numeric)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.saath_admin_guard();
  if p_value is null or p_value < 0 then raise exception 'bad_value'; end if;
  update public.saath_pricing set org_per_member = p_value, updated_at = now() where country = p_country;
end $$;
revoke all on function public.saath_admin_set_org_price(text, numeric) from public, anon;
grant execute on function public.saath_admin_set_org_price(text, numeric) to authenticated;
