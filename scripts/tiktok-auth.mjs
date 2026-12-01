// One-time TikTok login for auto-posting.
//   node --env-file=.env scripts/tiktok-auth.mjs
// Opens TikTok's login in the browser (log in with the company TikTok account).
// TikTok sends the code to https://www.tasaki.co.th/tiktok-callback, which
// forwards it to the small server this script runs on 127.0.0.1. The tokens are
// saved in the shared DB, so the Mac and server dashboards both use them.
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import pg from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { exchangeTikTokCode, saveTikTokTokens, tiktokAccount } from '../lib/tiktok.js';

const REDIRECT = 'https://www.tasaki.co.th/tiktok-callback';
if (!process.env.TIKTOK_CLIENT_KEY) { console.error('ไม่มี TIKTOK_CLIENT_KEY ใน .env (รันด้วย node --env-file=.env)'); process.exit(1); }

const prisma = new PrismaClient({ adapter: new PrismaPg(new pg.Pool({ connectionString: process.env.DATABASE_URL })) });
const server = http.createServer();
server.listen(0, '127.0.0.1', () => {
  const state = `local-${server.address().port}-${crypto.randomBytes(12).toString('hex')}`;
  const url = 'https://www.tiktok.com/v2/auth/authorize/?' + new URLSearchParams({
    client_key: process.env.TIKTOK_CLIENT_KEY,
    scope: 'user.info.basic,video.upload,video.publish',
    response_type: 'code',
    redirect_uri: REDIRECT,
    state,
  });
  console.log('เปิดเบราว์เซอร์เพื่อล็อกอิน TikTok…\n' + url);
  execFile('open', [url]);

  server.on('request', async (req, res) => {
    const q = new URL(req.url, 'http://127.0.0.1').searchParams;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (q.get('state') !== state || !q.get('code')) { res.end('ลิงก์ไม่ตรงกับการล็อกอินนี้'); return; }
    try {
      const tok = await exchangeTikTokCode(q.get('code'), REDIRECT);
      await saveTikTokTokens(prisma, tok);
      const user = await tiktokAccount(prisma);
      if (user?.display_name) await saveTikTokTokens(prisma, tok, { displayName: user.display_name });
      res.end(`<h2>เชื่อม TikTok สำเร็จ: ${String(user?.display_name || '').replace(/[<>&]/g, '')}</h2><p>ปิดหน้านี้ได้เลย</p>`);
      console.log(`✓ เชื่อมบัญชี TikTok "${user?.display_name}" แล้ว (scopes: ${tok.scope})`);
      process.exit(0);
    } catch (e) {
      res.end('เชื่อมไม่สำเร็จ ดูข้อความในเทอร์มินัล');
      console.error(e.message);
      process.exit(1);
    }
  });
});
