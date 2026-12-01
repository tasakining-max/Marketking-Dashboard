// One-time YouTube login for auto-posting Shorts.
//   node scripts/youtube-auth.mjs <path to client_secret_….json>
// The JSON is the "Desktop app" OAuth client downloaded from Google Cloud.
// Opens the Google login in the browser (log in with the account that owns the
// YouTube channel), then writes YT_CLIENT_ID / YT_CLIENT_SECRET /
// YT_REFRESH_TOKEN into this Mac's .env. Copy them to the server .env too.
import fs from 'node:fs';
import http from 'node:http';
import { execFile } from 'node:child_process';

const file = process.argv[2];
if (!file) { console.error('ใช้: node scripts/youtube-auth.mjs <client_secret.json>'); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
const { client_id: clientId, client_secret: clientSecret } = cfg.installed || cfg.web || {};
if (!clientId || !clientSecret) { console.error('ไฟล์นี้ไม่ใช่ OAuth client (ต้องเป็นแบบ Desktop app)'); process.exit(1); }

const server = http.createServer();
server.listen(0, '127.0.0.1', () => {
  const redirect = `http://127.0.0.1:${server.address().port}`;
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
    access_type: 'offline',
    prompt: 'consent',
  });
  console.log('เปิดเบราว์เซอร์เพื่อล็อกอิน Google…\n' + url);
  execFile('open', [url]);

  server.on('request', async (req, res) => {
    const code = new URL(req.url, redirect).searchParams.get('code');
    if (!code) { res.end('ไม่มี code'); return; }
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirect, grant_type: 'authorization_code' }),
    });
    const tok = await r.json();
    if (!tok.refresh_token) {
      res.end('ล็อกอินไม่สำเร็จ ดูข้อความในเทอร์มินัล');
      console.error('ไม่ได้ refresh token:', tok.error_description || tok.error || tok);
      process.exit(1);
    }
    const ch = await (await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: `Bearer ${tok.access_token}` } })).json();
    const name = ch.items?.[0]?.snippet?.title || '(ไม่พบช่อง)';

    const envPath = new URL('../.env', import.meta.url);
    let env = fs.readFileSync(envPath, 'utf8');
    const set = (k, v) => {
      const re = new RegExp(`^${k}=.*$`, 'm');
      env = re.test(env) ? env.replace(re, () => `${k}="${v}"`) : env.replace(/\n?$/, `\n${k}="${v}"\n`);
    };
    set('YT_CLIENT_ID', clientId);
    set('YT_CLIENT_SECRET', clientSecret);
    set('YT_REFRESH_TOKEN', tok.refresh_token);
    fs.writeFileSync(envPath, env);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<h2>เชื่อม YouTube สำเร็จ: ${name.replace(/[<>&]/g, '')}</h2><p>ปิดหน้านี้ได้เลย</p>`);
    console.log(`✓ เชื่อมช่อง "${name}" แล้ว — บันทึกลง .env`);
    server.close();
    process.exit(0);
  });
});
