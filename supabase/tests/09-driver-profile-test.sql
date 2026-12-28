-- What a driver may say about themselves, and what the database decides for them.
\set ON_ERROR_STOP 0
insert into auth.users (id) values ('99000000-0000-0000-0000-000000000001'), ('99000000-0000-0000-0000-000000000002');
insert into profiles (id, role) values ('99000000-0000-0000-0000-000000000001','driver'), ('99000000-0000-0000-0000-000000000002','carrier');

create function pg_temp.ok(what text, yes boolean) returns void language plpgsql as $$
begin if yes then raise notice 'PASS: %', what; else raise warning 'FAIL: %', what; end if; end $$;
create function pg_temp.d() returns driver_profiles language sql as
  $$ select * from driver_profiles where user_id = '99000000-0000-0000-0000-000000000001' $$;

set role authenticated; set test.uid = '99000000-0000-0000-0000-000000000001';

insert into driver_profiles (user_id, city, state, exp_months, categories, category)
values ('99000000-0000-0000-0000-000000000001', 'Tulsa', 'OK', 14, '{local,owner_operator,local,made_up}', 'local');
select pg_temp.ok('the dearest category sets the price, whatever the driver sends', (pg_temp.d()).category = 'owner_operator');
select pg_temp.ok('duplicates and unknown categories are dropped', (pg_temp.d()).categories = '{local,owner_operator}');
select pg_temp.ok('1 year 2 months is kept to the month', (pg_temp.d()).exp_months = 14 and (pg_temp.d()).years_exp = 1.1);
select pg_temp.ok('every driver is class A', (pg_temp.d()).cdl_class = 'A');

update driver_profiles set category = 'local', exp_months = 23;
select pg_temp.ok('an older page that sends one category still works', (pg_temp.d()).category = 'local' and (pg_temp.d()).categories = '{local}');
select pg_temp.ok('1 year 11 months does not count as 2 years', (pg_temp.d()).years_exp < 2);
update driver_profiles set years_exp = 3;
select pg_temp.ok('years alone still work', (pg_temp.d()).exp_months = 36);

update driver_profiles set sap_status = true;
select pg_temp.ok('the SAP box puts a driver in the SAP category', 'sap' = any((pg_temp.d()).categories));
update driver_profiles set categories = '{sap,company_driver}', sap_status = false;
select pg_temp.ok('and the SAP category ticks the box', (pg_temp.d()).sap_status and (pg_temp.d()).category = 'company_driver');
update driver_profiles set categories = '{company_driver}', sap_status = false;
select pg_temp.ok('leaving both takes a driver out of SAP', not (pg_temp.d()).sap_status and (pg_temp.d()).categories = '{company_driver}');
update driver_profiles set categories = '{}';
select pg_temp.ok('no category means no price', (pg_temp.d()).category is null);

update driver_profiles set terms_version = '2026-12-28', terms_accepted_at = '2001-01-01';
select pg_temp.ok('the terms are dated by our clock, not the browser', (pg_temp.d()).terms_accepted_at > now() - interval '1 minute');
update driver_profiles set city = 'Moore', terms_accepted_at = '2001-01-01';
select pg_temp.ok('and the date cannot be changed afterwards', (pg_temp.d()).terms_accepted_at > now() - interval '1 minute');

update driver_profiles set categories = '{sap,lease}', is_published = true;
set test.uid = '99000000-0000-0000-0000-000000000002';
select pg_temp.ok('a carrier finds the driver under each category',
  (select count(*) from driver_search where categories @> '{sap}') = 1 and (select count(*) from driver_search where categories @> '{lease}') = 1);
select pg_temp.ok('and each category counts them',
  (select bool_and(available = case when category in ('sap','lease') then 1 else 0 end) from category_supply()));

-- Names: only for a confirmed company, only for a driver who agreed to it.
reset role;
insert into carriers (id, usdot, legal_name, status) values ('99000000-0000-0000-0000-0000000000c1', 990001, 'NAMES TEST LLC', 'pending');
insert into carrier_users (carrier_id, user_id, is_owner) values ('99000000-0000-0000-0000-0000000000c1', '99000000-0000-0000-0000-000000000002', true);
update driver_profiles set first_name = 'Nora', last_name = ' vale', terms_version = '2026-12-28' where user_id = '99000000-0000-0000-0000-000000000001';
create function pg_temp.seen() returns text language sql as $$ select coalesce(first_name || ' ' || last_name, 'hidden') from driver_search $$;
update carriers set status = 'verified' where usdot = 990001;
set role authenticated;
select pg_temp.ok('agreed to the earlier terms: the name stays hidden', pg_temp.seen() = 'hidden');
reset role; update driver_profiles set terms_version = '2026-12-28.2' where first_name = 'Nora'; set role authenticated;
select pg_temp.ok('agreed to terms that say so: a confirmed company sees the first name and one letter', pg_temp.seen() = 'Nora V.');
reset role; update carriers set status = 'pending' where usdot = 990001; set role authenticated;
select pg_temp.ok('an unconfirmed company does not', pg_temp.seen() = 'hidden');
reset role;
select pg_temp.ok('the old combined category is gone', not exists (select 1 from price_table where category = 'sap_local'));
