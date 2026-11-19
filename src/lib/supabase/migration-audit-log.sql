-- ════════════════════════════════════════════════════════════════
-- Audit log: who changed what, and when.
-- Run once in Supabase > SQL Editor. Safe to re-run.
--
-- Every insert / update / delete on the key tables is recorded by a
-- database trigger, so nothing slips through (dashboard, website, Paystack
-- webhook, or someone editing in Supabase directly).
--   actor: the signed-in staff member (auth.uid()), or, for server routes
--          using the service key, the staff id the app passes in the
--          x-actor-id header. Website / system actions have no actor.
--   changes: for updates only the fields that changed, as [old, new].
-- The log is read-only: no one can edit or delete entries from the app.
-- ════════════════════════════════════════════════════════════════

create table if not exists audit_logs (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  actor_id    uuid,
  actor_name  text,
  source      text not null default 'system',   -- staff | website | system | database
  action      text not null,                    -- INSERT | UPDATE | DELETE
  table_name  text not null,
  record_id   text,
  summary     text,
  changes     jsonb
);

create index if not exists idx_audit_logs_at     on audit_logs (at desc);
create index if not exists idx_audit_logs_record on audit_logs (table_name, record_id);
create index if not exists idx_audit_logs_actor  on audit_logs (actor_id);

-- No policies = no direct client access. The dashboard reads it through
-- /api/audit (admins and staff granted "Audit Log" access only).
alter table audit_logs enable row level security;

create or replace function audit_trim(v jsonb) returns jsonb
language sql immutable as $$
  -- keep the log small: replace huge values (e.g. base64 images) with a note
  select case
    when v is null then null
    when length(v::text) > 400 then to_jsonb('(large value)'::text)
    else v
  end
$$;

create or replace function audit_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_actor   uuid;
  v_claims  jsonb;
  v_headers jsonb;
  v_role    text;
  v_hdr     text;
  v_src     text;
  v_name    text;
  v_old     jsonb;
  v_new     jsonb;
  v_changes jsonb := '{}'::jsonb;
  v_row     jsonb;
  k         text;
begin
  begin v_claims  := nullif(current_setting('request.jwt.claims', true), '')::jsonb; exception when others then v_claims := null; end;
  begin v_headers := nullif(current_setting('request.headers', true), '')::jsonb;    exception when others then v_headers := null; end;
  v_role  := coalesce(v_claims ->> 'role', '');
  v_actor := auth.uid();

  -- Server routes use the service key; they pass the signed-in staff id.
  -- Only trusted for service-role requests (the key never leaves the server).
  if v_actor is null and v_role = 'service_role' then
    v_hdr := v_headers ->> 'x-actor-id';
    if v_hdr ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      v_actor := v_hdr::uuid;
    end if;
  end if;

  if v_actor is not null then
    v_src := 'staff';
    select full_name into v_name from profiles where id = v_actor;
  elsif v_role = 'service_role' then
    v_src := coalesce(nullif(v_headers ->> 'x-actor-source', ''), 'system');
  elsif v_role = 'anon' then
    v_src := 'website';
  else
    v_src := 'database';   -- e.g. edited in the Supabase dashboard / SQL editor
  end if;

  if tg_op in ('UPDATE', 'DELETE') then v_old := to_jsonb(old); end if;
  if tg_op in ('UPDATE', 'INSERT') then v_new := to_jsonb(new); end if;

  -- Never store secrets: mask them (a change is still recorded, not the value)
  if v_old ? 'invite_token' and v_old ->> 'invite_token' is not null then v_old := jsonb_set(v_old, '{invite_token}', '"(hidden)"'); end if;
  if v_new ? 'invite_token' and v_new ->> 'invite_token' is not null then v_new := jsonb_set(v_new, '{invite_token}', '"(hidden)"'); end if;
  if tg_table_name = 'settings' and coalesce(v_new ->> 'key', v_old ->> 'key') ~* '(secret|token|password|api_key)' then
    if v_old ? 'value' then v_old := jsonb_set(v_old, '{value}', to_jsonb('(hidden) ' || md5(coalesce(v_old ->> 'value', '')))); end if;
    if v_new ? 'value' then v_new := jsonb_set(v_new, '{value}', to_jsonb('(hidden) ' || md5(coalesce(v_new ->> 'value', '')))); end if;
  end if;

  if tg_op = 'UPDATE' then
    for k in select jsonb_object_keys(v_new) loop
      if k in ('updated_at') then continue; end if;
      if (v_new -> k) is distinct from (v_old -> k) then
        v_changes := v_changes || jsonb_build_object(k, jsonb_build_array(audit_trim(v_old -> k), audit_trim(v_new -> k)));
      end if;
    end loop;
    if v_changes = '{}'::jsonb then return null; end if;   -- nothing really changed
  else
    v_row := coalesce(v_new, v_old);
    for k in select jsonb_object_keys(v_row) loop
      if k in ('created_at', 'updated_at') then continue; end if;
      if (v_row -> k) is null or (v_row -> k) = 'null'::jsonb then continue; end if;
      v_changes := v_changes || jsonb_build_object(k, audit_trim(v_row -> k));
    end loop;
  end if;

  v_row := coalesce(v_new, v_old);
  insert into audit_logs (actor_id, actor_name, source, action, table_name, record_id, summary, changes)
  values (
    v_actor, v_name, v_src, tg_op, tg_table_name,
    coalesce(v_row ->> 'id', v_row ->> 'key'),
    left(coalesce(v_row ->> 'reference', v_row ->> 'full_name', v_row ->> 'name', v_row ->> 'number',
                  v_row ->> 'key', v_row ->> 'description', v_row ->> 'title'), 120),
    v_changes
  );
  return null;
exception when others then
  -- auditing must never block the real change
  return null;
end;
$$;

-- Attach to every key table that exists
do $$
declare
  t text;
begin
  foreach t in array array[
    'bookings', 'payments', 'guests', 'rooms', 'venues', 'events',
    'finance_records', 'finance_accounts', 'finance_transfers', 'finance_categories',
    'settings', 'profiles', 'inventory_items', 'complaints', 'housekeeping_tasks'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists audit_%1$s on %1$I', t);
      execute format('create trigger audit_%1$s after insert or update or delete on %1$I for each row execute function audit_trigger()', t);
    end if;
  end loop;
end $$;
