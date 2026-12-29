-- Every privilege anon and authenticated hold beyond reading, compared with the
-- list the pages need. A new table or view that is left open fails here.
\set ON_ERROR_STOP on
\pset pager off
\echo '=== 1. nobody can write anything that is not on the list ==='
do $$ declare extra text; begin
  select string_agg(r || ' ' || p || ' ' || c.relname, ', ') into extra
    from pg_class c, unnest(array['anon','authenticated']) r,
         unnest(array['INSERT','UPDATE','DELETE','TRUNCATE']) p
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v','m','p')
     and has_table_privilege(r, c.oid, p)
     and (r || ' ' || p || ' ' || c.relname) <> all (array[
       'anon INSERT driver_leads', 'anon INSERT company_leads',
       'authenticated INSERT driver_leads', 'authenticated INSERT company_leads',
       'authenticated UPDATE driver_leads', 'authenticated UPDATE company_leads',
       'authenticated DELETE driver_leads', 'authenticated DELETE company_leads',
       'authenticated INSERT profiles',
       'authenticated INSERT driver_profiles', 'authenticated UPDATE driver_profiles',
       'authenticated INSERT carrier_profiles', 'authenticated UPDATE carrier_profiles',
       'authenticated INSERT carrier_offers', 'authenticated UPDATE carrier_offers',
       'authenticated INSERT offers', 'authenticated UPDATE offers', 'authenticated DELETE offers',
       'authenticated INSERT drivers', 'authenticated UPDATE drivers', 'authenticated DELETE drivers']);
  if extra is not null then raise exception 'SECURITY FAIL: %', extra; end if;
  raise notice 'PASS: only the listed writes';
end $$;
\echo '=== 2. nobody can read, signed out, anything that is not public ==='
do $$ declare extra text; begin
  select string_agg(c.relname, ', ') into extra from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v','m','p')
     and has_table_privilege('anon', c.oid, 'SELECT')
     and c.relname <> all (array['offers','drivers','price_table','credit_packs']);
  if extra is not null then raise exception 'SECURITY FAIL: anon can read %', extra; end if;
  raise notice 'PASS: only the public lists';
end $$;
\echo '=== 3. every table has row-level security on ==='
do $$ declare extra text; begin
  select string_agg(relname, ', ') into extra from pg_class
   where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity;
  if extra is not null then raise exception 'SECURITY FAIL: no RLS on %', extra; end if;
  raise notice 'PASS: all on';
end $$;
