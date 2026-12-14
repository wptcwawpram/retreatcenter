-- ════════════════════════════════════════════════════════════════
-- Inventory condition: how many of an item actually WORK.
-- Run once in Supabase > SQL Editor. Safe to re-run.
--
--   quantity          = how many you own and still have (total)
--   qty_faulty        = of those, broken and waiting
--   qty_repair        = of those, away / being repaired
--   working           = quantity - qty_faulty - qty_repair (worked out in the app)
--   qty_written_off   = beyond repair and removed (kept for the record)
-- Every fault / repair / write-off is logged in inventory_condition_log.
-- ════════════════════════════════════════════════════════════════

alter table inventory_items add column if not exists qty_faulty      int not null default 0;
alter table inventory_items add column if not exists qty_repair      int not null default 0;
alter table inventory_items add column if not exists qty_written_off int not null default 0;

create table if not exists inventory_condition_log (
  id         uuid primary key default gen_random_uuid(),
  item_id    uuid not null references inventory_items(id) on delete cascade,
  at         timestamptz not null default now(),
  action     text not null check (action in ('FAULT', 'TO_REPAIR', 'REPAIRED', 'WRITE_OFF')),
  qty        int not null check (qty > 0),
  from_state text,          -- working | faulty | repair
  note       text,
  cost       numeric(10,2),
  by_id      uuid,
  by_name    text
);

create index if not exists idx_inv_condition_item on inventory_condition_log (item_id, at desc);

-- Read and written only through the app's server routes
alter table inventory_condition_log enable row level security;

-- Include it in the audit log (if migration-audit-log.sql has been run)
do $$
begin
  if exists (select 1 from pg_proc where proname = 'audit_trigger') then
    execute 'drop trigger if exists audit_inventory_condition_log on inventory_condition_log';
    execute 'create trigger audit_inventory_condition_log after insert or update or delete on inventory_condition_log for each row execute function audit_trigger()';
  end if;
end $$;
