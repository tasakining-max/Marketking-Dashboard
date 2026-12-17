// ChatGPT (OpenAI Ads) receipts → accounting. OpenAI mails "OpenAI Ads Invoice
// INV-…" to tasakimarketing@gmail.com when a card charge goes through; its
// "View invoice" link is a Stripe page that needs no login and has a
// "Download receipt" button. Mail.app on this Mac holds that inbox, so AD reads
// new invoice emails there, downloads each receipt PDF and mails it to
// accounting (META_RECEIPTS_TO, the same Sunisa address as the Meta receipts).
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import nodemailer from 'nodemailer';

const run = promisify(execFile);
const SAVE_DIR = path.join(os.homedir(), 'Library/Application Support/TasakiMetaReceipts/openai-receipts');
const SENT_KEY = '__openai_receipts_sent';
const DAY_KEY = '__openai_receipts_day';
// 09:00, then again at 16:30 so a bill that arrives after the morning check
// still goes out the same day.
const SLOTS = ['09:00', '16:30'];
const LAST_TRY = '17:00';
const RETRY_MS = 30 * 60 * 1000;
const SEP = '<<<__MSG__>>>';

const bangkok = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` };
};

// Raw sources of "OpenAI Ads Invoice" emails received in the last 14 days, from
// every account's inbox in Mail.app.
async function invoiceEmails() {
  const script = `
tell application "Mail"
  set out to ""
  set cutoff to (current date) - (14 * days)
  repeat with acc in accounts
    try
      set ms to (messages of mailbox "INBOX" of acc whose subject starts with "OpenAI Ads Invoice" and date received > cutoff)
      repeat with m in ms
        set out to out & "${SEP}" & (source of m)
      end repeat
    end try
  end repeat
  return out
end tell`;
  const { stdout } = await run('osascript', ['-e', script], { maxBuffer: 32 * 1024 * 1024, timeout: 120000 });
  return stdout.split(SEP).map((s) => s.trim()).filter(Boolean);
}

const qpDecode = (s) => Buffer.from(s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');

// Invoice number + the links in the email's HTML part.
function parseEmail(src) {
  const invoice = (src.match(/OpenAI Ads Invoice (INV-[A-Z0-9-]+)/) || [])[1];
  const decoded = /quoted-printable/i.test(src) ? qpDecode(src) : src;
  const links = [...decoded.matchAll(/href="(https?:\/\/[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  return { invoice, links };
}

// The email's links go through a click tracker; the one that lands on
// invoice.stripe.com is "View invoice".
async function stripeUrl(links) {
  for (const u of links) {
    if (u.includes('invoice.stripe.com')) return u;
    try {
      const r = await fetch(u, { redirect: 'manual' });
      const loc = r.headers.get('location') || '';
      if (loc.includes('invoice.stripe.com')) return loc;
    } catch {}
  }
  return null;
}

async function downloadReceipt(url, invoice) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ acceptDownloads: true });
    await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
    const body = await page.evaluate(() => document.body.innerText);
    if (!/Invoice paid/i.test(body)) throw new Error(`หน้าใบแจ้งหนี้ ${invoice} ยังไม่ขึ้นว่าจ่ายแล้ว`);
    const amount = (body.match(/THB\s*([\d,]+\.\d{2})/) || [])[1];
    const date = (body.match(/Payment date\s+([A-Z][a-z]+ \d{1,2}, \d{4})/) || [])[1] || '';
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.getByText(/Download receipt/i).first().click()]);
    fs.mkdirSync(SAVE_DIR, { recursive: true });
    const file = path.join(SAVE_DIR, dl.suggestedFilename().replace(/[/:#]/g, ''));
    await dl.saveAs(file);
    if (fs.readFileSync(file).subarray(0, 5).toString() !== '%PDF-') throw new Error(`ไฟล์ใบเสร็จ ${invoice} ที่โหลดมาไม่ใช่ PDF`);
    return { invoice, file, amount: amount ? `฿${amount}` : '', date };
  } finally {
    await browser.close().catch(() => {});
  }
}

function mailer() {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) return null;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.office365.com',
    port: Number(process.env.SMTP_PORT) || 587,
    secure: false,
    requireTLS: true,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
}

async function sendReceipts(files) {
  const to = process.env.META_RECEIPTS_TO;
  const m = mailer();
  if (!to || !m) throw new Error('ยังไม่ได้ตั้งเมลผู้รับ (META_RECEIPTS_TO) หรือบัญชีส่งเมล (SMTP_USER/SMTP_PASS) ใน .env');
  const total = files.reduce((s, f) => s + Number(f.amount.replace(/[฿,]/g, '') || 0), 0);
  const lines = files.map((f) => `• ${f.date}  ${f.amount}  Invoice ${f.invoice}`).join('\n');
  await m.sendMail({
    from: process.env.SMTP_USER,
    to,
    subject: `ใบเสร็จค่าโฆษณา ChatGPT (OpenAI Ads) ${files.length} ใบ รวม ฿${total.toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
    text: `เรียน สุนิสา ฝ่ายทำเบิก\n\nแนบใบเสร็จค่าโฆษณา ChatGPT (OpenAI Ads) ที่ตัดบัตร Visa ····3192 ดังนี้\n\n${lines}\n\nส่งอัตโนมัติจากระบบ Marketing Dashboard`,
    attachments: files.map((f) => ({ filename: path.basename(f.file), path: f.file, contentType: 'application/pdf' })),
  });
}

async function readSetting(prisma, key) {
  const row = await prisma.agentSetting.findUnique({ where: { agent: key } });
  return row?.rules ?? null;
}
async function writeSetting(prisma, key, rules) {
  await prisma.agentSetting.upsert({ where: { agent: key }, create: { agent: key, rules }, update: { rules } });
}

// One run: every invoice email not sent yet → receipt PDF → one mail.
export async function runOpenAIReceipts(prisma, { logEvent } = {}) {
  let sent = [];
  try { sent = JSON.parse((await readSetting(prisma, SENT_KEY)) || '[]'); } catch {}
  const done = new Set(sent);
  const files = [];
  for (const src of await invoiceEmails()) {
    const { invoice, links } = parseEmail(src);
    if (!invoice || done.has(invoice) || files.some((f) => f.invoice === invoice)) continue;
    const url = await stripeUrl(links);
    if (!url) throw new Error(`หาลิงก์ View invoice ในเมล ${invoice} ไม่เจอ`);
    files.push(await downloadReceipt(url, invoice));
  }
  if (!files.length) return { sent: 0 };
  await sendReceipts(files);
  await writeSetting(prisma, SENT_KEY, JSON.stringify([...sent, ...files.map((f) => f.invoice)].slice(-500)));
  await logEvent?.(prisma, 'ads', `🧾 ส่งใบเสร็จ ChatGPT Ads ให้ฝ่ายบัญชีแล้ว ${files.length} ใบ: ${files.map((f) => `${f.invoice} ${f.amount}`).join(', ')}`);
  return { sent: files.length, files };
}

// Twice a day at 09:00 and 16:30 (Bangkok), like the Meta receipts, all 7
// days. On failure it tries again every 30 minutes until 17:00 and tells her
// once, so a broken run is never silent.
let busy = false;
let lastTry = 0;
export async function scheduleOpenAIReceipts(prisma, { logEvent }) {
  if (busy) return;
  const now = bangkok();
  if (now.hm < SLOTS[0] || now.hm > LAST_TRY) return;
  const slot = [...SLOTS].reverse().find((s) => now.hm >= s);
  let day = {};
  try { day = JSON.parse((await readSetting(prisma, DAY_KEY)) || '{}'); } catch {}
  if (day.date === now.date && day.ok && (day.slot || SLOTS[0]) === slot) return;
  if (Date.now() - lastTry < RETRY_MS) return;
  busy = true; lastTry = Date.now();
  try {
    await runOpenAIReceipts(prisma, { logEvent });
    await writeSetting(prisma, DAY_KEY, JSON.stringify({ date: now.date, slot, ok: true }));
  } catch (e) {
    const told = day.date === now.date && day.slot === slot && day.told;
    if (!told) await logEvent(prisma, 'ads', `⚠️ ส่งใบเสร็จ ChatGPT Ads ให้ฝ่ายบัญชีไม่สำเร็จ: ${e.message}`, null, { kind: 'handoff', toAgent: 'you' });
    await writeSetting(prisma, DAY_KEY, JSON.stringify({ date: now.date, slot, ok: false, told: true }));
    console.error('openai receipts:', e.message);
  } finally {
    busy = false;
  }
}
