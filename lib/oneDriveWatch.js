// Watches the Marketing team 2026 SharePoint folders that are synced (online-only)
// through the OneDrive app on the Mac. Only names, sizes and dates are read, so
// nothing is downloaded — except a changed Catalog PDF, which is read once to
// compare it with the PDF the website uses, then made online-only again.
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { groupByModelText, pdfText, uploadFixedCatalog } from './catalogSync.js';

const ONEDRIVE = path.join(os.homedir(), 'Library/CloudStorage/OneDrive-bitwise.co.th');
export const WATCHED = [
  { name: 'Catalog 2026', dir: 'Marketing team 2026 - Catalog 2026', catalog: true },
  { name: 'รูปสินค้า Tasaki 2026', dir: 'Marketing team 2026 - รูปสินค้า Tasaki 2026' },
];
const SNAPSHOT_KEY = '__onedrive_snapshot';
const PENDING_KEY = '__onedrive_pending';
const JUNK = /^(\.DS_Store|Icon\r?|~\$.*|.*\.tmp|\..*)$/i;
const MAX_PDF_CHECKS = 5;

function walk(root, rel = '', out = {}) {
  let entries = [];
  try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (JUNK.test(e.name)) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(root, r, out);
    else {
      try {
        const st = fs.statSync(path.join(root, r));
        out[r] = `${st.size}|${Math.round(st.mtimeMs)}`;
      } catch {}
    }
  }
  return out;
}

const run = (bin, args) => new Promise((resolve, reject) => {
  execFile(bin, args, { maxBuffer: 64 * 1024 * 1024, timeout: 180000 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
});
// Thai vowel/tone marks come out of PDFs in either order (ั่ vs ่ั), so they're
// left out when comparing.
const THAI_MARKS = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g;
const words = (t) => String(t || '').normalize('NFC').replace(THAI_MARKS, '').toLowerCase().replace(/[()[\]{}:;,|"'“”]/g, ' ').split(/\s+/).filter(Boolean);
function wordDiff(a, b) {
  const count = (list) => list.reduce((m, k) => m.set(k, (m.get(k) || 0) + 1), new Map());
  const ca = count(words(a)); const cb = count(words(b));
  const only = (x, y) => [...x].filter(([k, v]) => v > (y.get(k) || 0)).map(([k]) => k);
  return { onlyA: only(ca, cb), onlyB: only(cb, ca) };
}
// The original spelling of a word, for showing her.
const original = (text, w) => String(text || '').replace(/[()[\]{}:;,|"'“”]/g, ' ').split(/\s+/).find((x) => x.normalize('NFC').replace(THAI_MARKS, '').toLowerCase() === w) || w;

// Reads a OneDrive PDF (this downloads it), then makes it online-only again
// with a tiny Swift helper (Finder's "Free Up Space"), compiled once.
const EVICT_SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'evictFile.swift');
const EVICT_BIN = path.join(os.tmpdir(), 'tasaki-evict-file');
async function evict(file) {
  if (!fs.existsSync(EVICT_BIN)) await run('/usr/bin/swiftc', ['-O', EVICT_SRC, '-o', EVICT_BIN]);
  // Right after reading, the file can still be "in use" for a few seconds.
  for (let i = 0; ; i += 1) {
    try { return await run(EVICT_BIN, [file]); } catch (e) {
      if (i >= 4) throw e;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}
// The dashboard runs under launchd, where reading an online-only file gives
// empty bytes instead of downloading it — so a helper downloads and copies it
// to a temp file first.
const COPY_SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'copyCloudFile.swift');
const COPY_BIN = path.join(os.tmpdir(), 'tasaki-copy-cloud-file');
async function oneDrivePdfText(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onedrive-pdf-'));
  const local = path.join(dir, 'c.pdf');
  try {
    if (!fs.existsSync(COPY_BIN)) await run('/usr/bin/swiftc', ['-O', COPY_SRC, '-o', COPY_BIN]);
    await run(COPY_BIN, [file, local]);
    return await run('/opt/homebrew/bin/pdftotext', ['-layout', local, '-']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await evict(file).catch((e) => console.error('onedrive evict:', e.message));
  }
}

const catNo = (t) => (String(t || '').match(/CAT\.?\s*NO\.?\s*[:.]?\s*([A-Z0-9][A-Z0-9.\-/]{6,})/i) || [])[1]?.replace(/[.\-]+$/, '').toUpperCase() || '';
// CAT.NO.TS.<model>-<YY><S|R>-<rev>: YY is the catalogue's year (26 = 2026).
const catYear = (no) => { const m = String(no || '').match(/-(\d{2})[SR]-\d+$/i); return m ? 2000 + Number(m[1]) : null; };
const noTag = (no) => (no ? `No. ${no} · ปี ${catYear(no) || 'ไม่ทราบ'}` : 'No. ไม่พบ');

const bkk = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
// Upload time of a website file, from the timestamp in its name (/manuals/<ms>-<hex>.pdf).
const webUploadedAt = (url) => { const m = String(url).match(/\/(\d{13})-[0-9a-f]+\.pdf$/i); return m ? new Date(Number(m[1])) : null; };

// Compares a changed OneDrive catalog PDF with the one the website uses.
// Returns the chat line, and — when the two differ — `ask`: the data for a
// "replace the website's file?" approval (see replaceWebCatalog).
export async function analyzeCatalog(pool, file, rel) {
  const name = path.basename(rel);
  let text = '';
  try { text = await oneDrivePdfText(file); } catch (e) { return { line: `   ↳ เปิดอ่าน PDF ไม่ได้ (${String(e.message).trim().split('\n').pop().slice(0, 120)})` }; }
  const odNo = catNo(text);
  const group = await groupByModelText(pool, `${name}\n${text.slice(0, 20000)}`).catch(() => null);
  if (!group) {
    // Only a catalogue from this year can be a new model; an older year is an old catalogue.
    const year = catYear(odNo);
    const nowYear = Number(new Date().toLocaleString('en-US', { timeZone: 'Asia/Bangkok', year: 'numeric' }));
    const verdict = year && year < nowYear
      ? `แคตตาล็อกเก่า (ปี ${year}) ไม่ใช่รุ่นใหม่`
      : year ? 'อาจเป็นรุ่นใหม่' : 'อาจเป็นรุ่นใหม่ หรือไม่ใช่ Catalog สินค้า';
    return { line: `   ↳ ไม่เจอรุ่นในไฟล์นี้บนเว็บ: ${verdict} (${noTag(odNo)})` };
  }
  const models = group.products.map((p) => p.model).join(', ');
  let webText = '';
  try { webText = await pdfText(group.manualUrl); } catch (e) { return { line: `   ↳ ตรงกับ ${models} บนเว็บ แต่เปิด Catalog บนเว็บไม่ได้ (${e.message.slice(0, 80)}) (${noTag(odNo)})` }; }
  const { onlyA, onlyB } = wordDiff(text, webText);
  if (words(text).length && !onlyA.length && !onlyB.length) return { line: `   ↳ ✅ เว็บใช้ไฟล์นี้แล้ว (${models}) (${noTag(odNo)})` };
  // Numbers first: a changed spec value is what matters most.
  const show = (list, src) => {
    const sorted = [...list.filter((w) => /\d/.test(w)), ...list.filter((w) => !/\d/.test(w))];
    return sorted.slice(0, 10).map((w) => original(src, w)).join(', ') + (sorted.length > 10 ? ` …(+${sorted.length - 10})` : '');
  };
  // The printed catalogue number (CAT.NO.TS-…-23S-01) is what says which
  // edition a file is — the dates only hint who changed last.
  const webNo = catNo(webText);
  const head = !odNo || !webNo
    ? `   ↳ ⚠️ เนื้อหาต่างจาก Catalog บนเว็บ (${models}) — ไฟล์นี้ ${noTag(odNo)} · บนเว็บ ${noTag(webNo)}`
    : odNo === webNo
      ? `   ↳ ⚠️ เลข Catalog เดียวกัน (${noTag(odNo)}) แต่เนื้อหาไม่ตรงกับบนเว็บ (${models})`
      : `   ↳ ⚠️ เลข Catalog ต่างกัน (${models}): ไฟล์นี้ ${noTag(odNo)} · บนเว็บ ${noTag(webNo)}`;
  const st = fs.statSync(file);
  const webAt = webUploadedAt(group.manualUrl);
  const when = `\n      แก้ใน OneDrive ${bkk(st.mtimeMs)} · ไฟล์บนเว็บอัปโหลด ${webAt ? bkk(webAt) : 'ไม่ทราบเวลา'}`
    + (webAt && webAt.getTime() > st.mtimeMs ? ' (ไฟล์บนเว็บใหม่กว่า เช็กก่อนอนุมัติ)' : '');
  const line = head + when
    + (onlyA.length ? `\n      ไฟล์ใน OneDrive มี: ${show(onlyA, text)}` : '')
    + (onlyB.length ? `\n      บนเว็บมี: ${show(onlyB, webText)}` : '');
  return {
    line,
    ask: {
      rel, file, sig: `${st.size}|${Math.round(st.mtimeMs)}`, manualUrl: group.manualUrl,
      products: group.products.map((p) => ({ id: p.id, model: p.model })),
      odNo, webNo, odAt: new Date(st.mtimeMs).toISOString(), webAt: webAt?.toISOString() || null,
      onlyOneDrive: onlyA.length ? show(onlyA, text) : '', onlyWeb: onlyB.length ? show(onlyB, webText) : '',
      summary: head.replace(/^\s*↳\s*/, ''),
    },
  };
}
export const compareCatalog = async (pool, file, rel) => (await analyzeCatalog(pool, file, rel)).line;

// She approved: put the OneDrive file on the website for the same products,
// then queue แคท to sync the specs from it straight away. Undo (↩️) puts the
// previous file back (revertCatalogTask, via result.uploaded + result.manualUrl).
export async function replaceWebCatalog(task, { prisma, pool, logEvent }) {
  const r = task.result || {};
  if (r.uploaded) return `เปลี่ยนไฟล์ไปแล้ว → ${r.uploaded.url}`;
  let st = null;
  try { st = fs.statSync(r.file); } catch {}
  if (!st) throw new Error('ไม่พบไฟล์นี้ใน OneDrive แล้ว');
  if (`${st.size}|${Math.round(st.mtimeMs)}` !== r.sig) throw new Error('ไฟล์ใน OneDrive ถูกแก้อีกแล้ว รอแจ้งเตือนรอบใหม่');
  const current = await pool.query('select id, model, "manualUrl" from "Product" where id = any($1) and "deletedAt" is null', [(r.products || []).map((p) => p.id)]);
  if (!current.rows.length || current.rows.some((x) => x.manualUrl !== r.manualUrl)) throw new Error('Catalog บนเว็บถูกเปลี่ยนไปแล้วหลังแจ้งเตือนนี้');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onedrive-up-'));
  const local = path.join(dir, path.basename(r.file));
  let out;
  try {
    if (!fs.existsSync(COPY_BIN)) await run('/usr/bin/swiftc', ['-O', COPY_SRC, '-o', COPY_BIN]);
    await run(COPY_BIN, [r.file, local]);
    out = await uploadFixedCatalog({ file: local, products: current.rows });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await evict(r.file).catch((e) => console.error('onedrive evict:', e.message));
  }
  await prisma.agentTask.update({ where: { id: task.id }, data: { result: { ...r, uploaded: { url: out.url, models: out.models, at: new Date().toISOString() } } } });
  const models = out.models.join(', ');
  const spec = await prisma.agentTask.create({ data: { agent: 'catalog', prompt: `ตรวจ Catalog: ${models} (ไฟล์ใหม่จาก OneDrive ที่หนิงอนุมัติ)`, input: { mode: 'daily', manualUrl: out.url, productIds: current.rows.map((x) => x.id) } } });
  await logEvent(prisma, 'catalog', `เปลี่ยน Catalog บนเว็บเป็นไฟล์จาก OneDrive แล้ว (${models}) กำลังซิงก์สเปกต่อ`, spec.id);
  return `เปลี่ยน Catalog บนเว็บเป็น ${path.basename(r.file)} แล้ว (${models}) และส่งให้แคทซิงก์สเปกต่อทันที`;
}

// One approval per differing file; an older question about the same file or
// products is closed (superseded, not rejected) so only the newest is asked.
async function askToReplace(prisma, ask, logEvent) {
  const ids = new Set(ask.products.map((p) => p.id));
  const older = await prisma.agentTask.findMany({ where: { agent: 'catalog', status: 'review', input: { path: ['mode'], equals: 'onedrive' } } });
  for (const t of older) {
    if (t.result?.rel !== ask.rel && !(t.result?.products || []).some((p) => ids.has(p.id))) continue;
    await prisma.agentTask.update({ where: { id: t.id }, data: { status: 'rejected', decidedAt: new Date(), result: { ...(t.result || {}), superseded: true } } });
  }
  const models = ask.products.map((p) => p.model).join(', ');
  const task = await prisma.agentTask.create({ data: {
    agent: 'catalog', status: 'review', prompt: `เปลี่ยน Catalog บนเว็บเป็นไฟล์ใน OneDrive? (${models})`,
    input: { mode: 'onedrive', rel: ask.rel }, result: { mode: 'onedrive', ...ask, reason: 'ไฟล์ใน OneDrive ต่างจากบนเว็บ' }, finishedAt: new Date(),
  } });
  await logEvent(prisma, 'catalog', `❓ ${ask.rel} ต่างจาก Catalog บนเว็บ (${models}) — ต้องการให้เปลี่ยนไฟล์บนเว็บเป็นไฟล์นี้ไหม? กด ✓ อนุมัติ แล้วแคทจะซิงก์สเปกต่อให้ทันที`, task.id, { kind: 'handoff', toAgent: 'you' });
}

export async function checkOneDrive(prisma, { pool, logEvent }) {
  if (!fs.existsSync(ONEDRIVE)) return;
  const now = {};
  for (const w of WATCHED) {
    const root = path.join(ONEDRIVE, w.dir);
    if (!fs.existsSync(root)) continue;
    for (const [rel, sig] of Object.entries(walk(root))) now[`${w.dir}/${rel}`] = sig;
  }
  if (!Object.keys(now).length) return;
  const read = async (key) => {
    const row = await prisma.agentSetting.findUnique({ where: { agent: key } });
    try { return row ? JSON.parse(row.rules) : null; } catch { return null; }
  };
  const save = (key, value) => {
    const rules = JSON.stringify(value);
    return prisma.agentSetting.upsert({ where: { agent: key }, create: { agent: key, rules }, update: { rules } });
  };
  const prev = await read(SNAPSHOT_KEY);
  if (!prev) { await save(SNAPSHOT_KEY, now); return; } // first look: just remember what's there

  const diff = { added: [], changed: [], removed: [] };
  for (const [k, sig] of Object.entries(now)) {
    if (!(k in prev)) diff.added.push(k);
    else if (prev[k] !== sig) diff.changed.push(k);
  }
  for (const k of Object.keys(prev)) if (!(k in now)) diff.removed.push(k);
  const changedKeys = [...diff.added, ...diff.changed, ...diff.removed];
  // Wait one more minute after the last change so an upload in progress is
  // reported once, as a whole.
  const sig = JSON.stringify(changedKeys.map((k) => `${k}=${now[k] || '-'}`).sort());
  if (!changedKeys.length) { await save(PENDING_KEY, null); return; }
  const pending = await read(PENDING_KEY);
  if (pending !== sig) { await save(PENDING_KEY, sig); return; }
  await save(PENDING_KEY, null);
  await save(SNAPSHOT_KEY, now);

  for (const w of WATCHED) {
    const mine = (list) => list.filter((k) => k.startsWith(`${w.dir}/`)).map((k) => k.slice(w.dir.length + 1));
    const added = mine(diff.added); const changed = mine(diff.changed); const removed = mine(diff.removed);
    if (!added.length && !changed.length && !removed.length) continue;
    const lines = [];
    const asks = [];
    let pdfChecks = 0;
    const show = async (icon, list, canCheck) => {
      for (const rel of list.slice(0, 15)) {
        lines.push(`${icon} ${rel}`);
        if (canCheck && w.catalog && /\.pdf$/i.test(rel) && pool && pdfChecks < MAX_PDF_CHECKS) {
          pdfChecks += 1;
          const res = await analyzeCatalog(pool, path.join(ONEDRIVE, w.dir, rel), rel).catch((e) => ({ line: `   ↳ ตรวจเทียบไม่ได้ (${e.message.slice(0, 80)})` }));
          lines.push(res.line);
          if (res.ask) asks.push(res.ask);
        }
      }
      if (list.length > 15) lines.push(`   … และอีก ${list.length - 15} ไฟล์`);
    };
    await show('🆕', added, true);
    await show('✏️', changed, true);
    await show('🗑', removed, false);
    const summary = [added.length && `ใหม่ ${added.length}`, changed.length && `แก้ ${changed.length}`, removed.length && `ลบ ${removed.length}`].filter(Boolean).join(' · ');
    await logEvent(prisma, 'catalog', `📂 OneDrive "${w.name}" มีไฟล์เปลี่ยน (${summary}):\n${lines.join('\n')}`, null, { kind: 'handoff', toAgent: 'you' });
    for (const ask of asks) await askToReplace(prisma, ask, logEvent);
  }
}
