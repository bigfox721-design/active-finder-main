begin;
create table public.production_alert_settings (
  user_id uuid primary key references auth.users on delete cascade,
  enabled boolean not null default false,
  recipients text[] not null default '{}',
  check_at time not null default '18:00',
  configured_on date not null default (now() at time zone 'Asia/Kolkata')::date
);
create table public.production_alert_deliveries (
  user_id uuid references public.production_alert_settings on delete cascade,
  report_day date,
  recipient text,
  primary key(user_id,report_day,recipient),
  status text not null default 'pending' check(status in ('pending','sending','sent','failed','skipped')),
  attempts integer not null default 0,
  due_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  error_code text
);
alter table public.production_alert_settings enable row level security;
alter table public.production_alert_deliveries enable row level security;
revoke all on public.production_alert_settings, public.production_alert_deliveries from public, anon, authenticated;
grant select on public.production_alert_settings, public.production_alert_deliveries to authenticated;
create policy own_settings on public.production_alert_settings for select to authenticated
using (user_id=auth.uid() and public.is_manager());
create policy own_history on public.production_alert_deliveries for select to authenticated
using (user_id=auth.uid() and public.is_manager());

create function public.save_production_alerts(enabled_flag boolean, addresses text[], at_time time)
returns void language plpgsql security definer set search_path='' as $$
declare emails text[];
begin
  if public.is_manager() is not true then raise exception 'Managers only'; end if;
  select coalesce(array_agg(distinct lower(trim(a))), '{}') into emails from unnest(addresses) a;
  if cardinality(emails)>20 or (enabled_flag and cardinality(emails)=0)
    or exists(select from unnest(emails) a where a is null or length(a)>254
       or a !~ '^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$')
    then raise exception 'Enter up to 20 valid recipient emails'; end if;
  if enabled_flag and not exists(select from public.smtp_config where user_id=auth.uid())
    then raise exception 'Save your SMTP configuration first'; end if;
  insert into public.production_alert_settings(user_id,enabled,recipients,check_at) values(auth.uid(),enabled_flag,emails,at_time)
  on conflict(user_id) do update set enabled=excluded.enabled,recipients=excluded.recipients,
    check_at=excluded.check_at, configured_on=excluded.configured_on;
end $$;

-- Queue once per IST day after the configured cutoff.
create function public.queue_production_alerts() returns void
language sql security definer set search_path='' as $$
  insert into public.production_alert_deliveries(user_id,report_day,recipient)
  select s.user_id, report_date, r
  from public.production_alert_settings s join public.users u on u.id=s.user_id
  cross join lateral unnest(s.recipients) r
  cross join (select now() at time zone 'Asia/Kolkata' as local_now) t
  cross join lateral (values(local_now::date),(local_now::date-1)) days(report_date)
  where s.enabled and u.role='manager' and report_date>=s.configured_on
    and report_date+s.check_at between local_now-interval '24 hours' and local_now
  on conflict do nothing
$$;

create function public.claim_production_alert() returns jsonb
language plpgsql security definer set search_path='' as $$
declare job public.production_alert_deliveries; items jsonb; cfg jsonb;
begin
  update public.production_alert_deliveries set status='failed',error_code='TIMEOUT',updated_at=now()
    where status='sending' and due_at<=now() and attempts>=3;
  update public.production_alert_deliveries set status='failed',error_code='EXPIRED',updated_at=now()
    where status in ('pending','sending') and due_at<=now()
      and report_day < (now() at time zone 'Asia/Kolkata')::date-1;
  select d.* into job from public.production_alert_deliveries d
    join public.production_alert_settings s using(user_id)
    join public.users u on u.id=d.user_id
    where s.enabled and u.role='manager' and d.recipient=any(s.recipients)
      and d.status in ('pending','sending') and d.attempts<3 and d.due_at<=now()
    order by d.due_at,d.recipient limit 1 for update of d skip locked;
  if not found then return null; end if;
  select jsonb_agg(jsonb_build_object('branch',b.name,'product',p.name,
    'target',e.target_qty,'completed',coalesce(e.completed_qty,0)) order by b.name,p.name)
    into items from public.production_entries e join public.products p on p.id=e.product_id
    join public.branches b on b.id=coalesce(e.branch_id,p.branch_id)
    where e.entry_date=job.report_day and e.target_qty>coalesce(e.completed_qty,0) and e.target_qty>0;
  select to_jsonb(c) into cfg from public.smtp_config c where user_id=job.user_id;
  update public.production_alert_deliveries set
    status=case when items is null then 'skipped' else 'sending' end,
    attempts=attempts+1, due_at=now()+interval '10 minutes',updated_at=now(),error_code=null
    where user_id=job.user_id and report_day=job.report_day and recipient=job.recipient
    returning * into job;
  return jsonb_build_object('job',job,'items',items,'smtp',cfg);
end $$;

create function public.finish_production_alert(owner_id uuid, day_key date, address text, attempt int, failure text)
returns void language plpgsql security definer set search_path='' as $$
begin
  update public.production_alert_deliveries set
    status=case when failure is null then 'sent' when attempts>=3 then 'failed' else 'pending' end,
    error_code=failure, updated_at=now(),due_at=now()+interval '10 minutes'*attempts
    where user_id=owner_id and report_day=day_key and recipient=address
      and attempts=attempt and status='sending';
  if not found then raise exception 'Stale delivery claim'; end if;
end $$;
revoke execute on function public.save_production_alerts(boolean,text[],time) from public,anon;
grant execute on function public.save_production_alerts(boolean,text[],time) to authenticated;
revoke execute on function public.queue_production_alerts(),public.claim_production_alert(),
  public.finish_production_alert(uuid,date,text,int,text) from public,anon,authenticated;
grant execute on function public.queue_production_alerts(),public.claim_production_alert(),
  public.finish_production_alert(uuid,date,text,int,text) to service_role;
commit;
