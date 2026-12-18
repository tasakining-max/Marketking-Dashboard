// Google Ads and GPT search (ChatGPT Ads) tabs on the Ads page.
// Data comes from /api/search-ads (lib/searchAds.js), synced hourly on the Mac.
(function () {
  const PLATFORMS = [
    { id: 'google', title: 'Google Ads', icon: '🔎', utmSource: 'google' },
    { id: 'chatgpt', title: 'ChatGPT Ads', icon: '💬', utmSource: 'chatgpt' },
  ];
  const bodies = Object.fromEntries([...document.querySelectorAll('[data-sa-body]')].map((el) => [el.dataset.saBody, el]));
  if (!Object.keys(bodies).length) return;

  let data = null;
  // Each tab keeps its own date range.
  const ranges = { google: 'thisMonth', chatgpt: 'thisMonth' };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => Math.round(n).toLocaleString('th-TH');
  const money = (n, cur) => (cur && cur !== 'THB' ? `${n.toLocaleString('th-TH', { maximumFractionDigits: 2 })} ${cur}` : `฿${Math.round(n).toLocaleString('th-TH')}`);
  const money2 = (n, cur) => (cur && cur !== 'THB' ? `${n.toFixed(2)} ${cur}` : `฿${n.toFixed(2)}`);
  const bkkDay = (offset = 0) => new Date(Date.now() + 7 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
  const when = (iso) => (iso ? new Date(iso).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

  function inRange(date, range) {
    const today = bkkDay();
    if (range === 'all') return true;
    if (range === 'today') return date === today;
    if (range === 'yesterday') return date === bkkDay(-1);
    if (range === 'last7') return date > bkkDay(-7);
    const month = today.slice(0, 7);
    if (range === 'thisMonth') return date.startsWith(month);
    if (range === 'lastMonth') {
      const d = new Date(`${month}-01T00:00:00Z`);
      d.setUTCMonth(d.getUTCMonth() - 1);
      return date.startsWith(d.toISOString().slice(0, 7));
    }
    return true;
  }

  function sum(rows) {
    return rows.reduce((a, r) => ({
      spend: a.spend + r.spend, impressions: a.impressions + r.impressions, clicks: a.clicks + r.clicks,
      conversions: a.conversions + r.conversions, quotes: a.quotes + r.quotes, contacts: a.contacts + r.contacts,
    }), { spend: 0, impressions: 0, clicks: 0, conversions: 0, quotes: 0, contacts: 0 });
  }

  function tile(label, value, sub) {
    return `<div class="ads-stat-tile"><p class="ads-stat-label">${esc(label)}</p><p class="ads-stat-value">${value}</p>${sub ? `<p class="ads-stat-sub">${sub}</p>` : ''}</div>`;
  }

  function platformBlock(p) {
    const all = data.rows.filter((r) => r.platform === p.id);
    const rows = all.filter((r) => inRange(r.date, ranges[p.id]));
    const cur = rows[0]?.currency || all[0]?.currency || 'THB';
    const err = data.errors?.[p.id];
    const synced = data.syncedAt?.[p.id];
    let html = '<div class="sa-block">';
    html += `<p class="key-messages-hint">${synced ? `อัปเดตล่าสุด ${esc(when(synced))}` : ''}${err ? ` · ⚠️ ดึงข้อมูลล่าสุดไม่สำเร็จ: ${esc(err)}` : ''}</p>`;

    if (!all.length) {
      if (p.id === 'chatgpt' && !data.canSync.chatgpt && !synced) {
        html += '<p class="key-messages-hint">ยังไม่ได้เชื่อม ChatGPT Ads ต้องสร้าง API key ใน OpenAI Ads Manager ก่อน แล้วใส่ไว้ในไฟล์ .env ของแดชบอร์ดบนเครื่อง Mac</p>';
      } else {
        html += '<p class="key-messages-hint">ยังไม่มีคนเห็นแอด ข้อมูลจะขึ้นเมื่อแอดเริ่มวิ่ง</p>';
      }
      return `${html}</div>`;
    }
    if (!rows.length) return `${html}<p class="key-messages-hint">ไม่มีข้อมูลในช่วงที่เลือก</p></div>`;

    const t = sum(rows);
    const leads = t.quotes + t.contacts;
    const leadCount = p.id === 'google' ? leads : t.conversions;
    html += '<div class="ads-stat-grid">';
    html += tile('ค่าใช้จ่าย', money(t.spend, cur));
    html += tile('คนเห็นแอด', num(t.impressions));
    html += tile('คลิก', num(t.clicks), t.impressions ? `CTR ${(t.clicks / t.impressions * 100).toFixed(2)}%` : '');
    html += tile('ค่าคลิกเฉลี่ย', t.clicks ? money2(t.spend / t.clicks, cur) : '–');
    if (p.id === 'google') {
      html += tile('ขอราคาด่วน', num(t.quotes));
      html += tile('กดติดต่อ', num(t.contacts), 'LINE / Facebook / อีเมล / โทร / ตัวแทน');
    } else {
      html += tile('Conversions', num(t.conversions));
    }
    html += tile('ต้นทุนต่อลูกค้าติดต่อ', leadCount ? money(t.spend / leadCount, cur) : '–');
    html += '</div>';

    // Per ad group.
    const groups = new Map();
    for (const r of rows) {
      const k = r.adGroupId;
      const g = groups.get(k) || { name: r.adGroupName, campaign: r.campaignName, rows: [] };
      g.rows.push(r);
      groups.set(k, g);
    }
    const list = [...groups.values()].map((g) => ({ ...g, ...sum(g.rows) })).sort((a, b) => b.spend - a.spend);
    html += `<div class="ads-table-wrap"><table class="ads-table sa-table"><thead><tr>
      <th>กลุ่มโฆษณา</th><th>แคมเปญ</th><th class="sa-r">ค่าใช้จ่าย</th><th class="sa-r">คนเห็น</th><th class="sa-r">คลิก</th><th class="sa-r">CTR</th><th class="sa-r">ค่าคลิก</th>
      ${p.id === 'google' ? '<th class="sa-r">ขอราคา</th><th class="sa-r">กดติดต่อ</th>' : '<th class="sa-r">Conversions</th>'}
    </tr></thead><tbody>`;
    for (const g of list) {
      html += `<tr><td>${esc(g.name)}</td><td>${esc(g.campaign)}</td><td class="sa-r">${money(g.spend, cur)}</td><td class="sa-r">${num(g.impressions)}</td><td class="sa-r">${num(g.clicks)}</td>
        <td class="sa-r">${g.impressions ? (g.clicks / g.impressions * 100).toFixed(2) + '%' : '–'}</td><td class="sa-r">${g.clicks ? money2(g.spend / g.clicks, cur) : '–'}</td>
        ${p.id === 'google' ? `<td class="sa-r">${num(g.quotes)}</td><td class="sa-r">${num(g.contacts)}</td>` : `<td class="sa-r">${num(g.conversions)}</td>`}</tr>`;
    }
    html += '</tbody></table></div>';

    if (p.id === 'google' && data.searchTerms?.length) {
      html += `<details class="sa-terms"><summary>คำที่คนค้นแล้วเห็นแอด (30 วันล่าสุด, ${data.searchTerms.length} คำ)</summary>
        <div class="ads-table-wrap"><table class="ads-table sa-table"><thead><tr><th>คำค้น</th><th>กลุ่มโฆษณา</th><th class="sa-r">คนเห็น</th><th class="sa-r">คลิก</th><th class="sa-r">ค่าใช้จ่าย</th><th class="sa-r">Conversions</th></tr></thead><tbody>
        ${data.searchTerms.map((s) => `<tr><td>${esc(s.term)}</td><td>${esc(s.adGroupName)}</td><td class="sa-r">${num(s.impressions)}</td><td class="sa-r">${num(s.clicks)}</td><td class="sa-r">${money(s.spend, 'THB')}</td><td class="sa-r">${num(s.conversions)}</td></tr>`).join('')}
        </tbody></table></div></details>`;
    }
    return `${html}</div>`;
  }

  function render() {
    if (!data) return;
    for (const p of PLATFORMS) if (bodies[p.id]) bodies[p.id].innerHTML = platformBlock(p);
  }

  // [since, until] Dates (Bangkok days) for a tab's range button.
  function rangeDates(range) {
    const startOf = (day) => new Date(`${day}T00:00:00+07:00`);
    const now = new Date();
    const today = bkkDay();
    const month = today.slice(0, 7);
    if (range === 'today') return [startOf(today), now];
    if (range === 'yesterday') return [startOf(bkkDay(-1)), new Date(startOf(today).getTime() - 1)];
    if (range === 'last7') return [startOf(bkkDay(-6)), now];
    if (range === 'thisMonth') return [startOf(`${month}-01`), now];
    if (range === 'lastMonth') {
      const d = new Date(`${month}-01T00:00:00Z`);
      d.setUTCMonth(d.getUTCMonth() - 1);
      return [startOf(d.toISOString().slice(0, 10)), new Date(startOf(`${month}-01`).getTime() - 1)];
    }
    return [new Date(Date.now() - 365 * 86400000), now];
  }

  // "ผู้เข้าชมจากโฆษณา — ไปหน้าไหนบ้าง", same table as the Facebook tab
  // (utm-journey.js), limited to this network's utm_source.
  const visitRequest = {};
  async function renderVisits(p) {
    const tbody = document.querySelector(`[data-sa-visits="${p.id}"]`);
    if (!tbody || typeof renderUtmTable !== 'function') return;
    const id = (visitRequest[p.id] || 0) + 1;
    visitRequest[p.id] = id;
    const range = rangeDates(ranges[p.id]);
    try {
      const q = new URLSearchParams({ since: range[0].toISOString(), until: range[1].toISOString(), source: p.utmSource });
      const res = await fetch(`/api/ad-utm-visits?${q}`);
      const json = await res.json();
      if (visitRequest[p.id] !== id) return;
      renderUtmTable(tbody, json.utmCampaigns || [], () => range, 'ยังไม่มีผู้เข้าชมจากโฆษณาในช่วงเวลานี้', { withScroll: true });
    } catch {
      if (visitRequest[p.id] === id) tbody.innerHTML = '<tr><td colspan="15">โหลดข้อมูลผู้เข้าชมไม่สำเร็จ</td></tr>';
    }
  }

  async function load() {
    try {
      const res = await fetch('/api/search-ads');
      data = await res.json();
      if (!res.ok) throw new Error(data.error || res.status);
      render();
    } catch (e) {
      for (const el of Object.values(bodies)) el.innerHTML = `<p class="key-messages-hint">โหลดข้อมูลไม่สำเร็จ: ${esc(e.message)}</p>`;
    }
  }

  for (const group of document.querySelectorAll('[data-sa-range-group]')) {
    const platform = group.closest('.ads-panel')?.dataset.panel;
    group.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-sa-range]');
      if (!btn || !platform) return;
      ranges[platform] = btn.dataset.saRange;
      group.querySelectorAll('[data-sa-range]').forEach((b) => b.classList.toggle('active', b === btn));
      render();
      const p = PLATFORMS.find((x) => x.id === platform);
      if (p) renderVisits(p);
    });
  }

  for (const btn of document.querySelectorAll('[data-sa-refresh]')) {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const res = await fetch('/api/search-ads/sync', { method: 'POST' });
        if (!res.ok && res.status !== 409) throw new Error((await res.json()).error || res.status);
      } catch (e) { alert(`ดึงข้อมูลใหม่ไม่สำเร็จ: ${e.message}`); }
      btn.disabled = false;
      load();
    });
  }

  load();
  for (const p of PLATFORMS) renderVisits(p);
})();
