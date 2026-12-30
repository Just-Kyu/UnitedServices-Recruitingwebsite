\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

insert into app_secrets(key,value) values ('cdl_key','test-key-0123456789abcdef') on conflict do nothing;

insert into auth.users (id,email) values
  ('d0000000-0000-0000-0000-000000000001','driver-login@x.com'),
  ('ca000000-0000-0000-0000-000000000001','ops@premier.com');
insert into profiles (id,role) values
  ('d0000000-0000-0000-0000-000000000001','driver'),
  ('ca000000-0000-0000-0000-000000000001','carrier');
insert into carriers (id,usdot,legal_name,city,state,contact_phone,status,credits) values
  ('cc000000-0000-0000-0000-000000000001',777001,'PREMIER TRUCKING GROUP LLC',
   'Columbus','OH','614-555-0100','verified',200),
  ('cc000000-0000-0000-0000-000000000002',777002,'UNVERIFIED HAULERS',
   'Reno','NV',null,'unverified',0);
alter table carriers alter column terms_version set default '2026-12-28.2'; update carriers set terms_version = default;
insert into carrier_users (carrier_id,user_id,is_owner) values
  ('cc000000-0000-0000-0000-000000000001','ca000000-0000-0000-0000-000000000001',true);
insert into driver_profiles (id,user_id,full_name,email,phone,city,state,category,last_active_at)
values ('dd000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000001',
        'Marcus Webb','marcus@profile.com','214-555-0144','Dallas','TX','company_driver',
        now() - interval '3 days');

\echo '=== 1. a CDL request queues a driver email, delayed and quiet ==='
insert into cdl_requests (id,carrier_id,driver_id,status)
values ('11000000-0000-0000-0000-000000000001',
        'cc000000-0000-0000-0000-000000000001','dd000000-0000-0000-0000-000000000001','pending');
select kind, to_email, quiet_if_active,
       (send_after > now() + interval '8 minutes') as delayed,
       payload->>'carrier' as carrier, payload->>'verified' as verified
  from notifications where kind = 'cdl_requested';

\echo '=== 2. it uses the profile email, not the login email ==='
select to_email = 'marcus@profile.com' as uses_profile_email
  from notifications where kind = 'cdl_requested';

\echo '=== 3. nothing is claimed before it is due ==='
select count(*) as claimed_too_early from claim_notifications(10);

\echo '=== 4. once due, it is claimed exactly once ==='
update notifications set send_after = now() - interval '1 minute';
select kind, to_email from claim_notifications(10);
select count(*) as claimed_again from claim_notifications(10);
select status, attempts from notifications where kind = 'cdl_requested';

\echo '=== 5. a send failure is requeued with backoff, not lost ==='
select finish_notification(
  (select id from notifications where kind='cdl_requested'), false, 'resend timed out');
select status, attempts, (send_after > now()) as backed_off, last_error
  from notifications where kind = 'cdl_requested';

\echo '=== 6. after four tries it is marked failed and stops retrying ==='
do $$ declare v uuid; begin
  select id into v from notifications where kind='cdl_requested';
  for i in 1..4 loop
    update notifications set send_after = now() - interval '1 minute', status='queued' where id=v;
    perform claim_notifications(10);
    perform finish_notification(v, false, 'still broken');
  end loop;
end $$;
select status, attempts from notifications where kind = 'cdl_requested';

\echo '=== 7. THE RULE: a driver who came back to the site is not emailed ==='
delete from notifications;
insert into cdl_requests (id,carrier_id,driver_id,status)
values ('11000000-0000-0000-0000-000000000002',
        'cc000000-0000-0000-0000-000000000002','dd000000-0000-0000-0000-000000000001','pending');
update notifications set send_after = now() - interval '1 minute';
-- the driver opens the portal after the request landed
update driver_profiles set last_active_at = now()
 where id = 'dd000000-0000-0000-0000-000000000001';
select count(*) as claimed_while_active from claim_notifications(10);
select status, last_error from notifications where kind = 'cdl_requested';

\echo '=== 8. the unverified carrier is flagged to the driver in the payload ==='
select payload->>'carrier' as carrier, payload->>'verified' as verified
  from notifications where kind = 'cdl_requested';

\echo '=== 9. an answered request is dropped rather than delivered late ==='
update cdl_requests set status = 'declined' where status in ('pending','approved');
delete from notifications;
update driver_profiles set last_active_at = now() - interval '3 days'
 where id = 'dd000000-0000-0000-0000-000000000001';
insert into cdl_requests (id,carrier_id,driver_id,status)
values ('11000000-0000-0000-0000-000000000003',
        'cc000000-0000-0000-0000-000000000001','dd000000-0000-0000-0000-000000000001','pending');
update notifications set send_after = now() - interval '1 minute' where kind='cdl_requested';
update cdl_requests set status = 'approved'
 where id = '11000000-0000-0000-0000-000000000003';
select count(*) as stale_request_mail from claim_notifications(10) where kind='cdl_requested';
select status, last_error from notifications where kind = 'cdl_requested';

\echo '=== 10. ...and answering notifies the carrier instead ==='
select kind, to_email, payload->>'status' as decision
  from notifications where kind like 'cdl_appr%' or kind like 'cdl_decl%';

\echo '=== 11. an unlock tells the driver, and asks the carrier the 48h question ==='
delete from notifications;
insert into contact_unlocks (id,carrier_id,driver_id,credits_spent,category,status)
values ('22000000-0000-0000-0000-000000000001','cc000000-0000-0000-0000-000000000001',
        'dd000000-0000-0000-0000-000000000001',60,'company_driver','active');
select kind, to_email,
       (send_after <= now() + interval '1 minute') as immediate,
       payload->>'carrier_phone' as carrier_phone
  from notifications order by kind;

\echo '=== 12. the reminder is queued as the deadline approaches ==='
select queue_contact_reminders() as queued_now;   -- due in 48h, so none yet
update contact_unlocks set prompt_due_at = now() + interval '4 hours'
 where id = '22000000-0000-0000-0000-000000000001';
select queue_contact_reminders() as queued_near_deadline;
select count(*) as reminder_rows from notifications where kind = 'contact_prompt_last';
select queue_contact_reminders() as queued_twice;   -- must be 0, not 1
select count(*) as still_one from notifications where kind = 'contact_prompt_last';

\echo '=== 13. once the carrier confirms, both prompts are dropped unsent ==='
update notifications set send_after = now() - interval '1 minute';
update contact_unlocks set contact_confirmed_at = now()
 where id = '22000000-0000-0000-0000-000000000001';
select kind from claim_notifications(10) order by kind;
select kind, status, last_error from notifications
 where kind like 'contact_prompt%' order by kind;

\echo '=== 14. the driver notice still goes out -- it is about their own data ==='
select kind, status from notifications where kind = 'contact_unlocked';

\echo '=== 15. a driver who switched alerts off gets none ==='
update cdl_requests set status = 'declined' where status in ('pending','approved');
delete from notifications;
update driver_profiles set email_alerts = false
 where id = 'dd000000-0000-0000-0000-000000000001';
insert into cdl_requests (id,carrier_id,driver_id,status)
values ('11000000-0000-0000-0000-000000000004',
        'cc000000-0000-0000-0000-000000000001','dd000000-0000-0000-0000-000000000001','pending');
select count(*) as mails_for_opted_out_driver from notifications where kind='cdl_requested';
update driver_profiles set email_alerts = true
 where id = 'dd000000-0000-0000-0000-000000000001';

\echo '=== 16. the same event cannot queue two emails ==='
delete from notifications;
select notify_enqueue('cdl_requested','d0000000-0000-0000-0000-000000000001','a@b.com',
       '11000000-0000-0000-0000-000000000009','{}'::jsonb,'0 minutes',false);
select notify_enqueue('cdl_requested','d0000000-0000-0000-0000-000000000001','a@b.com',
       '11000000-0000-0000-0000-000000000009','{}'::jsonb,'0 minutes',false);
select count(*) as rows_for_one_event from notifications
 where ref_id = '11000000-0000-0000-0000-000000000009';

\echo '=== 17. a worker that died mid-send does not strand the mail ==='
delete from notifications;
insert into notifications (kind,recipient,to_email,ref_id,status,created_at)
values ('cdl_requested','d0000000-0000-0000-0000-000000000001','a@b.com',
        '11000000-0000-0000-0000-00000000000a','sending', now() - interval '30 minutes');
select requeue_stuck_notifications() as put_back;
select status from notifications where ref_id = '11000000-0000-0000-0000-00000000000a';

\echo '=== 18. the browser can reach none of this ==='
set role authenticated; set test.uid = 'd0000000-0000-0000-0000-000000000001';
do $$ begin
  perform claim_notifications(10);
  raise exception 'SECURITY FAIL: a driver drained the outbox'
    using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when insufficient_privilege then raise notice 'PASS: claim_notifications denied';
          when others then raise notice 'PASS: blocked (%)', sqlerrm; end $$;
do $$ begin
  perform notify_enqueue('x', null, 'attacker@evil.com', null, '{}'::jsonb, '0 minutes', false);
  raise exception 'SECURITY FAIL: a driver queued their own email'
    using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when insufficient_privilege then raise notice 'PASS: notify_enqueue denied';
          when others then raise notice 'PASS: blocked (%)', sqlerrm; end $$;
do $$ declare n int; begin
  select count(*) into n from notifications;
  raise exception 'SECURITY FAIL: a driver read % row(s) of the outbox', n
    using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when insufficient_privilege then raise notice 'PASS: outbox table denied';
          when others then raise notice 'PASS: blocked (%)', sqlerrm; end $$;

\echo '=== 19. settings: an address is only used once its owner confirms it ==='
do $$ begin
  perform issue_alert_code('d0000000-0000-0000-0000-000000000001', 'victim@evil.com');
  raise exception 'SECURITY FAIL: a driver minted their own code' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when insufficient_privilege then raise notice 'PASS: issue_alert_code denied'; end $$;
do $$ begin
  insert into account_settings (user_id, alert_email) values (auth.uid(), 'victim@evil.com');
  raise exception 'SECURITY FAIL: alert address set without a code' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when insufficient_privilege then raise notice 'PASS: account_settings denied'; end $$;
reset role;
delete from notifications;
create temp table c as select issue_alert_code('d0000000-0000-0000-0000-000000000001', '  New@Mail.com ') as code;
grant select on c to authenticated;
set role authenticated; set test.uid = 'd0000000-0000-0000-0000-000000000001';
do $$ declare v text; begin
  select code into v from c;
  if confirm_alert_email(case when v = '123456' then '654321' else '123456' end) then raise exception 'FAIL: wrong code accepted'; end if;
  if (select sends_to from my_settings()) <> 'marcus@profile.com' then raise exception 'FAIL: address moved before it was confirmed'; end if;
  if not confirm_alert_email(v) then raise exception 'FAIL: right code refused'; end if;
  if (select sends_to from my_settings()) <> 'new@mail.com' then raise exception 'FAIL: address not used'; end if;
  raise notice 'PASS: moved by the right code only';
end $$;
do $$ begin
  perform confirm_alert_email((select code from c));
  raise exception 'FAIL: a code worked twice' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: a code works once (%)', sqlerrm; end $$;
reset role;
do $$ begin
  perform notify_enqueue('x', 'd0000000-0000-0000-0000-000000000001', 'marcus@profile.com', null, null);
  if (select to_email from notifications where kind = 'x') <> 'new@mail.com' then raise exception 'FAIL: mail went to the old address'; end if;
  raise notice 'PASS: alerts go to the connected address';
end $$;

\echo '=== 20. five wrong guesses burn a code, and three codes an hour is the limit ==='
do $$ declare v text; ok boolean; begin
  v := issue_alert_code('d0000000-0000-0000-0000-000000000001', 'other@mail.com');
  for i in 1..5 loop perform confirm_alert_email('nope'); end loop;
  begin ok := confirm_alert_email(v); exception when others then ok := false; end;
  if ok then raise exception 'FAIL: guessing is not limited'; end if;
  perform issue_alert_code('d0000000-0000-0000-0000-000000000001', 'other@mail.com');
  begin perform issue_alert_code('d0000000-0000-0000-0000-000000000001', 'other@mail.com'); ok := true;
  exception when others then ok := false; end;
  if ok then raise exception 'FAIL: a fourth code within the hour'; end if;
  raise notice 'PASS: guesses and codes are limited';
end $$;

\echo '=== 21. a carrier who switched answers off gets none, but is still asked about contact ==='
delete from notifications;
set role authenticated; set test.uid = 'ca000000-0000-0000-0000-000000000001';
select set_email_alerts(false);
reset role;
update cdl_requests set status = 'declined' where status in ('pending', 'approved');
insert into cdl_requests (id, carrier_id, driver_id, status) values ('11000000-0000-0000-0000-00000000000b',
  'cc000000-0000-0000-0000-000000000001', 'dd000000-0000-0000-0000-000000000001', 'pending');
update cdl_requests set status = 'approved' where id = '11000000-0000-0000-0000-00000000000b';
delete from contact_unlocks;
insert into contact_unlocks (carrier_id, driver_id, credits_spent, category, status) values
  ('cc000000-0000-0000-0000-000000000001', 'dd000000-0000-0000-0000-000000000001', 60, 'company_driver', 'active');
do $$ begin
  if exists (select 1 from notifications where kind like 'cdl_approved%') then raise exception 'FAIL: answer emailed anyway'; end if;
  if not exists (select 1 from notifications where kind = 'contact_prompt') then raise exception 'FAIL: the 48-hour question was lost'; end if;
  raise notice 'PASS: only the optional email stops';
end $$;
