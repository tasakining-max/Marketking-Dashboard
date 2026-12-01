// Short-lived public video links for Instagram auto-post.
//
// Instagram's Content Publishing API only takes a `video_url` that Meta's own
// servers fetch from the internet. The only public address we have is the
// Tasaki website: tasaki-web forwards https://www.tasaki.co.th<PUBLIC_BASE_PATH>/*
// to the server copy of this dashboard (see lib/publicAccess.js). Everything
// there needs a website login, except /__share/<random>.mp4 served here:
//   • files live in uploads/social-share/ with 32-hex random names (unguessable);
//   • they're deleted right after Instagram has fetched them, and swept after 24 h;
//   • creating/deleting one is LAN-only: requests that came in through the
//     website (loopback) are refused.
// The Mac copy has no public address, so it uploads the file to the server
// copy over the LAN (SOCIAL_SHARE_SERVER, default http://192.168.10.10:3001).
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import express from 'express';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const NAME_RE = /^[0-9a-f]{32}\.(mp4|mov)$/;
const MAX_AGE_MS = 24 * 3600e3;

const baseInfo = () => {
  const base = (process.env.PUBLIC_BASE_PATH || '').replace(/\/+$/, '');
  const origin = (process.env.PUBLIC_SITE_ORIGIN || 'https://www.tasaki.co.th').replace(/\/+$/, '');
  return { base, origin, isServer: /^\/[A-Za-z0-9_-]{8,}$/.test(base) };
};

// Registered before setupPublicAccess so the share GET skips the login wall.
export function setupSocialShare(app, rootDir) {
  const dir = path.join(rootDir, 'uploads', 'social-share');
  const { base, origin, isServer } = baseInfo();
  if (!isServer) return; // only the server copy has a public address

  fs.mkdirSync(dir, { recursive: true });
  const sweep = () => {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      try { if (Date.now() - fs.statSync(p).mtimeMs > MAX_AGE_MS) fs.unlinkSync(p); } catch { /* gone */ }
    }
  };
  sweep();
  setInterval(sweep, 3600e3).unref();

  app.get('/__share/:name', (req, res) => {
    if (!NAME_RE.test(req.params.name)) return res.status(404).end();
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.sendFile(path.join(dir, req.params.name), { maxAge: 0 }, (err) => { if (err && !res.headersSent) res.status(404).end(); });
  });

  const lanOnly = (req, res, next) => (LOOPBACK.has(req.socket.remoteAddress)
    ? res.status(403).json({ error: 'LAN only' }) : next());

  app.post('/api/social-share', lanOnly, express.raw({ type: () => true, limit: '1gb' }), (req, res) => {
    const ext = req.query.ext === 'mov' ? 'mov' : 'mp4';
    if (!req.body?.length) return res.status(400).json({ error: 'empty body' });
    const name = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
    fs.writeFileSync(path.join(dir, name), req.body);
    res.status(201).json({ name, url: `${origin}${base}/__share/${name}` });
  });

  app.delete('/api/social-share/:name', lanOnly, (req, res) => {
    if (!NAME_RE.test(req.params.name)) return res.status(404).end();
    fs.rm(path.join(dir, req.params.name), { force: true }, () => res.status(204).end());
  });
}

// Makes a local video publicly fetchable. Returns { url, remove() }.
export async function shareVideoPublicly(rootDir, filePath) {
  const ext = /\.mov$/i.test(filePath) ? 'mov' : 'mp4';
  const { base, origin, isServer } = baseInfo();
  if (isServer) {
    const dir = path.join(rootDir, 'uploads', 'social-share');
    fs.mkdirSync(dir, { recursive: true });
    const name = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
    const dest = path.join(dir, name);
    fs.copyFileSync(filePath, dest);
    return { url: `${origin}${base}/__share/${name}`, remove: () => fs.rmSync(dest, { force: true }) };
  }
  const server = (process.env.SOCIAL_SHARE_SERVER || 'http://192.168.10.10:3001').replace(/\/+$/, '');
  const r = await fetch(`${server}/api/social-share?ext=${ext}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: fs.readFileSync(filePath),
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok || !json.url) throw new Error(`อัปโหลดวิดีโอขึ้นเซิร์ฟเวอร์ไม่สำเร็จ (${r.status}${json.error ? `: ${json.error}` : ''})`);
  return {
    url: json.url,
    remove: () => fetch(`${server}/api/social-share/${json.name}`, { method: 'DELETE' }).catch(() => {}),
  };
}
