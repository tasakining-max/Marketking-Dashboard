// Free (non-ad) visitors for the Ads page's 📊 รวม tab: people who found the
// website through Google Search (SEO) or were sent by Gemini (Google's AI),
// and what they did there. A visit counts only when none of its pageviews
// carry a utm tag (tagged visits are ads, shown in their own rows); the
// channel is the referrer of the visit's first pageview.
//
// pool = server.js's tasakiWebPool (session timezone UTC, Date params sent as
// UTC wall time), so since/until can be passed as Dates.

const CHANNEL_SQL = `CASE
    WHEN e.ref ~* '^https?://gemini\\.google\\.' OR e.src ILIKE 'gemini%' THEN 'gemini'
    WHEN e.ref ~* '^https?://(www\\.)?google\\.[a-z.]+/?' THEN 'google-seo'
  END`;

export async function organicVisits(pool, since, until) {
  const { rows } = await pool.query(`
    WITH s AS (
      SELECT "sessionId",
        (array_agg(referrer ORDER BY "createdAt"))[1] AS ref,
        max("utmSource") FILTER (WHERE "utmSource" ILIKE 'gemini%') AS src,
        bool_or(coalesce("utmSource", '') <> '' AND "utmSource" NOT ILIKE 'gemini%') AS tagged,
        bool_or("dealerCtaClicked") AS dealer
      FROM "PageView"
      WHERE "createdAt" >= $1 AND "createdAt" <= $2
      GROUP BY "sessionId"
    ),
    e AS (SELECT * FROM s WHERE NOT tagged),
    c AS (SELECT "sessionId", ${CHANNEL_SQL} AS channel, dealer FROM e),
    k AS (
      SELECT "sessionId",
        bool_or(label IN ('quote-open', 'quote-sent')) AS quote_open,
        bool_or(label = 'quote-sent') AS quote_sent,
        bool_or(label = 'FloatingContact:Phone') AS call_company,
        bool_or(label LIKE 'DealerContact:phone:%') AS call_dealer,
        bool_or(label = 'FloatingContact:LINE') AS line
      FROM "ClickEvent" WHERE "sessionId" IN (SELECT "sessionId" FROM c WHERE channel IS NOT NULL) AND "createdAt" >= $1
      GROUP BY "sessionId"
    )
    SELECT c.channel,
      count(*)::int AS sessions,
      count(*) FILTER (WHERE c.dealer)::int AS "ctaClicked",
      count(*) FILTER (WHERE k.quote_open)::int AS "quoteClicked",
      count(*) FILTER (WHERE k.quote_sent)::int AS "quoteSent",
      count(*) FILTER (WHERE k.call_company)::int AS "callCompany",
      count(*) FILTER (WHERE k.call_dealer)::int AS "callDealer",
      count(*) FILTER (WHERE k.line)::int AS "lineClicked"
    FROM c LEFT JOIN k USING ("sessionId")
    WHERE c.channel IS NOT NULL
    GROUP BY c.channel
  `, [since, until]);
  return rows;
}

export function registerOrganicVisits(app, { pool }) {
  app.get('/api/organic-visits', async (req, res) => {
    const since = new Date(String(req.query.since || ''));
    const until = new Date(String(req.query.until || ''));
    if (isNaN(since) || isNaN(until)) return res.status(400).json({ error: 'since and until are required' });
    try {
      res.json({ channels: await organicVisits(pool, since, until) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}
