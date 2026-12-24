-- Minimal stand-in for the parts of Supabase the schema leans on.
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text
);
-- auth.uid() reads the JWT claim; locally we fake it with a GUC.
create or replace function auth.uid() returns uuid
language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;

do $$ begin create role anon nologin;          exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin;  exception when duplicate_object then null; end $$;
grant usage on schema public to anon, authenticated, service_role;

-- Supabase hands anon and authenticated full table privileges on the public
-- schema, and sets default privileges so every table created later gets them
-- too. Without these lines the local database is STRICTER than production,
-- and a table protected only by "nobody granted it" passes here and is wide
-- open live. Mirror the real thing so the suites test what actually ships.
grant all on all tables    in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
alter default privileges in schema public
  grant all on tables    to anon, authenticated, service_role;
alter default privileges in schema public
  grant all on sequences to anon, authenticated, service_role;
-- Functions too: each new one is granted to anon and authenticated BY NAME, so
-- "revoke ... from public" on its own removes nothing on the live project.
alter default privileges in schema public
  grant execute on functions to anon, authenticated, service_role;
