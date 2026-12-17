// "📊 รวม" tab on the Ads page: spend and results of every ad channel side by
// side. Spend / impressions / clicks come from each platform (Facebook =
// /api/ad-insights, Google + GPT = /api/search-ads); what visitors did on the
// website comes from the site's own tracking (/api/ad-utm-visits), the same
// numbers the per-channel tabs show.
(function () {
  const body = document.querySelector('[data-ov-body]');
  if (!body) return;

  const CHANNELS = [
    { id: 'facebook', label: '📘 Facebook' },
    { id: 'google', label: '🔎 Google Ads' },
    { id: 'chatgpt', label: '💬 GPT search' },
  ];
  // Free channels: no ad spend, found the site by themselves (lib/organicVisits.js).
  const FREE = [
    { id: 'google-seo', label: '🌐 Google Search (SEO)', note: 'ค้นเจอเว็บเองใน Google · เว็บติดอันดับอยู่แล้ว' },
    { id: 'gemini', label: '✨ Gemini (AI แนะนำ)', note: 'Gemini ส่งลิงก์เว็บเราให้ · AI แนะนำอยู่แล้ว' },
    { id: 'ai-other', label: '🤖 AI อื่น', note: 'ChatGPT / Copilot / Perplexity / Claude แนะนำเว็บเราเอง (ไม่ใช่แอด GPT)' },
    { id: 'search-other', label: '🔍 Search อื่น', note: 'Bing / Yahoo / DuckDuckGo ฯลฯ ค้นเจอเว็บเอง' },
    { id: 'social', label: '📱 โพสต์โซเชียล', note: 'กดลิงก์จากโพสต์ปกติ Facebook / IG / YouTube / TikTok / LINE (ไม่ใช่แอด)' },
    { id: 'referral', label: '🔗 เว็บอื่นลิงก์มา', note: 'เว็บตัวแทน / เว็บอื่นที่มีลิงก์มาเว็บเรา' },
    { id: 'direct', label: '⌨️ เข้าเว็บตรง', note: 'พิมพ์ชื่อเว็บเอง / บุ๊กมาร์ก / กดลิงก์ในแชท LINE · ไม่รู้ที่มา' },
  ];
  let range = 'today';
  let request = 0;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => Math.round(n || 0).toLocaleString('th-TH');
  const baht = (n) => `฿${(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const per = (spend, n) => (n && spend ? baht(spend / n) : '–');
  const bkkDay = (offset = 0) => new Date(Date.now() + 7 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
  const startOf = (day) => new Date(`${day}T00:00:00+07:00`);

  // [firstDay, lastDay] as Bangkok YYYY-MM-DD, plus since/until instants.
  function bounds() {
    const today = bkkDay();
    const month = today.slice(0, 7);
    let from; let to = today;
    if (range === 'today') from = today;
    else if (range === 'yesterday') { from = bkkDay(-1); to = from; }
    else if (range === 'last7') from = bkkDay(-6);
    else if (range === 'thisMonth') from = `${month}-01`;
    else if (range === 'lastMonth') {
      const d = new Date(`${month}-01T00:00:00Z`);
      d.setUTCMonth(d.getUTCMonth() - 1);
      from = d.toISOString().slice(0, 10);
      to = new Date(startOf(`${month}-01`).getTime() - 86400000 + 7 * 3600000).toISOString().slice(0, 10);
    } else from = bkkDay(-365);
    const until = to === today ? new Date() : new Date(startOf(to).getTime() + 86400000 - 1);
    return { from, to, since: startOf(from), until };
  }

  const empty = () => ({ spend: 0, impressions: 0, clicks: 0, visitors: 0, dealer: 0, quoteOpen: 0, quoteSent: 0, callCompany: 0, callDealer: 0, line: 0 });

  async function getJson(url) {
    const res = await fetch(url);
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || res.status);
    return json;
  }

  async function load() {
    const id = ++request;
    const b = bounds();
    body.innerHTML = '<p class="key-messages-hint">กำลังโหลด…</p>';
    const q = (extra) => new URLSearchParams({ since: b.since.toISOString(), until: b.until.toISOString(), ...extra });
    try {
      const [fb, search, paid, google, organic] = await Promise.all([
        getJson('/api/ad-insights'),
        getJson('/api/search-ads'),
        getJson(`/api/ad-utm-visits?${q({})}`), // every utm_medium=paid visit (Facebook, IG, GPT)
        getJson(`/api/ad-utm-visits?${q({ source: 'google' })}`), // Google tags its clicks utm_medium=cpc
        getJson(`/api/organic-visits?${q({})}`),
      ]);
      if (id !== request) return;
      const t = Object.fromEntries([...CHANNELS, ...FREE].map((c) => [c.id, empty()]));
      const inDays = (day) => day >= b.from && day <= b.to;

      for (const e of fb.entries || []) {
        if (!inDays(String(e.date).slice(0, 10))) continue;
        t.facebook.spend += e.spend; t.facebook.impressions += e.impressions; t.facebook.clicks += e.clicks;
      }
      for (const r of search.rows || []) {
        if (!t[r.platform] || !inDays(r.date)) continue;
        t[r.platform].spend += r.spend; t[r.platform].impressions += r.impressions; t[r.platform].clicks += r.clicks;
      }
      const addVisits = (ch, r) => {
        const x = t[ch];
        x.visitors += r.sessions; x.dealer += r.ctaClicked || 0; x.quoteOpen += r.quoteClicked || 0; x.quoteSent += r.quoteSent || 0;
        x.callCompany += r.callCompany || 0; x.callDealer += r.callDealer || 0; x.line += r.lineClicked || 0;
      };
      for (const r of paid.utmCampaigns || []) addVisits(r.source === 'chatgpt' ? 'chatgpt' : r.source === 'google' ? 'google' : 'facebook', r);
      for (const r of google.utmCampaigns || []) if (r.medium !== 'paid') addVisits('google', r);
      for (const r of organic.channels || []) if (t[r.channel]) addVisits(r.channel, r);

      render(t, b);
    } catch (e) {
      if (id === request) body.innerHTML = `<p class="key-messages-hint">โหลดข้อมูลไม่สำเร็จ: ${esc(e.message)}</p>`;
    }
  }

  function render(t, b) {
    const total = empty();
    for (const c of CHANNELS) for (const k of Object.keys(total)) total[k] += t[c.id][k];
    const contacts = (x) => x.quoteSent + x.callCompany + x.callDealer + x.line;
    const all = empty();
    for (const c of [...CHANNELS, ...FREE]) for (const k of Object.keys(all)) all[k] += t[c.id][k];
    const free = empty();
    for (const c of FREE) for (const k of Object.keys(free)) free[k] += t[c.id][k];

    const tile = (label, value, sub) => `<div class="ads-stat-tile"><p class="ads-stat-label">${esc(label)}</p><p class="ads-stat-value">${value}</p>${sub ? `<p class="ads-stat-sub">${sub}</p>` : ''}</div>`;
    let html = `<p class="key-messages-hint">ช่วง ${esc(b.from === b.to ? b.from : `${b.from} ถึง ${b.to}`)} (เวลาไทย)</p>`;
    html += '<div class="ads-stat-grid">';
    html += tile('ค่าโฆษณารวม', baht(total.spend), CHANNELS.map((c) => `${c.label.split(' ')[0]} ${baht(t[c.id].spend)}`).join(' · '));
    html += tile('คนเข้าเว็บจากแอด', num(total.visitors), `คลิกแอด ${num(total.clicks)}`);
    html += tile('✅ ⚡ขอราคาสำเร็จ', num(total.quoteSent), `ต้นทุนต่อคน ${per(total.spend, total.quoteSent)}`);
    html += tile('ลูกค้าติดต่อจากแอด', num(contacts(total)), `ขอราคาสำเร็จ + โทร + LINE · ต้นทุนต่อคน ${per(total.spend, contacts(total))}`);
    html += tile('ลูกค้าติดต่อจากช่องทางฟรี', num(contacts(free)), `ทุกช่องทางที่ไม่ได้จ่ายค่าแอด · ขอราคาสำเร็จ ${num(free.quoteSent)} · เข้าเว็บ ${num(free.visitors)} คน`);
    html += '</div>';

    const row = (label, x, cls = '') => `<tr class="${cls}"><td>${label}</td>
      <td class="sa-r">${baht(x.spend)}</td><td class="sa-r">${num(x.impressions)}</td><td class="sa-r">${num(x.clicks)}</td>
      <td class="sa-r">${x.impressions ? `${(x.clicks / x.impressions * 100).toFixed(2)}%` : '–'}</td><td class="sa-r">${per(x.spend, x.clicks)}</td>
      <td class="sa-r">${num(x.visitors)}</td><td class="sa-r">${per(x.spend, x.visitors)}</td>
      <td class="sa-r">${num(x.dealer)}</td><td class="sa-r">${num(x.quoteOpen)}</td><td class="sa-r"><strong>${num(x.quoteSent)}</strong></td>
      <td class="sa-r">${num(x.callCompany + x.callDealer)}</td><td class="sa-r">${num(x.line)}</td>
      <td class="sa-r"><strong>${num(contacts(x))}</strong></td><td class="sa-r">${per(x.spend, x.quoteSent)}</td><td class="sa-r">${per(x.spend, contacts(x))}</td></tr>`;
    html += `<div class="ads-table-wrap"><table class="ads-table sa-table ov-table"><thead><tr>
      <th>ช่องทาง</th><th class="sa-r">ค่าโฆษณา</th><th class="sa-r">คนเห็นแอด</th><th class="sa-r">คลิก</th><th class="sa-r">CTR</th><th class="sa-r">ต่อคลิก</th>
      <th class="sa-r">คนเข้าเว็บ</th><th class="sa-r">ต่อคนเข้าเว็บ</th>
      <th class="sa-r" title="จำนวนคนที่กดปุ่มหาตัวแทน">กดหาตัวแทน</th><th class="sa-r" title="กดปุ่ม ขอราคา ด่วน! แล้วฟอร์มเด้งขึ้น — นับทุกคนที่เปิดฟอร์ม ไม่ว่าจะส่งหรือไม่ (คนที่ส่งสำเร็จดูช่อง ✅ ส่งฟอร์ม)">กด ⚡ปุ่มขอราคาด่วน</th>
      <th class="sa-r" title="กรอกฟอร์มขอราคาด่วนแล้วส่งสำเร็จ">✅ ⚡ขอราคาสำเร็จ</th><th class="sa-r" title="โทรเข้าบริษัท + โทรหาตัวแทน">โทร</th><th class="sa-r">LINE</th>
      <th class="sa-r" title="ขอราคาสำเร็จ + โทร + LINE">ติดต่อรวม</th><th class="sa-r">ต้นทุนต่อขอราคาสำเร็จ</th><th class="sa-r">ต้นทุนต่อคนติดต่อ</th>
    </tr></thead><tbody>
      ${CHANNELS.map((c) => row(c.label, t[c.id])).join('')}
      ${row('<strong>รวมแอด</strong>', total, 'ov-total')}
      <tr class="ov-group"><td colspan="16">ช่องทางฟรี (ไม่ได้จ่ายค่าแอด)</td></tr>
      ${FREE.map((c) => row(`${c.label}<br><span class="ov-note">${esc(c.note)}</span>`, t[c.id])).join('')}
      ${row('<strong>รวมทั้งหมด (แอด + ฟรี)</strong>', all, 'ov-total')}
    </tbody></table></div>`;
    html += '<p class="key-messages-hint">ค่าโฆษณา คนเห็นแอด และคลิก มาจากแต่ละแพลตฟอร์ม ส่วนคนเข้าเว็บ ส่งฟอร์ม โทร และ LINE นับจากระบบของเว็บเอง (ลิงก์แอดที่ติด utm) — ช่องทางฟรีนับคนที่เข้าเว็บโดยไม่มีแท็กแอด แยกตามเว็บที่ส่งมา (google.com = Google Search, gemini.google.com = Gemini, bing.com = Search อื่น, facebook.com/l.facebook.com = โพสต์โซเชียล, ไม่มีที่มา = เข้าเว็บตรง) ลูกค้าที่ไปทัก LINE เองโดยไม่กดปุ่มบนเว็บจะไม่ถูกนับ · "กดโทร / LINE" คือกดปุ่ม ไม่ได้แปลว่าคุยกันแล้ว · ค่าโฆษณา GPT ของวันล่าสุดอาจยังเป็น ฿0 จนกว่า OpenAI จะอัปเดต</p>';
    body.innerHTML = html;
  }

  const group = document.querySelector('[data-ov-range-group]');
  group?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ov-range]');
    if (!btn) return;
    range = btn.dataset.ovRange;
    group.querySelectorAll('[data-ov-range]').forEach((x) => x.classList.toggle('active', x === btn));
    load();
  });
  document.querySelector('[data-ov-refresh]')?.addEventListener('click', load);

  load();
})();
