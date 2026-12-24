-- United Services — the two timed jobs
--
-- Run AFTER marketplace-notifications.sql. Safe to re-run: scheduling a job
-- under a name that exists replaces it.
--
-- The site runs on Cloudflare Pages, which has no timers, so the database
-- keeps time instead.

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net  with schema extensions;

-- The website only sends queued email for a caller that knows this password.
-- Made here, once, so nobody has to invent one. Read it back with
--   select value from public.app_secrets where key = 'cron_secret';
-- and put the same value in Cloudflare as CRON_SECRET.
insert into public.app_secrets (key, value)
values ('cron_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- Nobody answered "did you contact this driver?" within 48 hours, or a
-- confirmed five-day hold ran out. Runs inside the database, so it does not
-- depend on the website or on email being set up.
select cron.schedule('release-expired-holds', '*/5 * * * *',
  $job$ select public.sweep_expired_locks(); $job$);

-- The secret is looked up on each run rather than written into the job, so it
-- does not sit in cron.job for anyone reading the schedule.
select cron.schedule('send-queued-email', '*/5 * * * *', $job$
  select net.http_post(
    url     := 'https://us-unitedservices.com/api/drain-notifications',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' ||
        (select value from public.app_secrets where key = 'cron_secret')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
$job$);
