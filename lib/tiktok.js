// TikTok Content Posting API (Direct Post, FILE_UPLOAD).
//
// Login is done once with scripts/tiktok-auth.mjs. Tokens live in the shared
// DB (AgentSetting "tiktok-oauth") rather than .env because TikTok's access
// token lasts 24 h and refreshing can hand back a new refresh token — both the
// Mac copy and the server copy must see the latest one.
// Until TikTok's app audit is passed, posts can only be private (SELF_ONLY);
// we pick the most public privacy level creator_info offers.
import fs from 'fs';

const KEY = 'tiktok-oauth';
const API = 'https://open.tiktokapis.com/v2';

export const tiktokConfigured = () => Boolean(process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET);

export async function saveTikTokTokens(prisma, tok, extra = {}) {
  const now = Date.now();
  const prev = await readTokens(prisma);
  const data = {
    ...prev,
    ...extra,
    accessToken: tok.access_token,
    accessExpiresAt: now + (tok.expires_in - 300) * 1000,
    refreshToken: tok.refresh_token || prev?.refreshToken,
    refreshExpiresAt: tok.refresh_expires_in ? now + tok.refresh_expires_in * 1000 : prev?.refreshExpiresAt,
    openId: tok.open_id || prev?.openId,
  };
  const rules = JSON.stringify(data);
  await prisma.agentSetting.upsert({ where: { agent: KEY }, create: { agent: KEY, rules }, update: { rules } });
  return data;
}

async function readTokens(prisma) {
  const row = await prisma.agentSetting.findUnique({ where: { agent: KEY } });
  try { return row ? JSON.parse(row.rules) : null; } catch { return null; }
}

export async function exchangeTikTokCode(code, redirectUri) {
  const r = await fetch(`${API}/oauth/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: process.env.TIKTOK_CLIENT_KEY,
      client_secret: process.env.TIKTOK_CLIENT_SECRET,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error(`TikTok login failed: ${j.error_description || j.error || r.status}`);
  return j;
}

async function accessToken(prisma) {
  const t = await readTokens(prisma);
  if (!t?.refreshToken) throw new Error('ยังไม่ได้เชื่อม TikTok — รัน scripts/tiktok-auth.mjs');
  if (t.accessToken && t.accessExpiresAt > Date.now()) return t.accessToken;
  const r = await fetch(`${API}/oauth/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: process.env.TIKTOK_CLIENT_KEY,
      client_secret: process.env.TIKTOK_CLIENT_SECRET,
      grant_type: 'refresh_token',
      refresh_token: t.refreshToken,
    }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error(`ต่ออายุการล็อกอิน TikTok ไม่ได้ (${j.error_description || j.error || r.status}) — รัน scripts/tiktok-auth.mjs ใหม่`);
  return (await saveTikTokTokens(prisma, j)).accessToken;
}

const call = async (token, pathName, body) => {
  const r = await fetch(`${API}${pathName}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify(body || {}),
  });
  const j = await r.json().catch(() => ({}));
  if (j.error?.code && j.error.code !== 'ok') throw new Error(`TikTok: ${j.error.code}: ${j.error.message || ""}`);
  return j.data || {};
};

const PRIVACY_ORDER = ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'];

export async function postTikTokVideo(prisma, { filePath, caption, mimeType }) {
  const token = await accessToken(prisma);
  const creator = await call(token, '/post/publish/creator_info/query/');
  const options = creator.privacy_level_options || [];
  const privacy = PRIVACY_ORDER.find((p) => options.includes(p)) || options[0] || 'SELF_ONLY';

  const size = fs.statSync(filePath).size;
  // TikTok chunks: 5–64 MB each, the last may be up to 128 MB; ≤64 MB goes as one.
  const CHUNK = 10 * 1024 * 1024;
  const single = size <= 64 * 1024 * 1024;
  const chunkSize = single ? size : CHUNK;
  const total = single ? 1 : Math.floor(size / CHUNK);

  const source_info = { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunkSize, total_chunk_count: total };
  // Until TikTok's app audit passes, Direct Post only works on private
  // accounts — ours is public, so the clip goes to the TikTok app's inbox as
  // a draft instead and someone finishes the post in the app.
  let init;
  let draft = false;
  try {
    init = await call(token, '/post/publish/video/init/', {
      post_info: {
        title: (caption || '').slice(0, 2200),
        privacy_level: privacy,
        disable_comment: false,
        disable_duet: false,
        disable_stitch: false,
      },
      source_info,
    });
  } catch (e) {
    if (!/unaudited_client/.test(e.message)) throw e;
    init = await call(token, '/post/publish/inbox/video/init/', { source_info });
    draft = true;
  }

  const fd = fs.openSync(filePath, 'r');
  try {
    for (let i = 0; i < total; i++) {
      const start = i * chunkSize;
      const end = i === total - 1 ? size - 1 : start + chunkSize - 1;
      const buf = Buffer.alloc(end - start + 1);
      fs.readSync(fd, buf, 0, buf.length, start);
      const up = await fetch(init.upload_url, {
        method: 'PUT',
        headers: { 'Content-Type': mimeType || 'video/mp4', 'Content-Range': `bytes ${start}-${end}/${size}` },
        body: buf,
      });
      if (!up.ok) throw new Error(`อัปโหลด TikTok ไม่สำเร็จ (ส่วนที่ ${i + 1}/${total}: ${up.status})`);
    }
  } finally {
    fs.closeSync(fd);
  }

  // TikTok processes the video; wait until it's actually posted.
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 10000));
    const st = await call(token, '/post/publish/status/fetch/', { publish_id: init.publish_id });
    if (draft && st.status === 'SEND_TO_USER_INBOX') return { draft: true, privacy, postUrl: null };
    if (st.status === 'PUBLISH_COMPLETE') {
      const id = st.publicaly_available_post_id?.[0] || st.publicly_available_post_id?.[0];
      return { privacy, postUrl: id ? `https://www.tiktok.com/@/video/${id}` : null };
    }
    if (st.status === 'FAILED') throw new Error(`TikTok โพสต์ไม่ผ่าน: ${st.fail_reason || 'unknown'}`);
  }
  throw new Error('TikTok ประมวลผลนานเกิน 10 นาที — ดูในแอป TikTok ว่าขึ้นหรือยัง');
}

export async function tiktokAccount(prisma) {
  const token = await accessToken(prisma);
  const r = await fetch(`${API}/user/info/?fields=open_id,display_name,avatar_url`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json();
  return j.data?.user || null;
}
