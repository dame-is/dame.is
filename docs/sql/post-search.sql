-- The post search index on the atpota.to project: one row per Bluesky post in
-- Dame's repo, with an embedding of the post (and the post it replies to or
-- quotes) for /api/search. api/_lib/postIndex.js keeps it in sync.
--
-- The table lives in its own schema, `dameis`, which is NOT exposed to
-- PostgREST, so there is no dashboard step and nothing touches the
-- pgrst.db_schemas list the other apps share (see mod-grants.sql for why that
-- list is delicate). The API reaches the table only through the `dameis_*`
-- functions below, which live in `public` and are executable by service_role
-- alone. Supabase grants EXECUTE on new public functions to anon and
-- authenticated by default; the revokes at the bottom undo that, and leaving
-- them out would let any visitor with the anon key write to the index.
--
-- Stored per post: its rkey and cid, its date, Dame's own text (or the alt
-- text of an image post with no text), whether it is a reply, and the vector.
-- The words of the posts it replies to or quotes go into the embedding but are
-- never stored.
--
-- Safe to run more than once.

create extension if not exists vector with schema extensions;

create schema if not exists dameis;
revoke all on schema dameis from public, anon, authenticated;
grant usage on schema dameis to service_role;

create table if not exists dameis.post_index (
  -- "C" collation: rkeys must sort bytewise, the way the PDS lists them, for
  -- the range checks in dameis_post_index_reconcile to line up with its pages.
  rkey text collate "C" primary key,
  cid text not null,
  created_at timestamptz,
  text text not null default '',
  reply boolean not null default false,
  -- null for a post with nothing to embed (an image with no text or alt). It
  -- still gets a row, so the sync knows it has seen it.
  embedding extensions.vector(1024),
  indexed_at timestamptz not null default now()
);

create index if not exists post_index_embedding_idx
  on dameis.post_index using hnsw (embedding extensions.vector_cosine_ops);

-- One row of sync bookkeeping: where the slow pass through the whole repo
-- (the sweep) has got to, and when it last finished.
create table if not exists dameis.sync_state (
  id boolean primary key default true check (id),
  state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table dameis.post_index enable row level security;
alter table dameis.sync_state enable row level security;
revoke all on dameis.post_index, dameis.sync_state from public, anon, authenticated;
grant select, insert, update, delete on dameis.post_index, dameis.sync_state to service_role;

-- The closest posts to a query embedding (1024 numbers as a "[...]" string).
create or replace function public.dameis_search(query_embedding text, match_count integer default 20)
returns table (rkey text, created_at timestamptz, text text, reply boolean, similarity real)
language sql
stable
set search_path = ''
as $$
  select p.rkey, p.created_at, p.text, p.reply,
         (1 - (p.embedding operator(extensions.<=>) query_embedding::extensions.vector(1024)))::real
  from dameis.post_index p
  where p.embedding is not null
  order by p.embedding operator(extensions.<=>) query_embedding::extensions.vector(1024)
  limit least(greatest(coalesce(match_count, 20), 1), 40);
$$;

-- Called once per page the PDS lists. `seen` maps rkey -> cid for every post
-- the PDS returned with lo <= rkey < hi (hi null: no upper bound). Any indexed
-- post in that range the PDS no longer listed was deleted, so it goes. Returns
-- { stale: the listed rkeys that are new or whose cid changed, deleted: n }.
create or replace function public.dameis_post_index_reconcile(lo text, hi text, seen jsonb)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  stale text[];
  gone integer;
begin
  delete from dameis.post_index p
  where p.rkey >= lo collate "C"
    and (hi is null or p.rkey < hi collate "C")
    and not (seen ? p.rkey);
  get diagnostics gone = row_count;

  select coalesce(array_agg(s.key order by s.key collate "C" desc), '{}')
  into stale
  from jsonb_each_text(seen) s
  left join dameis.post_index p on p.rkey = s.key
  where p.rkey is null or p.cid is distinct from s.value;

  return jsonb_build_object('stale', to_jsonb(stale), 'deleted', gone);
end;
$$;

-- Insert or replace posts. `posts` is a JSON array of
-- { rkey, cid, created_at, text, reply, embedding }, embedding a "[...]" string or null.
create or replace function public.dameis_post_index_upsert(posts jsonb)
returns integer
language sql
volatile
set search_path = ''
as $$
  with up as (
    insert into dameis.post_index as p (rkey, cid, created_at, text, reply, embedding, indexed_at)
    select x.rkey, x.cid, x.created_at, coalesce(x.text, ''), coalesce(x.reply, false),
           x.embedding::extensions.vector(1024), now()
    from jsonb_to_recordset(posts)
      as x(rkey text, cid text, created_at timestamptz, text text, reply boolean, embedding text)
    on conflict (rkey) do update set
      cid = excluded.cid,
      created_at = excluded.created_at,
      text = excluded.text,
      reply = excluded.reply,
      embedding = excluded.embedding,
      indexed_at = now()
    returning 1
  )
  select count(*)::integer from up;
$$;

create or replace function public.dameis_sync_state_get()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce((select s.state from dameis.sync_state s where s.id), '{}'::jsonb)
    || jsonb_build_object(
         'indexed', (select count(*) from dameis.post_index),
         'embedded', (select count(*) from dameis.post_index p where p.embedding is not null)
       );
$$;

create or replace function public.dameis_sync_state_put(new_state jsonb)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into dameis.sync_state (id, state, updated_at)
  values (true, new_state - 'indexed' - 'embedded', now())
  on conflict (id) do update set state = excluded.state, updated_at = excluded.updated_at;
$$;

revoke all on function
  public.dameis_search(text, integer),
  public.dameis_post_index_reconcile(text, text, jsonb),
  public.dameis_post_index_upsert(jsonb),
  public.dameis_sync_state_get(),
  public.dameis_sync_state_put(jsonb)
from public, anon, authenticated;

grant execute on function
  public.dameis_search(text, integer),
  public.dameis_post_index_reconcile(text, text, jsonb),
  public.dameis_post_index_upsert(jsonb),
  public.dameis_sync_state_get(),
  public.dameis_sync_state_put(jsonb)
to service_role;

notify pgrst, 'reload schema';
