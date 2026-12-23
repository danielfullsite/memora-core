-- Apply once in Supabase. Rows are client-reported observations, never approvals.
begin;
create table public.memora_reindex_history (
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  project text not null check(project ~ '^[a-zA-Z0-9_-]{1,55}$'),
  event_id uuid not null,
  build text not null check(build ~ '^[a-f0-9]{64}$'),
  evidence text not null check(evidence ~ '^[a-f0-9]{64}$'),
  verdict text not null check(verdict in ('PASS','BLOCK','HOLD')),
  total integer not null check(total between 0 and 100),
  blocked integer not null check(blocked between 0 and total),
  held integer not null check(held between 0 and total-blocked),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(owner_id, project, event_id),
  check (verdict <> 'PASS' or (total > 0 and blocked = 0 and held = 0)),
  check ((verdict = 'BLOCK') = (blocked > 0))
);
create index memora_history_latest on public.memora_reindex_history
  (owner_id, project, recorded_at desc, event_id desc);
alter table public.memora_reindex_history enable row level security;
revoke all on public.memora_reindex_history from public, anon, authenticated;
grant select on public.memora_reindex_history to authenticated;
grant insert(project,event_id,build,evidence,verdict,total,blocked,held)
  on public.memora_reindex_history to authenticated;
create policy history_read on public.memora_reindex_history for select
  to authenticated using (owner_id = (select auth.uid()));
create policy history_append on public.memora_reindex_history for insert
  to authenticated with check (owner_id = (select auth.uid()));
commit;
