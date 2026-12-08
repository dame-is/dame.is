-- The site search index on the atpota.to project: one row per searchable thing
-- on dame.is (Bluesky posts, blog posts, and the other kinds listed in
-- api/_lib/searchKinds.js), with an embedding for meaning and a text-search
-- vector for exact words. api/_lib/searchIndex.js keeps it in sync and
-- api/search.js reads it.
--
-- Replaces post-search.sql: the first block drops its objects. Its table held
-- nothing but Bluesky posts and is rebuilt here, so nothing is lost.
--
-- The tables live in their own schema, `dameis`, which is NOT exposed to
-- PostgREST, so there is no dashboard step and nothing touches the
-- pgrst.db_schemas list the other apps share (see mod-grants.sql for why that
-- list is delicate). The API reaches them only through the `dameis_*`
-- functions below, which live in `public` and are executable by service_role
-- alone. Supabase grants EXECUTE on new public functions to anon and
-- authenticated by default; the revokes at the bottom undo that, and leaving
-- them out would let any visitor with the anon key write to the index.
--
-- Stored per item: Dame's own words (text, title), the date, whether it is a
-- reply, and display details in `meta` (image refs, a link card, the URIs of
-- the post it replies to or quotes). Other people's words, such as the post a
-- reply answers, go into the embedding but are never stored: the search sheet
-- fetches them live from Bluesky, so a deleted post drops out of results too.
--
-- Safe to run more than once.

drop function if exists
  public.dameis_search(text, integer),
  public.dameis_post_index_reconcile(text, text, jsonb),
  public.dameis_post_index_upsert(jsonb);
drop table if exists dameis.post_index;

create extension if not exists vector with schema extensions;

create schema if not exists dameis;
revoke all on schema dameis from public, anon, authenticated;
grant usage on schema dameis to service_role;

create table if not exists dameis.search_index (
  -- The record's collection (an NSID such as app.bsky.feed.post) and rkey.
  -- "C" collation: rkeys must sort bytewise, the way the PDS lists them, for
  -- the range checks in dameis_search_reconcile to line up with its pages.
  collection text collate "C" not null,
  rkey text collate "C" not null,
  -- What the site calls it, the verb its feeds show: posting, blogging, ...
  kind text not null,
  cid text not null,
  created_at timestamptz,
  title text not null default '',
  text text not null default '',
  reply boolean not null default false,
  meta jsonb not null default '{}'::jsonb,
  fts tsvector generated always as (to_tsvector('english'::regconfig, title || ' ' || text)) stored,
  -- null for an item with nothing to embed (an image with no text or alt). It
  -- still gets a row, so the sync knows it has seen it.
  embedding extensions.vector(1024),
  indexed_at timestamptz not null default now(),
  primary key (collection, rkey)
);

create index if not exists search_index_embedding_idx
  on dameis.search_index using hnsw (embedding extensions.vector_cosine_ops);
create index if not exists search_index_fts_idx on dameis.search_index using gin (fts);
create index if not exists search_index_kind_idx on dameis.search_index (kind);

-- One row of sync bookkeeping: per collection, where the slow pass through
-- the repo (the sweep) has got to, and when it last finished.
create table if not exists dameis.sync_state (
  id boolean primary key default true check (id),
  state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Reranker calls per day, for the daily cap in api/_lib/searchIndex.js.
create table if not exists dameis.rerank_usage (
  day date primary key,
  calls integer not null default 0
);

alter table dameis.search_index enable row level security;
alter table dameis.sync_state enable row level security;
alter table dameis.rerank_usage enable row level security;
revoke all on dameis.search_index, dameis.sync_state, dameis.rerank_usage from public, anon, authenticated;
grant select, insert, update, delete on dameis.search_index, dameis.sync_state, dameis.rerank_usage to service_role;

-- Candidates for a query: the items closest in meaning to `query_embedding`
-- (1024 numbers as a "[...]" string) plus the best exact-word matches for
-- `query_text`, optionally limited to some kinds and to items that aren't
-- replies. api/search.js reranks them.
create or replace function public.dameis_search(
  query_embedding text,
  query_text text default '',
  kinds text[] default null,
  include_replies boolean default true,
  match_count integer default 60
)
returns table (
  collection text, rkey text, kind text, created_at timestamptz, title text, text text,
  reply boolean, meta jsonb, similarity real, keyword boolean
)
language plpgsql
stable
set search_path = ''
-- An HNSW scan returns at most ef_search rows (40 by default), whatever the
-- LIMIT; the filters below need more neighbours than that to choose from.
set hnsw.ef_search = 250
as $$
#variable_conflict use_column
declare
  q extensions.vector(1024) := query_embedding::extensions.vector(1024);
  n integer := least(greatest(coalesce(match_count, 60), 1), 100);
  tsq tsquery := case when coalesce(query_text, '') = '' then null
                      else websearch_to_tsquery('english'::regconfig, query_text) end;
begin
  return query
  with near as (
    -- Posts are most of the index: take extra neighbours from the HNSW index
    -- and filter after.
    select s.collection, s.rkey from (
      select i.collection, i.rkey, i.kind, i.reply, i.embedding operator(extensions.<=>) q as d
      from dameis.search_index i
      where i.embedding is not null and (kinds is null or 'posting' = any(kinds))
      order by i.embedding operator(extensions.<=>) q
      limit n * 4
    ) s
    where (kinds is null or s.kind = any(kinds)) and (include_replies or not s.reply)
    order by s.d
    limit n
  ),
  near_others as (
    -- Everything else is small next to the posts and would be crowded out of
    -- the neighbours above, so its closest items always get a look: an exact
    -- scan (the "+ 0" keeps the planner off the index), all n of them when
    -- posts are filtered out, otherwise the best 10.
    select i.collection, i.rkey
    from dameis.search_index i
    where i.embedding is not null and i.kind <> 'posting'
      and (kinds is null or i.kind = any(kinds)) and (include_replies or not i.reply)
    order by (i.embedding operator(extensions.<=>) q) + 0
    limit case when kinds is not null and not ('posting' = any(kinds)) then n else 10 end
  ),
  words as (
    select i.collection, i.rkey
    from dameis.search_index i
    where tsq is not null and i.fts @@ tsq
      and (kinds is null or i.kind = any(kinds)) and (include_replies or not i.reply)
    order by ts_rank_cd(i.fts, tsq) desc, i.created_at desc
    limit 20
  ),
  picked as (
    select x.collection, x.rkey from near x
    union
    select x.collection, x.rkey from near_others x
    union
    select x.collection, x.rkey from words x
  )
  select i.collection::text, i.rkey::text, i.kind, i.created_at, i.title, i.text, i.reply, i.meta,
         case when i.embedding is null then 0::real
              else (1 - (i.embedding operator(extensions.<=>) q))::real end,
         (tsq is not null and i.fts @@ tsq)
  from picked p
  join dameis.search_index i on i.collection = p.collection and i.rkey = p.rkey;
end;
$$;

-- Called once per page the PDS lists for a collection. `seen` maps rkey -> cid
-- for every record the PDS returned with lo <= rkey < hi (hi null: no upper
-- bound). Any indexed record of that collection in the range the PDS no longer
-- listed was deleted, so it goes. Returns { stale: the listed rkeys that are
-- new or whose cid changed, deleted: n }.
create or replace function public.dameis_search_reconcile(coll text, lo text, hi text, seen jsonb)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  stale text[];
  gone integer;
begin
  delete from dameis.search_index i
  where i.collection = coll collate "C"
    and i.rkey >= lo collate "C"
    and (hi is null or i.rkey < hi collate "C")
    and not (seen ? i.rkey);
  get diagnostics gone = row_count;

  select coalesce(array_agg(s.key order by s.key collate "C" desc), '{}')
  into stale
  from jsonb_each_text(seen) s
  left join dameis.search_index i on i.collection = coll collate "C" and i.rkey = s.key
  where i.rkey is null or i.cid is distinct from s.value;

  return jsonb_build_object('stale', to_jsonb(stale), 'deleted', gone);
end;
$$;

-- Insert or replace items. `items` is a JSON array of { collection, rkey, kind,
-- cid, created_at, title, text, reply, meta, embedding }, embedding a "[...]"
-- string or null.
create or replace function public.dameis_search_upsert(items jsonb)
returns integer
language sql
volatile
set search_path = ''
as $$
  with up as (
    insert into dameis.search_index as i
      (collection, rkey, kind, cid, created_at, title, text, reply, meta, embedding, indexed_at)
    select x.collection, x.rkey, x.kind, x.cid, x.created_at, coalesce(x.title, ''),
           coalesce(x.text, ''), coalesce(x.reply, false), coalesce(x.meta, '{}'::jsonb),
           x.embedding::extensions.vector(1024), now()
    from jsonb_to_recordset(items) as x(
      collection text, rkey text, kind text, cid text, created_at timestamptz, title text,
      text text, reply boolean, meta jsonb, embedding text
    )
    on conflict (collection, rkey) do update set
      kind = excluded.kind,
      cid = excluded.cid,
      created_at = excluded.created_at,
      title = excluded.title,
      text = excluded.text,
      reply = excluded.reply,
      meta = excluded.meta,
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
         'indexed', (select count(*) from dameis.search_index),
         'embedded', (select count(*) from dameis.search_index i where i.embedding is not null),
         'kinds', coalesce((
           select jsonb_object_agg(k.kind, k.n)
           from (select i.kind, count(*) as n from dameis.search_index i group by i.kind) k
         ), '{}'::jsonb)
       );
$$;

create or replace function public.dameis_sync_state_put(new_state jsonb)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into dameis.sync_state (id, state, updated_at)
  values (true, new_state - 'indexed' - 'embedded' - 'kinds', now())
  on conflict (id) do update set state = excluded.state, updated_at = excluded.updated_at;
$$;

-- Counts one reranker call against today's (UTC) total and says whether it is
-- within `cap`. Past the cap the search falls back to its own ordering.
create or replace function public.dameis_rerank_take(cap integer)
returns boolean
language sql
volatile
set search_path = ''
as $$
  insert into dameis.rerank_usage as u (day, calls)
  values ((now() at time zone 'utc')::date, 1)
  on conflict (day) do update set calls = u.calls + 1
  returning u.calls <= cap;
$$;

revoke all on function
  public.dameis_search(text, text, text[], boolean, integer),
  public.dameis_search_reconcile(text, text, text, jsonb),
  public.dameis_search_upsert(jsonb),
  public.dameis_sync_state_get(),
  public.dameis_sync_state_put(jsonb),
  public.dameis_rerank_take(integer)
from public, anon, authenticated;

grant execute on function
  public.dameis_search(text, text, text[], boolean, integer),
  public.dameis_search_reconcile(text, text, text, jsonb),
  public.dameis_search_upsert(jsonb),
  public.dameis_sync_state_get(),
  public.dameis_sync_state_put(jsonb),
  public.dameis_rerank_take(integer)
to service_role;

notify pgrst, 'reload schema';
