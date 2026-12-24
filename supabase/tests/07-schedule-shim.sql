-- Stand-ins for pg_cron and pg_net, matching the argument names Supabase documents.
create schema cron; create schema net;
create table cron.job (jobname text primary key, schedule text, command text);
create function cron.schedule(n text, s text, c text) returns bigint language sql as $$
  insert into cron.job values (n, s, c)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command;
  select 1::bigint; $$;
create table net.calls (url text, headers jsonb, body jsonb, timeout int);
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}',
                              headers jsonb default '{}', timeout_milliseconds int default 5000)
returns bigint language sql as $$
  insert into net.calls values (url, headers, body, timeout_milliseconds); select 1::bigint; $$;
