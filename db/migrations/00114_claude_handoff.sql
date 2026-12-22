-- Writing training in Claude yourself (decided 2026-12-07): RevTech's own
-- training writing stays on its Claude Team plan, which can't be called by the
-- platform. Instead the person carries the work across:
--
--   1. start_training_handoff() records the draft like start_training_draft()
--      and queues prepare_training_handoff. The worker reads the ticked
--      documents as the requester, exactly as for a draft Claude writes here,
--      and stores the full package to paste into Claude (handoff_prompt). The
--      draft waits in status 'handoff'.
--   2. The person pastes it into Claude, then pastes Claude's whole answer back
--      with submit_training_answer(), which queues finish_training_handoff.
--   3. The worker reads the answer and runs the same checks as for a draft
--      written here (citations, labels, other companies' names). An answer it
--      can't read goes back to 'handoff' with the reason, to paste again.
--
-- The same works for rewriting one piece: start_revision_handoff() and
-- submit_revision_answer(). No AI provider is called, so nothing is logged in
-- ai_calls or counted in the usage report.

alter table public.training_drafts
  add column method          text not null default 'platform' check (method in ('platform', 'handoff')),
  add column handoff_prompt  text,
  add column handoff_answer  text check (length(handoff_answer) <= 2000000);
alter table public.training_drafts drop constraint training_drafts_status_check;
alter table public.training_drafts add constraint training_drafts_status_check
  check (status in ('queued', 'generating', 'handoff', 'ready', 'failed'));

alter table public.training_revisions
  add column method          text not null default 'platform' check (method in ('platform', 'handoff')),
  add column handoff_prompt  text,
  add column handoff_answer  text check (length(handoff_answer) <= 200000);
alter table public.training_revisions drop constraint training_revisions_status_check;
alter table public.training_revisions add constraint training_revisions_status_check
  check (status in ('queued', 'running', 'handoff', 'done', 'failed'));

-- ============================================================================
-- Starting a draft: the checks and record from 00111, shared by both ways
-- ============================================================================

create or replace function public.new_training_draft(
  p_client_id uuid, p_brief text, p_outputs text[], p_pieces text[], p_asset_ids uuid[], p_videos jsonb, p_method text
)
returns public.training_drafts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_brief text := btrim(coalesce(p_brief, ''));
  v_assets uuid[] := array(select distinct unnest(coalesce(p_asset_ids, '{}')));
  v_refused text;
  v_draft public.training_drafts;
begin
  if not (public.has_client_role(p_client_id, 'client_training_admin')
          or public.has_client_role(p_client_id, 'contributor')) then
    raise exception 'Only Training Administrators and Contributors can build training here' using errcode = '42501';
  end if;
  if (select status from public.clients where id = p_client_id) = 'archived' then
    raise exception 'This client is archived' using errcode = '42501';
  end if;
  if v_brief = '' then
    raise exception 'Describe what the training should cover.' using errcode = '22023';
  end if;
  if length(v_brief) > 10000 then
    raise exception 'Keep the description under 10,000 characters.' using errcode = '22023';
  end if;
  if cardinality(coalesce(p_outputs, '{}')) = 0 or not (p_outputs <@ array['slides', 'lesson']) then
    raise exception 'Choose a PowerPoint, an interactive lesson, or both.' using errcode = '22023';
  end if;
  if not (coalesce(p_pieces, '{}') <@ public.training_pieces()) then
    raise exception 'Unknown interactive piece.' using errcode = '22023';
  end if;
  if cardinality(v_assets) > 20 then
    raise exception 'Choose at most 20 documents.' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_videos, '[]')) <> 'array' or jsonb_array_length(coalesce(p_videos, '[]')) > 10
     or exists (select 1 from jsonb_array_elements(coalesce(p_videos, '[]')) v
                where coalesce(v->>'url', '') !~ '^https://(www\.|m\.)?(youtube\.com/(watch\?|shorts/|embed/)|youtu\.be/)\S+$') then
    raise exception 'Add up to 10 YouTube links (https://www.youtube.com/… or https://youtu.be/…).' using errcode = '22023';
  end if;

  select string_agg(coalesce(a.title, 'A document'), ', ') into v_refused
  from unnest(v_assets) as wanted(id)
  left join public.knowledge_assets a on a.id = wanted.id
  where a.id is null
     or not public.can_read_asset(a.scope, a.client_id, a.id, a.workstream_ids, a.created_by)
     or a.lifecycle_status = 'archived'
     or a.ai_use = 'not_approved'
     or (a.client_id is not null and a.client_id <> p_client_id);
  if v_refused is not null then
    raise exception 'These documents can''t be used for this training: %', v_refused using errcode = '42501';
  end if;

  insert into public.training_drafts (client_id, title, brief, outputs, pieces, asset_ids, videos, method, created_by)
  values (p_client_id, left(regexp_replace(v_brief, '\s+', ' ', 'g'), 80), v_brief, p_outputs,
          coalesce(p_pieces, '{}'), v_assets, coalesce(p_videos, '[]'), p_method, auth.uid())
  returning * into v_draft;
  return v_draft;
end;
$$;

revoke execute on function public.new_training_draft(uuid, text, text[], text[], uuid[], jsonb, text) from public, authenticated;

-- Queues a job for a draft and records it. Internal.
create or replace function public.queue_training_job(p_draft public.training_drafts, p_kind text, p_action text)
returns public.training_drafts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.jobs;
  v_draft public.training_drafts;
begin
  v_job := public.enqueue_job(p_kind, p_draft.client_id, jsonb_build_object('draft_id', p_draft.id));
  update public.jobs set max_attempts = 2 where id = v_job.id;
  update public.training_drafts set job_id = v_job.id where id = p_draft.id returning * into v_draft;
  perform public.record_audit(p_action, p_draft.client_id, 'training_draft', p_draft.id::text,
                              jsonb_build_object('outputs', p_draft.outputs, 'documents', cardinality(p_draft.asset_ids),
                                                 'method', p_draft.method));
  return v_draft;
end;
$$;

revoke execute on function public.queue_training_job(public.training_drafts, text, text) from public, authenticated;

-- 00111's function, now built from the shared pieces. Same behaviour.
create or replace function public.start_training_draft(
  p_client_id uuid, p_brief text, p_outputs text[], p_pieces text[], p_asset_ids uuid[], p_videos jsonb
)
returns public.training_drafts
language sql
security definer
set search_path = public
as $$
  select public.queue_training_job(
    public.new_training_draft(p_client_id, p_brief, p_outputs, p_pieces, p_asset_ids, p_videos, 'platform'),
    'generate_training', 'training.start');
$$;

create or replace function public.start_training_handoff(
  p_client_id uuid, p_brief text, p_outputs text[], p_pieces text[], p_asset_ids uuid[], p_videos jsonb
)
returns public.training_drafts
language sql
security definer
set search_path = public
as $$
  select public.queue_training_job(
    public.new_training_draft(p_client_id, p_brief, p_outputs, p_pieces, p_asset_ids, p_videos, 'handoff'),
    'prepare_training_handoff', 'training.start');
$$;

revoke execute on function public.start_training_handoff(uuid, text, text[], text[], uuid[], jsonb) from public;
grant execute on function public.start_training_handoff(uuid, text, text[], text[], uuid[], jsonb) to authenticated;

-- Claude's answer, pasted back by someone who can see the draft.
create or replace function public.submit_training_answer(p_draft_id uuid, p_answer text)
returns public.training_drafts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_draft public.training_drafts;
  v_answer text := btrim(coalesce(p_answer, ''));
begin
  select * into v_draft from public.training_drafts where id = p_draft_id for update;
  if not found or not (public.has_client_role(v_draft.client_id, 'client_training_admin')
                       or (v_draft.created_by = auth.uid() and public.has_client_role(v_draft.client_id, 'contributor'))) then
    raise exception 'This draft doesn''t exist, or you can''t change it.' using errcode = '42501';
  end if;
  if v_draft.status <> 'handoff' then
    raise exception 'This draft isn''t waiting for an answer from Claude.' using errcode = '22023';
  end if;
  if v_answer = '' then
    raise exception 'Paste Claude''s answer first.' using errcode = '22023';
  end if;
  if length(v_answer) > 2000000 then
    raise exception 'That answer is too long to be a training draft.' using errcode = '22023';
  end if;

  update public.training_drafts
  set handoff_answer = v_answer, status = 'generating', status_detail = 'Checking Claude''s answer…'
  where id = p_draft_id returning * into v_draft;
  return public.queue_training_job(v_draft, 'finish_training_handoff', 'training.answer');
end;
$$;

revoke execute on function public.submit_training_answer(uuid, text) from public;
grant execute on function public.submit_training_answer(uuid, text) to authenticated;

-- ============================================================================
-- Rewriting one piece
-- ============================================================================

create or replace function public.new_training_revision(p_draft_id uuid, p_part_id text, p_instruction text, p_method text)
returns public.training_revisions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_draft public.training_drafts := public.training_draft_to_review(p_draft_id);
  v_instruction text := btrim(coalesce(p_instruction, ''));
  v_revision public.training_revisions;
  v_job public.jobs;
begin
  if public.training_part_path(v_draft.content, p_part_id) is null then
    raise exception 'That piece is no longer in the draft.' using errcode = '22023';
  end if;
  if v_instruction = '' or length(v_instruction) > 2000 then
    raise exception 'Say what should change, in under 2,000 characters.' using errcode = '22023';
  end if;
  if exists (select 1 from public.training_revisions
             where draft_id = p_draft_id and part_id = p_part_id and status in ('queued', 'running')) then
    raise exception 'Claude is already rewriting this piece.' using errcode = '22023';
  end if;
  -- A newer request replaces one still waiting for a pasted answer.
  update public.training_revisions set status = 'failed', detail = 'Replaced by a newer request.'
  where draft_id = p_draft_id and part_id = p_part_id and status = 'handoff';

  insert into public.training_revisions (draft_id, part_id, instruction, method, created_by)
  values (p_draft_id, p_part_id, v_instruction, p_method, auth.uid())
  returning * into v_revision;
  v_job := public.enqueue_job(case p_method when 'handoff' then 'prepare_revision_handoff' else 'revise_training' end,
                              v_draft.client_id, jsonb_build_object('revision_id', v_revision.id));
  update public.jobs set max_attempts = 2 where id = v_job.id;
  update public.training_revisions set job_id = v_job.id where id = v_revision.id returning * into v_revision;
  perform public.record_audit('training.revise', v_draft.client_id, 'training_draft', p_draft_id::text,
                              jsonb_build_object('part_id', p_part_id, 'method', p_method));
  return v_revision;
end;
$$;

revoke execute on function public.new_training_revision(uuid, text, text, text) from public, authenticated;

create or replace function public.revise_training_part(p_draft_id uuid, p_part_id text, p_instruction text)
returns public.training_revisions
language sql
security definer
set search_path = public
as $$
  select public.new_training_revision(p_draft_id, p_part_id, p_instruction, 'platform');
$$;

create or replace function public.start_revision_handoff(p_draft_id uuid, p_part_id text, p_instruction text)
returns public.training_revisions
language sql
security definer
set search_path = public
as $$
  select public.new_training_revision(p_draft_id, p_part_id, p_instruction, 'handoff');
$$;

revoke execute on function public.start_revision_handoff(uuid, text, text) from public;
grant execute on function public.start_revision_handoff(uuid, text, text) to authenticated;

create or replace function public.submit_revision_answer(p_revision_id uuid, p_answer text)
returns public.training_revisions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_revision public.training_revisions;
  v_draft public.training_drafts;
  v_answer text := btrim(coalesce(p_answer, ''));
  v_job public.jobs;
begin
  select * into v_revision from public.training_revisions where id = p_revision_id for update;
  if not found then
    raise exception 'This request doesn''t exist.' using errcode = '42501';
  end if;
  v_draft := public.training_draft_to_review(v_revision.draft_id);
  if v_revision.status <> 'handoff' then
    raise exception 'This piece isn''t waiting for an answer from Claude.' using errcode = '22023';
  end if;
  if v_answer = '' then
    raise exception 'Paste Claude''s answer first.' using errcode = '22023';
  end if;
  if length(v_answer) > 200000 then
    raise exception 'That answer is too long for one piece.' using errcode = '22023';
  end if;

  v_job := public.enqueue_job('finish_revision_handoff', v_draft.client_id, jsonb_build_object('revision_id', p_revision_id));
  update public.jobs set max_attempts = 2 where id = v_job.id;
  update public.training_revisions
  set handoff_answer = v_answer, status = 'queued', detail = 'Checking Claude''s answer…', job_id = v_job.id
  where id = p_revision_id returning * into v_revision;
  perform public.record_audit('training.answer', v_draft.client_id, 'training_draft', v_draft.id::text,
                              jsonb_build_object('part_id', v_revision.part_id));
  return v_revision;
end;
$$;

revoke execute on function public.submit_revision_answer(uuid, text) from public;
grant execute on function public.submit_revision_answer(uuid, text) to authenticated;

-- ============================================================================
-- Worker functions
-- ============================================================================

-- The package is ready: the draft waits for Claude's answer. p_asset_ids, when
-- given, narrows the draft to the documents the package holds, so the answer's
-- citations are numbered against the same documents. Null keeps a value.
create or replace function public.save_training_handoff(p_draft_id uuid, p_prompt text, p_detail text, p_asset_ids uuid[] default null)
returns void
language sql
security definer
set search_path = public
as $$
  update public.training_drafts
  set status = 'handoff', handoff_prompt = coalesce(p_prompt, handoff_prompt), status_detail = left(p_detail, 2000),
      asset_ids = coalesce(p_asset_ids, asset_ids)
  where id = p_draft_id;
$$;

create or replace function public.training_handoff_answer(p_draft_id uuid)
returns text
language sql
security definer
stable
set search_path = public
as $$
  select handoff_answer from public.training_drafts where id = p_draft_id;
$$;

create or replace function public.save_revision_handoff(p_revision_id uuid, p_prompt text, p_detail text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.training_revisions
  set status = 'handoff', handoff_prompt = coalesce(p_prompt, handoff_prompt), detail = left(p_detail, 2000)
  where id = p_revision_id;
$$;

create or replace function public.revision_handoff_answer(p_revision_id uuid)
returns text
language sql
security definer
stable
set search_path = public
as $$
  select handoff_answer from public.training_revisions where id = p_revision_id;
$$;

revoke execute on function
  public.save_training_handoff(uuid, text, text, uuid[]),
  public.training_handoff_answer(uuid),
  public.save_revision_handoff(uuid, text, text),
  public.revision_handoff_answer(uuid)
  from public, authenticated;
grant execute on function
  public.save_training_handoff(uuid, text, text, uuid[]),
  public.training_handoff_answer(uuid),
  public.save_revision_handoff(uuid, text, text),
  public.revision_handoff_answer(uuid)
  to worker;
