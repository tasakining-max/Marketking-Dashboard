// Google Ads bills → accounting. Google signs the separate receipts Chrome
// profile out again (tried 2026-12-17), so instead AD reads the billing emails
// Google sends to tasakimarketing@gmail.com, which Mail.app on this Mac holds:
// every Google email in the last 14 days whose subject looks like a receipt,
// invoice or statement. Its PDF attachments are mailed to accounting
// (META_RECEIPTS_TO, the same Sunisa address as the Meta receipts). A bill email
// with no PDF attached is handed to her once, to download from Google Ads ›
// Billing › Documents by hand.
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import nodemailer from 'nodemailer';

const run = promisify(execFile);
const SAVE_DIR = path.join(os.homedir(), 'Library/Application Support/TasakiMetaReceipts/google-ads-receipts');
const SENT_KEY = '__google_ads_receipts_sent';
const DAY_KEY = '__google_ads_receipts_day';
const LOG_KEY = '__google_ads_receipts_log';
const SLOTS = ['09:00', '16:30'];
const LAST_TRY = '17:00';
const RETRY_MS = 30 * 60 * 1000;
const BILL_SUBJECT = /receipt|invoice|statement|ใบเสร็จ|ใบกำกับ|ใบแจ้งยอด|ใบแจ้งหนี้|ใบสำคัญ/i;
// Only Google Ads / Google Payments senders, so e.g. a Google Play receipt never
// goes to accounting.
const GOOGLE_SENDER = /google ads|google payments|payments-noreply@google\.com|ads-account-noreply@google\.com|ads-billing|adwords/i;

const bangkok = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` };
};

// Google emails received in the last 14 days, from every account's inbox, as
// { id, date, sender, subject, pdfs: [saved paths] }. PDFs are saved into a
// folder per message id; messages in `skipIds` are listed but not saved.
async function billEmails(skipIds) {
  fs.mkdirSync(SAVE_DIR, { recursive: true });
  const skip = [...skipIds].map((s) => `"${s.replace(/"/g, '')}"`).join(', ');
  const script = `
set skipIds to {${skip}}
set saveRoot to POSIX path of "${SAVE_DIR}/"
set out to ""
tell application "Mail"
  set cutoff to (current date) - (14 * days)
  repeat with acc in accounts
    try
      set ms to (messages of mailbox "INBOX" of acc whose date received > cutoff and sender contains "google")
      repeat with m in ms
        set mid to message id of m
        set line_ to mid & tab & ((date received of m) as «class isot» as string) & tab & (sender of m) & tab & (subject of m)
        if skipIds does not contain mid then
          set dir to saveRoot & (do shell script "printf %s " & quoted form of mid & " | shasum | cut -c1-16") & "/"
          repeat with a in (mail attachments of m)
            set n to name of a
            if n ends with ".pdf" or n ends with ".PDF" then
              do shell script "mkdir -p " & quoted form of dir
              save a in (POSIX file (dir & n))
              set line_ to line_ & tab & dir & n
            end if
          end repeat
        end if
        set out to out & line_ & linefeed
      end repeat
    end try
  end repeat
end tell
return out`;
  const { stdout } = await run('osascript', ['-e', script], { maxBuffer: 8 * 1024 * 1024, timeout: 180000 });
  return stdout.split('\n').filter(Boolean).map((l) => {
    const [id, date, sender, subject, ...pdfs] = l.split('\t');
    return { id, date, sender, subject, pdfs: pdfs.filter((f) => fs.existsSync(f) && fs.readFileSync(f).subarray(0, 5).toString() === '%PDF-') };
  });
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

async function sendBills(bills) {
  const to = process.env.META_RECEIPTS_TO;
  const m = mailer();
  if (!to || !m) throw new Error('ยังไม่ได้ตั้งเมลผู้รับ (META_RECEIPTS_TO) หรือบัญชีส่งเมล (SMTP_USER/SMTP_PASS) ใน .env');
  const lines = bills.map((b) => `• ${b.date.slice(0, 10)}  ${b.subject}`).join('\n');
  await m.sendMail({
    from: process.env.SMTP_USER,
    to,
    subject: `เอกสารค่าโฆษณา Google Ads (บัญชี 930-402-3217) ${bills.length} ฉบับ`,
    text: `เรียน สุนิสา ฝ่ายทำเบิก\n\nแนบเอกสารค่าโฆษณา Google Ads (บัญชี 930-402-3217) ดังนี้\n\n${lines}\n\nส่งอัตโนมัติจากระบบ Marketing Dashboard`,
    attachments: bills.flatMap((b) => b.pdfs.map((f) => ({ filename: path.basename(f), path: f, contentType: 'application/pdf' }))),
  });
}

async function readSetting(prisma, key) {
  const row = await prisma.agentSetting.findUnique({ where: { agent: key } });
  return row?.rules ?? null;
}
async function writeSetting(prisma, key, rules) {
  await prisma.agentSetting.upsert({ where: { agent: key }, create: { agent: key, rules }, update: { rules } });
}

// One run: new Google bill emails → their PDFs in one mail to accounting.
export async function runGoogleAdsReceipts(prisma, { logEvent } = {}) {
  let sent = [];
  try { sent = JSON.parse((await readSetting(prisma, SENT_KEY)) || '[]'); } catch {}
  const done = new Set(sent);
  const bills = (await billEmails(done)).filter((e) => !done.has(e.id) && GOOGLE_SENDER.test(e.sender) && BILL_SUBJECT.test(e.subject));
  const withPdf = bills.filter((b) => b.pdfs.length);
  const noPdf = bills.filter((b) => !b.pdfs.length);
  if (withPdf.length) {
    await sendBills(withPdf);
    let log = [];
    try { log = JSON.parse((await readSetting(prisma, LOG_KEY)) || '[]'); } catch {}
    const sentAt = new Date().toISOString();
    log.push(...withPdf.map((b) => ({ id: b.id, date: b.date, subject: b.subject, files: b.pdfs.map((f) => path.basename(f)), sentAt, recipient: process.env.META_RECEIPTS_TO || '' })));
    await writeSetting(prisma, LOG_KEY, JSON.stringify(log.slice(-500)));
    await logEvent?.(prisma, 'ads', `🧾 ส่งเอกสารค่าโฆษณา Google Ads ให้ฝ่ายบัญชีแล้ว ${withPdf.length} ฉบับ: ${withPdf.map((b) => b.subject).join(', ')}`);
  }
  for (const b of noPdf) {
    await logEvent?.(prisma, 'ads', `🧾 Google Ads ส่งเมลบิล "${b.subject}" (${b.date.slice(0, 10)}) แต่ไม่มีไฟล์ PDF แนบ ให้โหลดจาก Google Ads › การเรียกเก็บเงิน › เอกสาร แล้วส่งให้อ้อมเอง`, null, { kind: 'handoff', toAgent: 'you' });
  }
  if (bills.length) await writeSetting(prisma, SENT_KEY, JSON.stringify([...sent, ...bills.map((b) => b.id)].slice(-500)));
  return { sent: withPdf.length, noPdf: noPdf.length };
}

// Twice a day at 09:00 and 16:30 (Bangkok), like the Meta and ChatGPT
// receipts. On failure it retries every 30 minutes until 17:00 and tells her
// once per slot.
let busy = false;
let lastTry = 0;
export async function scheduleGoogleAdsReceipts(prisma, { logEvent }) {
  if (busy) return;
  const now = bangkok();
  if (now.hm < SLOTS[0] || now.hm > LAST_TRY) return;
  const slot = [...SLOTS].reverse().find((s) => now.hm >= s);
  let day = {};
  try { day = JSON.parse((await readSetting(prisma, DAY_KEY)) || '{}'); } catch {}
  if (day.date === now.date && day.ok && day.slot === slot) return;
  if (Date.now() - lastTry < RETRY_MS) return;
  busy = true; lastTry = Date.now();
  try {
    await runGoogleAdsReceipts(prisma, { logEvent });
    await writeSetting(prisma, DAY_KEY, JSON.stringify({ date: now.date, slot, ok: true }));
  } catch (e) {
    const told = day.date === now.date && day.slot === slot && day.told;
    if (!told) await logEvent(prisma, 'ads', `⚠️ ส่งเอกสารค่าโฆษณา Google Ads ให้ฝ่ายบัญชีไม่สำเร็จ: ${e.message}`, null, { kind: 'handoff', toAgent: 'you' });
    await writeSetting(prisma, DAY_KEY, JSON.stringify({ date: now.date, slot, ok: false, told: true }));
    console.error('google ads receipts:', e.message);
  } finally {
    busy = false;
  }
}
