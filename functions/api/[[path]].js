/* Cloudflare Pages runs this for every request under /api/. The rest of the
 * site stays static and never touches it. The code itself is in worker/.
 *
 * These four are public: the anon key is the same one every browser already
 * gets from public/js/config.js. Anything set in the Pages dashboard wins over
 * them, and the real secrets live only there. */
import { api } from '../../worker/index.js';

const PUBLIC = {
  SUPABASE_URL: 'https://murjqizyaphgizgbkhlm.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im11cmpxaXp5YXBoZ2l6Z2JraGxtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODIzMTAxNzgsImV4cCI6MjA5Nzg4NjE3OH0.a7E1T5xgTx5dPg3VqIMotdOPIdF4A-w1CxzkLM3y1Ow',
  MAIL_FROM: 'United Services <verify@us-unitedservices.com>',
  SITE_URL: 'https://us-unitedservices.com'
};

export const onRequest = ({ request, env }) => api(request, { ...PUBLIC, ...env });
