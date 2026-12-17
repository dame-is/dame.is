-- What the fixes ported from bluesky-mod need in the `mod` schema: a number
-- for every recorded change, a place for a big approval to carry on from, and
-- who wrote a remembered note.
--
-- Not yet applied. All additive: one sequence, one function, two nullable
-- columns, one table. The code running before this change ignores all of it,
-- so run this first and deploy after. The other way round, until it runs,
-- every batch is refused and typed blocks go unrecorded (the change cannot be
-- numbered), and notes cannot be read (no author_did column).
--
-- Run in the Supabase SQL editor as the default `postgres` role, so the
-- default privileges in mod-grants.sql apply to the new objects. The grants at
-- the end say the same thing explicitly.

-- 1. The order of changes. Every decision row written to the list gets the
-- next number, and a bare "undo" takes back the newest change by that number
-- rather than by a clock. A sequence, because two processes write (the Vercel
-- functions and the droplet) and a max()+1 read would race.
create sequence if not exists mod.decision_acted_seq;

alter table mod.decision
  add column if not exists acted_seq bigint;

-- Number the rows already written, oldest first. Only acted rows get a
-- number; a row a scan proposed and nobody approved stays null. Within one
-- moment the order is arbitrary but fixed, which is all undo needs: a batch
-- is undone as a whole.
with n as (
  select plan_id, did,
         row_number() over (order by acted_at, plan_id, did) as rn
  from mod.decision
  where acted_at is not null and acted_seq is null
)
update mod.decision d
set acted_seq = n.rn
from n
where d.plan_id = n.plan_id and d.did = n.did;

select setval(
  'mod.decision_acted_seq',
  coalesce((select max(acted_seq) from mod.decision), 0) + 1,
  false
);

create index if not exists decision_acted_seq_idx
  on mod.decision (acted_seq desc nulls last);

-- Called through PostgREST as rpc('next_acted_seq').
create or replace function mod.next_acted_seq() returns bigint
  language sql
  as $$ select nextval('mod.decision_acted_seq') $$;

-- 2. A big approval carried on by itself. An approval writes at most 500 per
-- message; the command that continues it is kept here and the droplet runs
-- it on a timer, waiting an hour when Bluesky's write limit is reached, until
-- it is done. One row per plan. cancel and undo delete it.
create table if not exists mod.continuation (
  plan_id uuid primary key,
  convo_id text not null,
  command text not null,
  next_at timestamptz not null,
  added integer not null default 0,
  failures integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists continuation_due on mod.continuation (next_at);

-- 3. Who wrote a note. "remember: ..." can come from a writer on the roster
-- as well as from dame, and the agent is told whose words each note is. Null
-- for notes written before this, which were all dame's.
alter table mod.memory
  add column if not exists author_did text;

-- Same posture as every other mod table: RLS on, no policies, service_role only.
alter table mod.continuation enable row level security;
revoke all on mod.continuation from anon, authenticated;
grant all on mod.continuation to service_role;
revoke all on sequence mod.decision_acted_seq from anon, authenticated;
grant usage, select on sequence mod.decision_acted_seq to service_role;
revoke execute on function mod.next_acted_seq() from public, anon, authenticated;
grant execute on function mod.next_acted_seq() to service_role;

-- PostgREST reads the schema cache at start; this makes it see the new
-- function and table without a restart.
notify pgrst, 'reload schema';

-- Check:
--   select count(*) filter (where acted_seq is not null) as numbered,
--          count(*) filter (where acted_at is not null) as acted
--   from mod.decision;                        -- the two should match
--   select mod.next_acted_seq();              -- one more than the max
