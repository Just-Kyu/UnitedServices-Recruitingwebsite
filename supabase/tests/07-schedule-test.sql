-- pg_cron and pg_net are not in a plain Postgres, so 07-schedule-shim.sql
-- stands in for them. What this proves is that both jobs' own SQL runs.
\set ON_ERROR_STOP on
\pset pager off

\echo '=== 1. two jobs, still two after a second run ==='
select jobname, schedule from cron.job order by jobname;

\echo '=== 2. the release job frees a driver whose 48 hours ran out ==='
insert into auth.users (id,email) values ('ca000000-0000-0000-0000-000000000001','c@x.com'),
                                         ('d0000000-0000-0000-0000-000000000001','d@x.com');
insert into profiles (id,role) values ('ca000000-0000-0000-0000-000000000001','carrier'),
                                      ('d0000000-0000-0000-0000-000000000001','driver');
insert into carriers (id,usdot,legal_name,status) values ('cc000000-0000-0000-0000-000000000001',1,'X','verified');
insert into driver_profiles (id,user_id,full_name,email,category) values
  ('dd000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000001','M','m@x.com','company_driver');
insert into contact_unlocks (id,carrier_id,driver_id,credits_spent,category,status,unlocked_at,prompt_due_at) values
  ('11000000-0000-0000-0000-000000000001','cc000000-0000-0000-0000-000000000001',
   'dd000000-0000-0000-0000-000000000001',60,'company_driver','active', now()-interval '49 hours', now()-interval '1 hour');
do $$ declare cmd text; begin
  select command into cmd from cron.job where jobname = 'release-expired-holds'; execute cmd;
  if not exists (select 1 from contact_unlocks where status = 'released' and released_at is not null) then
    raise exception 'FAIL: the hold was not released'; end if;
  raise notice 'PASS: hold released';
end $$;

\echo '=== 3. the email job calls the site with the stored secret ==='
do $$ declare cmd text; c record; begin
  select command into cmd from cron.job where jobname = 'send-queued-email'; execute cmd;
  select * into strict c from net.calls;
  if c.url <> 'https://us-unitedservices.com/api/drain-notifications' then raise exception 'FAIL: wrong url %', c.url; end if;
  if c.headers->>'Authorization' <> 'Bearer ' || (select value from app_secrets where key='cron_secret')
     or length(c.headers->>'Authorization') <> 71 then raise exception 'FAIL: wrong secret sent'; end if;
  raise notice 'PASS: called with the 64-character secret';
  if cmd like '%' || (select value from app_secrets where key='cron_secret') || '%' then
    raise exception 'SECURITY FAIL: the secret is written into the schedule'; end if;
  raise notice 'PASS: the secret is not written into the schedule';
end $$;

\echo '=== 4. a signed-in user cannot read the secret ==='
set role authenticated;
do $$ declare n int; begin
  select count(*) into n from app_secrets;
  if n > 0 then raise exception 'SECURITY FAIL: app_secrets readable'
    using errcode = 'triggered_action_exception'; end if;
  raise notice 'PASS: no rows';
exception when triggered_action_exception then raise;
          when insufficient_privilege then raise notice 'PASS: denied'; end $$;
