\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

insert into app_secrets(key,value) values ('cdl_key','test-key-0123456789abcdef') on conflict do nothing;

-- one admin, one carrier, one driver
insert into auth.users (id,email) values
  ('ad000000-0000-0000-0000-000000000001','boss@us-unitedservices.com'),
  ('ca000000-0000-0000-0000-000000000001','ops@premier.com'),
  ('d0000000-0000-0000-0000-000000000001','driver@x.com');
insert into profiles (id,role) values
  ('ad000000-0000-0000-0000-000000000001','admin'),
  ('ca000000-0000-0000-0000-000000000001','carrier'),
  ('d0000000-0000-0000-0000-000000000001','driver');

insert into fmcsa_census (usdot,legal_name,email,phone,city,state) values
  (777001,'PREMIER TRUCKING GROUP LLC','sean@premier.com','614-555-0100','Columbus','OH'),
  (777002,'DEAD MAILBOX LLC','gone@nowhere.com','555-555-0199','Dallas','TX');

insert into carriers (id,usdot,legal_name,status,credits) values
  ('cc000000-0000-0000-0000-000000000001',777001,'PREMIER TRUCKING GROUP LLC','verified',40),
  ('cc000000-0000-0000-0000-000000000002',777002,'DEAD MAILBOX LLC','unverified',0);
alter table carriers alter column terms_version set default '2026-12-28.2'; update carriers set terms_version = default;
insert into carrier_users (carrier_id,user_id,is_owner) values
  ('cc000000-0000-0000-0000-000000000001','ca000000-0000-0000-0000-000000000001',true);

insert into driver_profiles (id,user_id,full_name,phone,email,city,state,category,sap_status,years_exp)
values ('dd000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000001',
        'Marcus Webb','214-555-0144','marcus@x.com','Dallas','TX','company_driver',false,2.5);

-- an inbound lead from the public marketing site
insert into driver_leads (ref,name,phone,email,notes)
values ('DL-TEST-1','Real Applicant','555-555-0123','real@applicant.com','Looking for OTR work');
insert into company_leads (ref,company,name,email,phone,notes)
values ('CL-TEST-1','Some Carrier','Jane Doe','jane@carrier.com','555-555-0188','Need drivers');

-- a support ticket and a dispute to work through
insert into support_tickets (kind,usdot,email,message)
values ('verify_help',777002,'gone@nowhere.com','Owner changed, we cannot read that mailbox.');
insert into contact_unlocks (id,carrier_id,driver_id,credits_spent,category,status)
values ('11000000-0000-0000-0000-000000000001','cc000000-0000-0000-0000-000000000001',
        'dd000000-0000-0000-0000-000000000001',60,'company_driver','active');
insert into disputes (id,unlock_id,raised_by,reason,detail)
values ('22000000-0000-0000-0000-000000000001','11000000-0000-0000-0000-000000000001',
        'ca000000-0000-0000-0000-000000000001','no_response','Driver never answered in 7 days.');

\echo '=== 1. THE HOLE: a signed-in carrier must not read inbound leads ==='
-- admin-schema.sql had `for all to authenticated using (true)`, which is every
-- signed-in user, not the operator. These two selects are the regression test.
set role authenticated; set test.uid = 'ca000000-0000-0000-0000-000000000001';
do $$ declare n int; begin
  select count(*) into n from driver_leads;
  if n > 0 then raise exception 'SECURITY FAIL: carrier read % driver application(s)', n
    using errcode = 'triggered_action_exception'; end if;
  raise notice 'PASS: driver applications hidden from a carrier';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: blocked (%)', sqlerrm; end $$;
do $$ declare n int; begin
  select count(*) into n from company_leads;
  if n > 0 then raise exception 'SECURITY FAIL: carrier read % carrier lead(s)', n
    using errcode = 'triggered_action_exception'; end if;
  raise notice 'PASS: carrier leads hidden from a carrier';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: blocked (%)', sqlerrm; end $$;
do $$ declare n int; begin
  delete from driver_leads; get diagnostics n = row_count;
  if n > 0 then
    raise exception 'SECURITY FAIL: a carrier deleted % inbound lead(s)', n
      using errcode = 'triggered_action_exception';
  end if;
  raise notice 'PASS: carrier deleted nothing';
exception when triggered_action_exception then raise;
          when insufficient_privilege then raise notice 'PASS: delete denied';
          when others then raise notice 'PASS: blocked (%)', sqlerrm; end $$;

\echo '=== 2. and must not reach any admin function ==='
-- The read-only admin views filter with `where is_admin()`, so a non-admin gets
-- an empty result rather than an error. Empty is the assertion.
do $$ declare n int; begin
  select count(*) into n from admin_overview();
  if n > 0 then raise exception 'SECURITY FAIL: carrier read the admin overview'
    using errcode = 'triggered_action_exception'; end if;
  raise notice 'PASS: admin_overview empty for a carrier';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: admin_overview blocked (%)', sqlerrm; end $$;
do $$ declare n int; begin
  select count(*) into n from admin_verify_queue();
  if n > 0 then raise exception 'SECURITY FAIL: carrier read the verify queue (% rows)', n
    using errcode = 'triggered_action_exception'; end if;
  raise notice 'PASS: verify queue empty for a carrier';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: blocked (%)', sqlerrm; end $$;
do $$ declare n int; begin
  select count(*) into n from admin_carriers();
  if n > 0 then raise exception 'SECURITY FAIL: carrier listed every carrier (% rows)', n
    using errcode = 'triggered_action_exception'; end if;
  raise notice 'PASS: carrier list empty for a carrier';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: blocked (%)', sqlerrm; end $$;
do $$ begin
  perform admin_mark_verified('cc000000-0000-0000-0000-000000000002','self-serve');
  raise exception 'SECURITY FAIL: carrier verified itself'
    using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', sqlerrm; end $$;
do $$ begin
  perform admin_adjust_credits('cc000000-0000-0000-0000-000000000001',500,'free money');
  raise exception 'SECURITY FAIL: carrier granted itself credits'
    using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', sqlerrm; end $$;

\echo '=== 3. a driver cannot either ==='
set test.uid = 'd0000000-0000-0000-0000-000000000001';
do $$ declare n int; begin
  select count(*) into n from admin_drivers();
  if n > 0 then raise exception 'SECURITY FAIL: driver read the driver roster (% rows)', n
    using errcode = 'triggered_action_exception'; end if;
  raise notice 'PASS: driver roster empty for a driver';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: blocked (%)', sqlerrm; end $$;
do $$ declare n int; begin
  select count(*) into n from driver_leads;
  if n > 0 then raise exception 'SECURITY FAIL: driver read % inbound lead(s)', n
    using errcode = 'triggered_action_exception'; end if;
  raise notice 'PASS: inbound leads hidden from a driver';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: blocked (%)', sqlerrm; end $$;

\echo '=== 4. the admin opens on queues that have work in them ==='
set test.uid = 'ad000000-0000-0000-0000-000000000001';
select verify_waiting, tickets_open, disputes_open, carriers_total,
       carriers_verified, drivers_total, credits_outstanding, leads_new
  from admin_overview();

\echo '=== 5. verify queue puts the support request first, with the SAFER number ==='
select usdot, legal_name, status, asked_for_help, census_phone from admin_verify_queue();

\echo '=== 6. marking verified needs a note (it is the evidence trail) ==='
do $$ begin
  perform admin_mark_verified('cc000000-0000-0000-0000-000000000002','   ');
  raise exception 'SECURITY FAIL: verified with no note'
    using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', sqlerrm; end $$;
select usdot, status from admin_mark_verified(
  'cc000000-0000-0000-0000-000000000002',
  'Called 555-555-0199 from SAFER, spoke to Dana (dispatch), confirmed they registered.');

\echo '=== 7. ...and closes the open verify_help ticket for that USDOT ==='
select kind, usdot, status from admin_tickets(null) where usdot = 777002;
select verify_waiting, tickets_open from admin_overview();

\echo '=== 8. disputes carry what was paid, so the call is informed ==='
select reason, carrier_name, paid_credits, carrier_credits from admin_disputes('open');

\echo '=== 9. approving a dispute returns the credits and writes the ledger ==='
select refunded, balance from admin_resolve_dispute(
  '22000000-0000-0000-0000-000000000001', true, 'Driver confirmed no contact. Refunded.');
select status, credits_refunded, resolution from admin_disputes(null);

\echo '=== 10. a dispute cannot be decided twice ==='
do $$ begin
  perform admin_resolve_dispute('22000000-0000-0000-0000-000000000001', true, 'again');
  raise exception 'SECURITY FAIL: refunded twice' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', sqlerrm; end $$;

\echo '=== 11. credit adjustments need a reason and cannot go below zero ==='
do $$ begin
  perform admin_adjust_credits('cc000000-0000-0000-0000-000000000001', 50, '');
  raise exception 'SECURITY FAIL: adjusted with no reason' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', sqlerrm; end $$;
do $$ begin
  perform admin_adjust_credits('cc000000-0000-0000-0000-000000000001', -99999, 'oops');
  raise exception 'SECURITY FAIL: balance driven negative' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', sqlerrm; end $$;
select balance from admin_adjust_credits(
  'cc000000-0000-0000-0000-000000000001', 20, 'Goodwill for the slow verification.');

\echo '=== 12. blocking needs a reason ==='
do $$ begin
  perform admin_set_blocked('cc000000-0000-0000-0000-000000000001', true, '');
  raise exception 'SECURITY FAIL: blocked with no reason' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', sqlerrm; end $$;
select admin_set_blocked('cc000000-0000-0000-0000-000000000001', true, 'Chargeback abuse.') as blocked;
select is_blocked, block_reason from admin_carriers('777001');
select admin_set_blocked('cc000000-0000-0000-0000-000000000001', false, null) as unblocked;

\echo '=== 13. the driver list carries no contact details ==='
select * from admin_drivers();

\echo '=== 14. carrier search finds by USDOT, and shows spend ==='
select usdot, legal_name, status, credits, spent_credits, unlocks, starter_claims
  from admin_carriers('777001');

\echo '=== 15. the audit log records who did what ==='
select action, target_type, actor_email from admin_audit(20);

\echo '=== 16. unlawful screening tags are refused at entry ==='
reset role;
do $$ begin
  insert into offers (company, tags) values ('Test Co', array['CDL-A','Men only']);
  raise exception 'SECURITY FAIL: "Men only" was saved' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', left(sqlerrm, 90); end $$;
do $$ begin
  insert into offers (company, tags) values ('Test Co', array['age: 25-60']);
  raise exception 'SECURITY FAIL: an age range was saved' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', left(sqlerrm, 90); end $$;
-- and on update, not only insert
insert into offers (id, company, tags) values
  ('ff000000-0000-0000-0000-000000000001','Clean Co', array['CDL-A','2+ yrs']);
do $$ begin
  update offers set tags = array['Young drivers only'] where company = 'Clean Co';
  raise exception 'SECURITY FAIL: an update slipped one in' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', left(sqlerrm, 90); end $$;

\echo '=== 17. lawful tags still save ==='
insert into offers (company, tags) values ('Fine Co', array['CDL-A','Hazmat','No-touch','2+ yrs']);
select company, tags from offers order by company;   -- superuser read, not the portal

\echo '=== 18. the overview counts offers that still carry a bad tag ==='
-- A row inserted before the trigger existed (as production has) is reported,
-- not silently tolerated.
alter table offers disable trigger offers_no_discriminatory_tags;
insert into offers (company, tags) values ('Legacy Co', array['Men only','age: 25-60']);
alter table offers enable trigger offers_no_discriminatory_tags;
do $$ begin
  update offers set is_published = false where company = 'Legacy Co';
  begin
    update offers set is_published = true where company = 'Legacy Co';
    raise exception 'SECURITY FAIL: republished with the tag' using errcode = 'triggered_action_exception';
  exception when raise_exception then raise notice 'PASS: a bad ad can be hidden, not republished'; end;
  alter table offers disable trigger offers_no_discriminatory_tags;
  update offers set is_published = true where company = 'Legacy Co';
  alter table offers enable trigger offers_no_discriminatory_tags;
end $$;
set role authenticated; set test.uid = 'ad000000-0000-0000-0000-000000000001';
select flagged_tags, offers_live from admin_overview();
