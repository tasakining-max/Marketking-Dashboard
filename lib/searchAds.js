// Google Ads + ChatGPT (OpenAI Ads) results for the Ads page.
//
// Daily rows per ad group are pulled on this Mac (Google uses the same ADC
// login as the google-ads MCP; ChatGPT uses OPENAI_ADS_API_KEY from .env) and
// kept as JSON in an AgentSetting row, so no schema change is needed and the
// server copy, which shares the database, shows the same numbers.
import fs from 'fs';
import os from 'os';
import path from 'path';

const STORE_KEY = '__search_ads_daily';
const ADC_PATH = process.env.GOOGLE_APPLICATION_CREDENTIALS
  || path.join(os.homedir(), '.config', 'gcloud', 'application_default_credentials.json');
const GOOGLE_CUSTOMER_ID = (process.env.GOOGLE_ADS_CUSTOMER_ID || '9304023217').replace(/\D/g, '');
const GOOGLE_PROJECT = process.env.GOOGLE_CLOUD_PROJECT || 'tasaki-ads';
const GOOGLE_API = 'https://googleads.googleapis.com/v26';
const OPENAI_ADS_API = 'https://api.ads.openai.com/v1';
const LOOKBACK_DAYS = 90;
const SYNC_EVERY_MS = 60 * 60 * 1000;

// Conversion action names in Google Ads → which tile they count toward.
// Set up 2026-12-15 (lib/googleAds.ts in tasaki-web fires them).
const QUOTE_ACTIONS = ['ขอราคาด่วน'];
const CONTACT_ACTIONS = ['กดติดต่อ'];

const bangkokDay = (offsetDays = 0) => new Date(Date.now() + (7 * 3600000) + offsetDays * 86400000).toISOString().slice(0, 10);

export const googleConfigured = () => fs.existsSync(ADC_PATH);
export const chatgptConfigured = () => Boolean(process.env.OPENAI_ADS_API_KEY);

async function readStore(prisma) {
  const row = await prisma.agentSetting.findUnique({ where: { agent: STORE_KEY } });
  try { return row ? JSON.parse(row.rules) : {}; } catch { return {}; }
}
const writeStore = (prisma, value) => prisma.agentSetting.upsert({
  where: { agent: STORE_KEY },
  create: { agent: STORE_KEY, rules: JSON.stringify(value) },
  update: { rules: JSON.stringify(value) },
});

// ---------- Google Ads ----------

async function googleToken() {
  const adc = JSON.parse(fs.readFileSync(ADC_PATH, 'utf8'));
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: adc.client_id, client_secret: adc.client_secret, refresh_token: adc.refresh_token, grant_type: 'refresh_token' }),
  });
  const body = await res.json();
  if (!body.access_token) throw new Error(`Google login failed: ${body.error_description || body.error || res.status}`);
  return { token: body.access_token, project: adc.quota_project_id || GOOGLE_PROJECT };
}

async function gaql(auth, query) {
  const rows = [];
  let pageToken;
  do {
    const res = await fetch(`${GOOGLE_API}/customers/${GOOGLE_CUSTOMER_ID}/googleAds:search`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${auth.token}`, 'x-goog-user-project': auth.project, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, ...(pageToken ? { pageToken } : {}) }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(`Google Ads ${res.status}: ${body.error?.message || JSON.stringify(body).slice(0, 200)}`);
    rows.push(...(body.results || []));
    pageToken = body.nextPageToken;
  } while (pageToken);
  return rows;
}

async function syncGoogle() {
  const auth = await googleToken();
  const since = bangkokDay(-LOOKBACK_DAYS);
  const until = bangkokDay(0);
  const range = `segments.date BETWEEN '${since}' AND '${until}'`;
  const base = await gaql(auth, `SELECT segments.date, campaign.id, campaign.name, ad_group.id, ad_group.name, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM ad_group WHERE ${range}`);
  const conv = await gaql(auth, `SELECT segments.date, ad_group.id, segments.conversion_action_name, metrics.conversions FROM ad_group WHERE ${range} AND metrics.conversions > 0`);
  const terms = await gaql(auth, `SELECT search_term_view.search_term, ad_group.name, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions FROM search_term_view WHERE segments.date BETWEEN '${bangkokDay(-30)}' AND '${until}' AND metrics.impressions > 0`);

  const key = (date, adGroupId) => `${date}|${adGroupId}`;
  const byKey = new Map();
  for (const r of base) {
    const imp = Number(r.metrics?.impressions || 0);
    const cost = Number(r.metrics?.costMicros || 0) / 1e6;
    if (!imp && !cost) continue;
    byKey.set(key(r.segments.date, r.adGroup.id), {
      platform: 'google', date: r.segments.date,
      campaignId: String(r.campaign.id), campaignName: r.campaign.name,
      adGroupId: String(r.adGroup.id), adGroupName: r.adGroup.name,
      spend: cost, impressions: imp, clicks: Number(r.metrics?.clicks || 0),
      conversions: Number(r.metrics?.conversions || 0), quotes: 0, contacts: 0, currency: 'THB',
    });
  }
  for (const r of conv) {
    const row = byKey.get(key(r.segments.date, r.adGroup.id));
    if (!row) continue;
    const n = Number(r.metrics?.conversions || 0);
    const name = r.segments.conversionActionName || '';
    if (QUOTE_ACTIONS.includes(name)) row.quotes += n;
    else if (CONTACT_ACTIONS.includes(name)) row.contacts += n;
  }
  const termAgg = new Map();
  for (const r of terms) {
    const t = r.searchTermView?.searchTerm || '';
    const cur = termAgg.get(t) || { term: t, adGroupName: r.adGroup?.name || '', impressions: 0, clicks: 0, spend: 0, conversions: 0 };
    cur.impressions += Number(r.metrics?.impressions || 0);
    cur.clicks += Number(r.metrics?.clicks || 0);
    cur.spend += Number(r.metrics?.costMicros || 0) / 1e6;
    cur.conversions += Number(r.metrics?.conversions || 0);
    termAgg.set(t, cur);
  }
  const searchTerms = [...termAgg.values()].sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, 50);
  return { rows: [...byKey.values()], since, searchTerms };
}

// ---------- ChatGPT (OpenAI Ads API) ----------

async function openaiAds(pathAndQuery) {
  const res = await fetch(`${OPENAI_ADS_API}${pathAndQuery}`, { headers: { Authorization: `Bearer ${process.env.OPENAI_ADS_API_KEY}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`ChatGPT Ads ${res.status}: ${body.error?.message || JSON.stringify(body).slice(0, 200)}`);
  return body;
}

async function syncChatgpt() {
  const account = await openaiAds('/ad_account');
  const since = bangkokDay(-LOOKBACK_DAYS);
  const until = bangkokDay(0);
  const timeRange = JSON.stringify({ type: 'date_range', since, until, timezone: 'Asia/Bangkok' });
  const fields = ['campaign_id', 'campaign_name', 'ad_group_id', 'ad_group_name', 'readable_time', 'impressions', 'clicks', 'spend', 'conversions'];
  const qs = new URLSearchParams({ aggregation_level: 'ad_group', time_granularity: 'daily', limit: '500' });
  qs.append('time_ranges[]', timeRange);
  for (const f of fields) qs.append('fields[]', f);
  const rows = [];
  let after = null;
  for (let page = 0; page < 50; page++) {
    const q = new URLSearchParams(qs);
    if (after) q.set('after', after);
    const body = await openaiAds(`/ad_account/insights?${q}`);
    for (const r of body.data || []) {
      const imp = Number(r.impressions || 0);
      const spend = Number(r.spend || 0);
      if (!imp && !spend) continue;
      rows.push({
        platform: 'chatgpt', date: r.readable_time || new Date(Number(r.start_time) * 1000 + 7 * 3600000).toISOString().slice(0, 10),
        campaignId: String(r.campaign_id || ''), campaignName: r.campaign_name || '',
        adGroupId: String(r.ad_group_id || r.campaign_id || ''), adGroupName: r.ad_group_name || r.campaign_name || '',
        spend, impressions: imp, clicks: Number(r.clicks || 0),
        conversions: Number(r.conversions || 0), quotes: 0, contacts: 0, currency: account.currency_code || '',
      });
    }
    if (!body.has_more || !body.last_id || body.last_id === after) break;
    after = body.last_id;
  }
  return { rows, since, accountName: account.name || '', currency: account.currency_code || '' };
}

// ---------- sync + routes ----------

let syncing = null;

export async function syncSearchAds(prisma) {
  if (syncing) return syncing;
  syncing = (async () => {
    const store = await readStore(prisma);
    const out = { ...store, errors: {} };
    const merge = (platform, result) => {
      const kept = (out.rows || []).filter((r) => r.platform !== platform || r.date < result.since);
      out.rows = [...kept, ...result.rows].sort((a, b) => (a.date < b.date ? 1 : -1));
      out.syncedAt = { ...(out.syncedAt || {}), [platform]: new Date().toISOString() };
    };
    if (googleConfigured()) {
      try { const g = await syncGoogle(); merge('google', g); out.searchTerms = g.searchTerms; }
      catch (e) { out.errors.google = e.message; }
    }
    if (chatgptConfigured()) {
      try { const c = await syncChatgpt(); merge('chatgpt', c); out.chatgptAccount = { name: c.accountName, currency: c.currency }; }
      catch (e) { out.errors.chatgpt = e.message; }
    }
    await writeStore(prisma, out);
    return out;
  })().finally(() => { syncing = null; });
  return syncing;
}

export function registerSearchAds(app, { prisma }) {
  app.get('/api/search-ads', async (req, res) => {
    try {
      const store = await readStore(prisma);
      res.json({
        rows: store.rows || [],
        searchTerms: store.searchTerms || [],
        syncedAt: store.syncedAt || {},
        errors: store.errors || {},
        chatgptAccount: store.chatgptAccount || null,
        canSync: { google: googleConfigured(), chatgpt: chatgptConfigured() },
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/search-ads/sync', async (req, res) => {
    if (!googleConfigured() && !chatgptConfigured()) return res.status(409).json({ error: 'ดึงข้อมูลได้เฉพาะบนเครื่อง Mac ของฝ่ายการตลาด' });
    try { const out = await syncSearchAds(prisma); res.json({ ok: true, errors: out.errors, syncedAt: out.syncedAt }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Hourly on the Mac only (the server copy has no Google login or ChatGPT key).
  if (googleConfigured() || chatgptConfigured()) {
    const run = () => syncSearchAds(prisma).catch((e) => console.error('[search-ads] sync failed:', e.message));
    setTimeout(run, 30 * 1000);
    setInterval(run, SYNC_EVERY_MS);
  }
}
