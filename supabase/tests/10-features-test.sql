\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

-- Company profile, offers, match score, board, chat, saved searches, views, push.
create function pg_temp.ok(p boolean, p_what text) returns void language plpgsql as $$
begin
  if p is not true then raise exception 'FAIL: %', p_what; end if;
  raise notice 'PASS: %', p_what;
end $$;
-- Runs a statement that must be refused, and with the right words.
create function pg_temp.refused(p_sql text, p_like text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm ~* p_like then raise notice 'PASS: %', p_what; return; end if;
    raise exception 'FAIL: % (said: %)', p_what, sqlerrm;
  end;
  raise exception 'FAIL: % (was allowed)', p_what;
end $$;

insert into auth.users (id, email) values
  ('c1000000-0000-0000-0000-000000000001', 'boss@acme.com'), ('c2000000-0000-0000-0000-000000000001', 'boss@rival.com'),
  ('d1000000-0000-0000-0000-000000000001', 'dan@d.com'), ('d2000000-0000-0000-0000-000000000001', 'sap@d.com'), ('d3000000-0000-0000-0000-000000000001', 'hid@d.com');
insert into profiles (id, role) values
  ('c1000000-0000-0000-0000-000000000001', 'carrier'), ('c2000000-0000-0000-0000-000000000001', 'carrier'),
  ('d1000000-0000-0000-0000-000000000001', 'driver'), ('d2000000-0000-0000-0000-000000000001', 'driver'), ('d3000000-0000-0000-0000-000000000001', 'driver');
insert into carriers (id, usdot, legal_name, city, state, status, credits) values
  ('ca000000-0000-0000-0000-000000000001', 1, 'ACME', 'Columbus', 'OH', 'verified', 500),
  ('cb000000-0000-0000-0000-000000000001', 2, 'RIVAL', 'Tulsa', 'OK', 'unverified', 0);
alter table carriers alter column terms_version set default '2026-12-28.2'; update carriers set terms_version = default;
insert into carrier_users values ('ca000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', true),
  ('cb000000-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-000000000001', true);
insert into driver_profiles (id, user_id, first_name, last_name, full_name, phone, city, state, exp_months, categories, equipment, routes, sap_status, is_published, availability) values
  ('da000000-0000-0000-0000-000000000001', 'd1000000-0000-0000-0000-000000000001', 'Dan', 'Driver', 'Dan Driver', '5557778888', 'Columbus', 'OH', 64, '{company_driver}', '{Reefer}', '{OTR}', false, true, 'soon'),
  ('db000000-0000-0000-0000-000000000001', 'd2000000-0000-0000-0000-000000000001', 'Eve', 'Sapp', 'Eve Sapp', '5552223333', 'Dallas', 'TX', 14, '{company_driver}', '{Reefer}', '{OTR}', true, true, 'now'),
  ('dc000000-0000-0000-0000-000000000001', 'd3000000-0000-0000-0000-000000000001', 'Hid', 'Den', 'Hid Den', '5550001111', 'Reno', 'NV', 30, '{local}', '{Flatbed}', '{Local}', false, false, 'looking');

\echo '=== availability ==='
select pg_temp.ok((select available_from from driver_profiles where first_name = 'Dan') = current_date + 14, 'two weeks is a real date, so it cannot go stale');
select pg_temp.ok((select published_at is not null from driver_profiles where first_name = 'Dan') and (select published_at is null from driver_profiles where first_name = 'Hid'), 'joining the board is dated');

\echo '=== company profile and offers ==='
set role authenticated; set test.uid = 'c1000000-0000-0000-0000-000000000001';
insert into carrier_profiles (carrier_id, about, truck, truck_year) values ('ca000000-0000-0000-0000-000000000001', 'Family company since 1998, 40 trucks. $1,600 - $1,900 a week.', 'Freightliner Cascadia', 2024);
insert into carrier_offers (id, carrier_id, title, category, equipment, route, min_exp_months, states, pay) values
  ('0f000000-0000-0000-0000-000000000001', 'ca000000-0000-0000-0000-000000000001', 'Reefer OTR, home weekly', 'company_driver', 'Reefer', 'OTR', 24, '{OH,PA}', '$0.65/mi');
select pg_temp.refused($$update carrier_offers set details = 'Call (555) 123-4567'$$, 'phone numbers', 'a phone number in an offer is refused');
select pg_temp.refused($$update carrier_profiles set about = 'write to boss@acme.com'$$, 'phone numbers', 'an email in a company profile is refused');
select pg_temp.refused($$update carrier_profiles set home_time = '3005550143 call us'$$, 'phone numbers', 'nor may it hide in home time');
select pg_temp.refused($$update carrier_profiles set pay = 'three zero zero, five five five, zero one four three'$$, 'phone numbers', 'or be written in words');
select pg_temp.refused($$update carrier_profiles set benefits = '{"3 0 0 5 5 5 0 1 4 3"}'$$, 'phone numbers', 'or be sent past the page as a benefit');
select pg_temp.refused($$select has_contact('x')$$, 'permission denied', 'the rule itself cannot be probed');
set test.uid = 'd1000000-0000-0000-0000-000000000001';
select pg_temp.refused($$update driver_profiles set desired_pay = '$0.70 text 555 777 8888'$$, 'phone numbers', 'a driver cannot write a number as pay');
select pg_temp.refused($$update driver_profiles set city = 'Columbus 5557778888'$$, 'name of the city', 'or as a city');
select pg_temp.refused($$update driver_profiles set first_name = 'Dan 5557778888'$$, 'letters only', 'or as a name');
select pg_temp.refused($$update driver_profiles set state = '5557778888'$$, 'two letters', 'or as a state');
select pg_temp.refused($$update driver_profiles set equipment = '{"555-777-8888"}'$$, 'phone numbers', 'or past the page as equipment');
select pg_temp.refused($$select set_my_cdl('555 777 8888', '1990-01-01', '2020-01-01', '2030-01-01', 'OH')$$, 'your phone number', 'or as the CDL number, which is seen before paying');
update driver_profiles set desired_pay = '$1,500-2,000 a week', phone = '5557778888', city = 'St. Louis'; update driver_profiles set desired_pay = null, city = 'Columbus';
select pg_temp.ok((select city = 'Columbus' from driver_profiles), 'ordinary pay, a dotted city and the phone in its own box are fine');
set test.uid = 'c1000000-0000-0000-0000-000000000001';
select pg_temp.refused($$update carrier_offers set title = 'Men only, reefer'$$, 'sex or age', 'an offer cannot choose by sex');
select pg_temp.refused($$update carrier_offers set details = 'Age: 25 to 60'$$, 'sex or age', 'an offer cannot choose by age');
select pg_temp.refused($$insert into carrier_offers (carrier_id, title, category, equipment, route) values ('cb000000-0000-0000-0000-000000000001', 'Not mine', 'local', 'Reefer', 'OTR')$$, 'row-level security', 'cannot post for another company');
set test.uid = 'c2000000-0000-0000-0000-000000000001';
select pg_temp.ok((select count(*) from carrier_offers) = 0 and (select count(*) from carrier_profiles) = 0, 'another company cannot read them from the table');
select pg_temp.ok(fit_for_offer('0f000000-0000-0000-0000-000000000001') = '{}', 'nor score drivers against them');

\echo '=== match score ==='
set test.uid = 'd1000000-0000-0000-0000-000000000001';
select pg_temp.ok((offers_for_me()->0->'fit'->>'score') = '10', 'everything fits: 10');
select pg_temp.ok(offers_for_me()->0->>'company' = 'ACME' and offers_for_me()->0->'interested' = 'false', 'the offer names the company');
set test.uid = 'd2000000-0000-0000-0000-000000000001';
select pg_temp.ok((offers_for_me()->0->'fit'->>'score') = '3' and offers_for_me()->0->'fit'->>'no' ~ 'Does not take SAP' and offers_for_me()->0->'fit'->>'no' ~ 'Needs 2\+ years', 'an SAP driver is told the offer does not take SAP');
set test.uid = 'c1000000-0000-0000-0000-000000000001';
select pg_temp.ok((select count(*) from jsonb_object_keys(fit_for_offer('0f000000-0000-0000-0000-000000000001'))) = 2, 'scored against published drivers only');
select pg_temp.ok(offers_for_me() = '[]', 'a company cannot list other companies'' offers');

\echo '=== interest ==='
set test.uid = 'd3000000-0000-0000-0000-000000000001';
select pg_temp.refused($$select set_interest('0f000000-0000-0000-0000-000000000001', true)$$, 'publish your profile', 'interest needs a published profile');
set test.uid = 'd1000000-0000-0000-0000-000000000001';
select set_interest('0f000000-0000-0000-0000-000000000001', true); select set_interest('0f000000-0000-0000-0000-000000000001', true);
reset role;
select pg_temp.ok((select count(*) from offer_interest) = 1 and (select count(*) from notifications where kind = 'offer_interest' and to_email = 'boss@acme.com' and payload->>'fit' = '10') = 1, 'the company is told once');
select pg_temp.ok((select payload::text !~ 'Dan|555' from notifications where kind = 'offer_interest'), 'without a name or number');
set role authenticated; set test.uid = 'c2000000-0000-0000-0000-000000000001';
select pg_temp.ok((select count(*) from offer_interest) = 0, 'another company does not see who is interested');

\echo '=== company card ==='
set test.uid = 'd1000000-0000-0000-0000-000000000001';
select pg_temp.ok((select array_agg(legal_name) from company_cards) = '{ACME}', 'a driver sees companies that are hiring, not every company');
select pg_temp.refused('select contact_email from company_cards', 'does not exist', 'and no contact details');

\echo '=== map and views ==='
set test.uid = 'c1000000-0000-0000-0000-000000000001';
select pg_temp.ok(drivers_by_state() = '{"OH": 1, "TX": 1}', 'drivers counted by state');
select note_view('da000000-0000-0000-0000-000000000001'); select note_view('da000000-0000-0000-0000-000000000001');
set test.uid = 'c2000000-0000-0000-0000-000000000001'; select note_view('da000000-0000-0000-0000-000000000001');
set test.uid = 'd1000000-0000-0000-0000-000000000001'; select note_view('da000000-0000-0000-0000-000000000001');
select pg_temp.ok(my_views()->>'week' = '2' and my_views()->'days'->>6 = '2' and jsonb_array_length(my_views()->'days') = 7, 'companies counted once a day, and a driver does not count');
select pg_temp.ok(drivers_by_state() = '{}', 'a driver cannot count the others');
select pg_temp.refused('select * from driver_views', 'permission denied', 'who looked stays private');

\echo '=== request with an offer ==='
set test.uid = 'c2000000-0000-0000-0000-000000000001';
reset role; update carriers set credits = 500 where usdot = 2; set role authenticated;
select pg_temp.refused($$select request_cdl('da000000-0000-0000-0000-000000000001', '0f000000-0000-0000-0000-000000000001')$$, 'offer not found', 'cannot ask with someone else''s offer');
set test.uid = 'c1000000-0000-0000-0000-000000000001';
select request_cdl('da000000-0000-0000-0000-000000000001', '0f000000-0000-0000-0000-000000000001') is not null as asked;
set test.uid = 'd1000000-0000-0000-0000-000000000001';
select pg_temp.ok((select offer_id = '0f000000-0000-0000-0000-000000000001' and carrier_id = 'ca000000-0000-0000-0000-000000000001' from my_cdl_requests), 'the driver sees which job it is about');

\echo '=== chat opens only on a paid contact ==='
set test.uid = 'c1000000-0000-0000-0000-000000000001';
select pg_temp.ok(my_chats() = '[]', 'no chat before the unlock');
select unlock_contact('da000000-0000-0000-0000-000000000001') as u \gset
select pg_temp.ok(jsonb_array_length(my_chats()) = 1, 'the unlock opens one');
select send_message(:'u', '  Hello Dan  ') is not null as sent; select send_message(:'u', 'Are you free today?') is not null as sent;
reset role;
select pg_temp.ok((select count(*) from notifications where kind = 'chat_message' and to_email = 'dan@d.com') = 1, 'two messages, one email');
set role authenticated; set test.uid = 'c2000000-0000-0000-0000-000000000001';
select pg_temp.ok((select count(*) from messages) = 0, 'another company cannot read it');
select pg_temp.refused(format('select send_message(%L, %L)', :'u', 'hi'), 'after a contact is unlocked', 'or write in it');
select mark_read(:'u'); select pg_temp.refused($$insert into messages (unlock_id, from_driver, body) select id, true, 'forged' from contact_unlocks$$, 'permission denied', 'nobody writes the table directly');
set test.uid = 'd1000000-0000-0000-0000-000000000001';
select pg_temp.ok((my_chats()->0->>'unread') = '2' and my_chats()->0->>'name' = 'ACME' and (select body from messages order by created_at limit 1) = 'Hello Dan', 'the driver has two unread');
select mark_read(:'u'); select pg_temp.ok((my_chats()->0->>'unread') = '0', 'and none after reading');
select send_message(:'u', 'Yes, call me') is not null as sent;
select close_chat(:'u', true);
set test.uid = 'c1000000-0000-0000-0000-000000000001';
select pg_temp.refused(format('select send_message(%L, %L)', :'u', 'hi'), 'closed this chat', 'a chat the driver closed stays closed');
select pg_temp.refused(format('select close_chat(%L, false)', :'u'), 'only the driver', 'and the company cannot open it again');
reset role;
select pg_temp.ok(not notify_relevant('chat_message', (select id from messages order by created_at limit 1)) and notify_relevant('chat_message', (select id from messages order by created_at desc limit 1)), 'a message already read is not emailed');

\echo '=== hired ==='
set role authenticated; set test.uid = 'c2000000-0000-0000-0000-000000000001';
select pg_temp.refused(format('select set_outcome(%L, %L)', :'u', 'hired'), 'not found', 'only the company that unlocked can say so');
set test.uid = 'c1000000-0000-0000-0000-000000000001'; select set_outcome(:'u', 'hired');
reset role; update contact_unlocks set unlocked_at = now() - interval '8 days'; set role authenticated;
select pg_temp.ok((select not can_claim and reason ~ 'hired' from refund_eligibility(:'u')), 'no refund for a driver they hired');
select pg_temp.ok((select contact_confirmed_at is not null and hired_at is not null from contact_unlocks), 'hired answers the 48-hour question too');
select set_outcome(:'u', 'passed');
reset role; select pg_temp.ok((select outcome = 'passed' and hired_at is null and released_at is not null and status = 'released' from contact_unlocks) and not driver_is_locked('da000000-0000-0000-0000-000000000001'), 'not a fit puts the driver back on the board');
select pg_temp.ok((select count(*) from notifications where kind = 'marked_hired' and to_email = 'dan@d.com') = 1, 'the driver is told once');

\echo '=== saved searches ==='
set role authenticated; set test.uid = 'c1000000-0000-0000-0000-000000000001';
select save_search('Local, Nevada', '{"state":"NV","category":"local","junk":"x"}') is not null as saved;
select save_search('SAP', '{"sap":"1"}') is not null as saved;
select pg_temp.ok((select filters from saved_searches where name = 'Local, Nevada') = '{"state":"NV","category":"local"}', 'only real filters are kept');
set test.uid = 'c2000000-0000-0000-0000-000000000001'; select pg_temp.ok((select count(*) from saved_searches) = 0, 'private to the account');
reset role; select pg_temp.ok(queue_search_alerts() = 0, 'nothing new, nothing sent');
update driver_profiles set is_published = true where first_name = 'Hid'; update driver_profiles set published_at = now() + interval '1 second' where first_name = 'Hid';
select pg_temp.ok(queue_search_alerts() = 1 and queue_search_alerts() = 0, 'a new driver sends one alert, not two');
select pg_temp.ok((select payload->>'search' = 'Local, Nevada' and payload::text ~ 'Reno, NV' and payload::text !~ 'Hid|555' from notifications where kind = 'search_hit'), 'it says where, never who');

\echo '=== phone notifications ==='
set role authenticated; set test.uid = 'd2000000-0000-0000-0000-000000000001';
select pg_temp.refused($$select save_push('https://evil.example/x', 'k', 'a')$$, 'cannot receive', 'only the browsers'' own push services');
select save_push('https://fcm.googleapis.com/fcm/send/abc', 'key', 'auth');
select pg_temp.refused('select * from claim_pushes(5)', 'permission denied', 'a user cannot take the queue');
select pg_temp.refused('select push_keys()', 'permission denied', 'or read the signing keys');
select set_email_alerts(false);
set test.uid = 'c1000000-0000-0000-0000-000000000001'; select request_cdl('db000000-0000-0000-0000-000000000001') is not null as asked;
reset role;
select pg_temp.ok((select count(*) from notifications where kind = 'cdl_requested' and to_email = 'sap@d.com') = 0, 'emails off: no email');
select pg_temp.ok((select count(*) from claim_pushes(5) where endpoint ~ 'abc' and kind = 'cdl_requested') = 1 and (select count(*) from claim_pushes(5)) = 0, 'the phone is told, once');
select pg_temp.ok(push_keys('{"a":1}') = '{"a":1}' and push_keys('{"a":2}') = '{"a":1}', 'signing keys are made once');

\echo '=== a code that comes back, and asking the admin ==='
reset role; insert into fmcsa_census (usdot, legal_name, email, status) values (2, 'RIVAL', 'boss@rival.com', 'Active');
select code is not null as minted from issue_verification_code('cb000000-0000-0000-0000-000000000001');
select code_mailed('cb000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001');
set role authenticated; set test.uid = 'c2000000-0000-0000-0000-000000000001';
select pg_temp.ok((select code_waiting and not bounced and asked_at is null from my_verification()), 'a code is waiting, even after a reload');
select pg_temp.refused($$select code_bounced('aaaaaaaa-0000-4000-8000-000000000001')$$, 'permission denied', 'a company cannot mark a code as returned');
select pg_temp.refused($$select code_mailed('cb000000-0000-0000-0000-000000000001', gen_random_uuid())$$, 'permission denied', 'or say which email carried it');
reset role; select pg_temp.ok(not code_bounced(gen_random_uuid()) and code_bounced('aaaaaaaa-0000-4000-8000-000000000001'), 'only the email that came back counts');
set role authenticated; select pg_temp.ok((select bounced and not code_waiting from my_verification()), 'the company is told');
select request_verify_help('Al', '5550100000', null); select request_verify_help('Al', '5550100001', 'Old mailbox'); reset role;
select pg_temp.ok((select count(*) = 1 and max(phone) = '5550100001' from support_tickets where kind = 'verify_help' and usdot = 2), 'asking again corrects the request instead of adding one');
update fmcsa_census set status = 'Inactive' where usdot = 2;
select pg_temp.refused($$select issue_verification_code('cb000000-0000-0000-0000-000000000001')$$, 'inactive', 'no code for a company FMCSA lists as inactive');
set role authenticated; select pg_temp.ok((select asked_at is not null from my_verification()), 'the request is remembered'); select request_verify_help(null, null, 'We are active now'); reset role;
select pg_temp.ok((select message ~ 'INACTIVE.*active now' and name = 'Al' from support_tickets where kind = 'verify_help' and usdot = 2), 'and the admin sees that it is inactive');
set role authenticated; set test.uid = 'c1000000-0000-0000-0000-000000000001'; select pg_temp.ok((select asked_at is null from my_verification()), 'other companies see only their own'); reset role;
delete from support_tickets where kind = 'verify_help'; delete from fmcsa_census where usdot = 2;

\echo '=== blocked ==='
update carriers set is_blocked = true where usdot = 1; set role authenticated; set test.uid = 'd1000000-0000-0000-0000-000000000001';
select pg_temp.ok(offers_for_me() = '[]' and (select count(*) from company_cards) = 0, 'a blocked company disappears');
reset role; set role anon;
select pg_temp.refused('select offers_for_me()', 'permission denied', 'signed-out visitors get nothing');
select pg_temp.refused('select * from carrier_offers', 'permission denied', 'not even from the table');
reset role;
