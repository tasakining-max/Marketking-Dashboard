// VDO page: the latest auto-posted / scheduled clips, one row per card with a
// status chip per platform. Full history stays on /auto-post.html.
(() => {
  const panel = document.getElementById('vdoAutoPost');
  const list = document.getElementById('vdoAutoPostList');
  if (!panel || !list) return;
  const ICONS = { facebook: '/assets/facebook.png', instagram: '/assets/instagram.jpeg', tiktok: '/assets/tiktok.jpg', youtube: '/assets/youtube.png' };
  const STATUS = { success: '✓', scheduled: '🕒', failed: '✕', pending: '…', dry_run: '🧪' };
  const STATUS_TEXT = { success: 'โพสแล้ว', scheduled: 'ตั้งเวลาไว้แล้ว', failed: 'ล้มเหลว', pending: 'กำลังโพส', dry_run: 'ทดสอบ (ยังไม่โพสจริง)' };
  const fmt = (d) => new Date(d).toLocaleString('th-TH', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  async function load() {
    let entries = [];
    try { entries = (await (await fetch('/api/auto-post-log')).json()).entries || []; } catch { return; }
    // Posted by hand isn't an auto post; old dry-run tests stay on /auto-post.html.
    const byCard = new Map();
    for (const e of entries.filter((x) => x.status !== 'manual' && x.status !== 'dry_run')) {
      const key = e.cardId || e.cardTitle;
      if (!byCard.has(key)) byCard.set(key, { title: e.cardTitle, at: e.postedAt, scheduledFor: e.scheduledFor, legs: new Map() });
      const g = byCard.get(key);
      const leg = `${e.platform} ${e.placement || ''}`.trim();
      if (!g.legs.has(leg)) g.legs.set(leg, e); // newest attempt per leg wins
    }
    const groups = [...byCard.values()].slice(0, 5);
    panel.hidden = !groups.length;
    list.innerHTML = '';
    for (const g of groups) {
      const row = el('div', 'vdo-autopost-row');
      const head = el('div', 'vdo-autopost-head');
      head.appendChild(el('span', 'vdo-autopost-title', g.title));
      head.appendChild(el('span', 'vdo-autopost-when', g.scheduledFor ? `🕒 โพส ${fmt(g.scheduledFor)}` : fmt(g.at)));
      row.appendChild(head);
      const chips = el('div', 'vdo-autopost-chips');
      for (const [leg, e] of g.legs) {
        const chip = el(e.postUrl ? 'a' : 'span', `ads-status-badge is-${e.status} vdo-autopost-chip`);
        if (e.postUrl) { chip.href = e.postUrl; chip.target = '_blank'; chip.rel = 'noopener'; }
        chip.title = `${leg}: ${STATUS_TEXT[e.status] || e.status}${e.errorMessage ? ` — ${e.errorMessage}` : ''}`;
        if (ICONS[e.platform]) { const img = el('img'); img.src = ICONS[e.platform]; img.alt = ''; img.width = 14; img.height = 14; chip.appendChild(img); }
        chip.appendChild(document.createTextNode(` ${e.placement || ''} ${STATUS[e.status] || e.status}`));
        chips.appendChild(chip);
      }
      row.appendChild(chips);
      list.appendChild(row);
    }
  }
  load();
  setInterval(() => { if (!document.hidden) load(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
})();
