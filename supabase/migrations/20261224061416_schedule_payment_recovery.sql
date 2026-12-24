-- Vercel Hobby supports daily cron only. Use the Web database scheduler
-- for the five-minute recovery worker. The credential lives in Vault.
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

select cron.schedule(
  'ndjc-payment-recovery',
  '*/5 * * * *',
  $job$
    select net.http_get(
      url := 'https://www.thinkitdoneapp.com/api/stripe/compensate',
      headers := jsonb_build_object(
        'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets
          where name = 'ndjc_payment_worker_secret' limit 1)
      ),
      timeout_milliseconds := 60000
    )
    where exists (select 1 from vault.decrypted_secrets
      where name = 'ndjc_payment_worker_secret');
  $job$
);
