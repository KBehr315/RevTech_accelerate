-- Who pays for a client's AI use (decided 2026-12-07, docs/platform/09).
--
-- Some clients bring their own AI account (their own key, in Key Vault); the
-- rest use RevTech's, and RevTech rebills them from the usage report.
--
--   * ai_providers.owner_client_id: null for RevTech's own connections, or the
--     one client whose account it is.
--   * clients.ai_billing: 'revtech' (RevTech's connections only) or 'client'
--     (that client's own connections only). Only a Platform Administrator may
--     change it, through set_client_ai_billing(): a client's own administrators
--     must not be able to move their usage onto RevTech's account.
--   * ai_route() never mixes them: a client paying its own way never falls back
--     to RevTech's key, nobody else's work reaches a client's key, and
--     platform-level work (Global content) uses RevTech's.
--   * Client Training Administrators see RevTech's enabled connections and
--     their own client's, not other clients' (whose names may name the client).
--   * ai_usage_report(): calls and tokens per month, client and connection, for
--     Platform Administrators. No prices: Kelly chose usage only.

alter table public.ai_providers
  add column owner_client_id uuid references public.clients(id) on delete cascade;

alter table public.clients
  add column ai_billing text not null default 'revtech' check (ai_billing in ('revtech', 'client'));

create index ai_providers_owner_idx on public.ai_providers(owner_client_id);
create index ai_calls_month_idx on public.ai_calls(created_at);

-- Which connections a client may use under its billing.
create or replace function public.ai_provider_fits(p_owner uuid, p_client uuid, p_billing text)
returns boolean
language sql
immutable
as $$
  select case p_billing when 'client' then p_owner is not distinct from p_client else p_owner is null end;
$$;

-- A client may not hold more than the environment allows, and may only allow
-- enabled connections that fit how it pays.
create or replace function public.check_client_limits()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.classification_rank(new.max_classification)
     > (select public.classification_rank(max_classification) from public.platform_settings) then
    raise exception 'max_classification % exceeds what this environment allows', new.max_classification;
  end if;
  if exists (
    select 1 from unnest(new.allowed_ai_providers) as pid
    where not exists (select 1 from public.ai_providers where id = pid and is_enabled)
  ) then
    raise exception 'allowed_ai_providers contains a provider that does not exist or is not enabled';
  end if;
  if exists (
    select 1 from unnest(new.allowed_ai_providers) as pid
    join public.ai_providers p on p.id = pid
    where not public.ai_provider_fits(p.owner_client_id, new.id, new.ai_billing)
  ) then
    raise exception '%', case new.ai_billing
      when 'client' then 'This client pays for its own AI use, so it can only use AI services on its own account'
      else 'This client uses RevTech''s AI account, so it can''t use another client''s AI service' end;
  end if;
  return new;
end;
$$;

-- A connection's owner can't change while a client relies on it under the old owner.
create or replace function public.check_ai_provider_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_names text;
begin
  if new.owner_client_id is distinct from old.owner_client_id then
    select string_agg(c.name, ', ' order by c.name) into v_names
    from public.clients c
    where new.id = any(c.allowed_ai_providers)
      and not public.ai_provider_fits(new.owner_client_id, c.id, c.ai_billing);
    if v_names is not null then
      raise exception 'Remove this AI service from % first: it is still in use there', v_names;
    end if;
  end if;
  return new;
end;
$$;

create trigger ai_providers_check_owner before update on public.ai_providers
for each row execute function public.check_ai_provider_owner();

-- Client Training Administrators see RevTech's enabled connections and their own clients'.
drop policy ai_providers_select on public.ai_providers;
create policy ai_providers_select on public.ai_providers for select
  using (
    public.is_platform_admin()
    or (is_enabled and exists (
      select 1 from public.client_memberships m
      where m.profile_id = auth.uid() and 'client_training_admin' = any(m.roles) and m.is_active
        and (ai_providers.owner_client_id is null or ai_providers.owner_client_id = m.client_id)
    ))
  );

-- Switches who pays. The client keeps only the connections that fit; if none
-- do, it gets every enabled one that does, so generation keeps working.
create or replace function public.set_client_ai_billing(p_client_id uuid, p_billing text)
returns public.clients
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client public.clients;
  v_allowed uuid[];
begin
  if not public.is_platform_admin() then
    raise exception 'Only a Platform Administrator can change who pays for a client''s AI use' using errcode = '42501';
  end if;
  if p_billing not in ('revtech', 'client') then
    raise exception 'Unknown billing %', p_billing using errcode = '22023';
  end if;
  select * into v_client from public.clients where id = p_client_id for update;
  if not found then
    raise exception 'No such client' using errcode = 'P0002';
  end if;

  select coalesce(array_agg(p.id order by p.name), '{}') into v_allowed
  from public.ai_providers p
  where p.id = any(v_client.allowed_ai_providers) and p.is_enabled
    and public.ai_provider_fits(p.owner_client_id, p_client_id, p_billing);
  if cardinality(v_allowed) = 0 then
    select coalesce(array_agg(p.id order by p.name), '{}') into v_allowed
    from public.ai_providers p
    where p.is_enabled and public.ai_provider_fits(p.owner_client_id, p_client_id, p_billing);
  end if;

  update public.clients set ai_billing = p_billing, allowed_ai_providers = v_allowed
  where id = p_client_id returning * into v_client;
  perform public.record_audit('client.ai_billing', p_client_id, 'client', p_client_id::text,
                              jsonb_build_object('ai_billing', p_billing, 'allowed_ai_providers', v_allowed));
  return v_client;
end;
$$;

revoke execute on function public.set_client_ai_billing(uuid, text) from public;
grant execute on function public.set_client_ai_billing(uuid, text) to authenticated;

-- ai_route as in 00102, plus who pays: a client's calls go only to connections
-- that fit its billing; platform-level calls only to RevTech's, except a
-- Platform Administrator testing a named connection.
create or replace function public.ai_route(p_client_id uuid, p_classification text, p_provider_id uuid default null)
returns table (id uuid, name text, kind text, config jsonb)
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_rank int := public.classification_rank(p_classification);
  v_client public.clients;
begin
  if not public.is_active_caller() then
    raise exception 'Not signed in or deactivated' using errcode = '42501';
  end if;
  if v_rank is null then
    raise exception 'Unknown classification %', p_classification using errcode = '22023';
  end if;
  if v_rank > (select public.classification_rank(max_classification) from public.platform_settings) then
    raise exception '% content may not be sent to an AI provider in this environment', p_classification
      using errcode = '42501';
  end if;

  if p_client_id is null then
    if not (public.is_platform_admin() or public.is_global_knowledge_admin()) then
      raise exception 'Only Platform or Global Knowledge Administrators may use AI outside a client'
        using errcode = '42501';
    end if;
    return query
      select p.id, p.name, p.kind, p.config from public.ai_providers p
      where (p.is_enabled or (p.id = p_provider_id and public.is_platform_admin()))
        and (p_provider_id is null or p.id = p_provider_id)
        and (p.owner_client_id is null or (p.id = p_provider_id and public.is_platform_admin()))
        and public.classification_rank(p.max_classification) >= v_rank
      order by p.name
      limit 1;
  else
    if not (public.has_client_role(p_client_id, 'client_training_admin')
            or public.has_client_role(p_client_id, 'contributor')) then
      raise exception 'You may not generate content for this client' using errcode = '42501';
    end if;
    select * into v_client from public.clients c where c.id = p_client_id;
    if v_client.status = 'archived' then
      raise exception 'This client is archived' using errcode = '42501';
    end if;
    if v_rank > public.classification_rank(v_client.max_classification) then
      raise exception '% content exceeds what this client allows', p_classification using errcode = '42501';
    end if;
    return query
      select p.id, p.name, p.kind, p.config from public.ai_providers p
      where p.is_enabled
        and p.id = any(v_client.allowed_ai_providers)
        and public.ai_provider_fits(p.owner_client_id, p_client_id, v_client.ai_billing)
        and (p_provider_id is null or p.id = p_provider_id)
        and public.classification_rank(p.max_classification) >= v_rank
      order by p.name
      limit 1;
    if not found and v_client.ai_billing = 'client' then
      raise exception 'This client pays for its own AI use, and none of its own AI services is enabled for % content. Ask a Platform Administrator to check its connection.', p_classification
        using errcode = '42501';
    end if;
  end if;

  if not found then
    raise exception 'No enabled AI provider is allowed for % content here', p_classification using errcode = '42501';
  end if;
end;
$$;

revoke execute on function public.ai_route(uuid, text, uuid) from public;
grant execute on function public.ai_route(uuid, text, uuid) to authenticated;

-- Usage by month, client and connection, for invoicing. Months are UTC.
create or replace function public.ai_usage_report(p_from date, p_to date)
returns table (
  month text, client_id uuid, client_name text, ai_billing text, provider_name text, provider_owner text,
  calls bigint, succeeded bigint, not_succeeded bigint, input_tokens bigint, output_tokens bigint
)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Only a Platform Administrator can see AI usage' using errcode = '42501';
  end if;
  return query
    select to_char(a.created_at at time zone 'UTC', 'YYYY-MM'),
           a.client_id,
           coalesce(c.name, 'RevTech (platform-level)'),
           coalesce(c.ai_billing, 'revtech'),
           coalesce(p.name, '(no service)'),
           case when p.id is null then null when p.owner_client_id is null then 'RevTech' else oc.name end,
           count(*),
           count(*) filter (where a.outcome = 'succeeded'),
           count(*) filter (where a.outcome <> 'succeeded'),
           coalesce(sum(a.input_tokens), 0)::bigint,
           coalesce(sum(a.output_tokens), 0)::bigint
    from public.ai_calls a
    left join public.clients c on c.id = a.client_id
    left join public.ai_providers p on p.id = a.provider_id
    left join public.clients oc on oc.id = p.owner_client_id
    where a.created_at >= p_from and a.created_at < p_to + 1
    group by 1, 2, 3, 4, 5, 6
    order by 1 desc, 3, 5;
end;
$$;

revoke execute on function public.ai_usage_report(date, date) from public;
grant execute on function public.ai_usage_report(date, date) to authenticated;
