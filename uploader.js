#!/usr/bin/env node
/*
 * ════════════════════════════════════════════════════════════════
 *   מעלה ברקע ל-Cloudflare – רץ במק כ-LaunchAgent
 *   ממשיך גם כשסוגרים את הדפדפן, אחרי שינה ואחרי נפילת אינטרנט
 *   התקנה: דף הניהול ← הגדרות ← "חיבור המק"
 * ════════════════════════════════════════════════════════════════
 */
'use strict';
const VERSION = '1.4.0';
const UPDATE_URL = 'https://yisphoto.github.io/galleries/uploader.js';

const fs = require('fs'), fsp = fs.promises, path = require('path'), os = require('os'), http = require('http'), https = require('https');
const { execFile } = require('child_process');
const crypto = require('crypto');

const DIR = process.env.YIS_DIR || path.join(os.homedir(), 'Library', 'Application Support', 'YisUploader');
const CFG_F = path.join(DIR, 'config.json'), Q_F = path.join(DIR, 'queue.json'), TMP = path.join(DIR, 'tmp'), LOG_F = path.join(DIR, 'uploader.log');
const PORT = +(process.env.YIS_PORT || 47321);
const IMG_RX = /\.(jpe?g|png|webp)$/i;
const MAC = process.platform === 'darwin';

let CFG = {}, Q = { jobs: [] }, PUB = '';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const natCmp = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const rid = n => { const c = 'abcdefghijkmnpqrstuvwxyz23456789', b = crypto.randomBytes(n); let s = ''; for (const x of b) s += c[x % c.length]; return s; };

/* ───── לוג ───── */
function log(...a) {
  const line = new Date().toISOString() + ' ' + a.map(x => (x instanceof Error ? x.stack || x.message : typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n';
  try {
    const st = fs.existsSync(LOG_F) ? fs.statSync(LOG_F) : null;
    if (st && st.size > 2e6) fs.renameSync(LOG_F, LOG_F + '.old');
    fs.appendFileSync(LOG_F, line);
  } catch (e) {}
  if (process.env.YIS_DEBUG) process.stdout.write(line);
}

/* ───── קבצים ───── */
async function writeJson(f, o) {
  const tmp = f + '.' + process.pid + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(o, null, 1), { mode: 0o600 });
  await fsp.rename(tmp, f);
}
let saveChain = Promise.resolve();
const saveQueue = () => (saveChain = saveChain.then(() => writeJson(Q_F, Q)).catch(e => log('save queue', e)));

/* ───── שרת הגלריות (Apps Script) ───── */
async function api(fn, ...args) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 60000);
  try {
    const r = await fetch(CFG.api, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ fn, args: [CFG.token, ...args] }), signal: ctl.signal, redirect: 'follow' });
    const j = await r.json();
    if (!j.ok) { const e = new Error(j.error || 'error'); e.server = true; throw e; }
    return j.result;
  } finally { clearTimeout(t); }
}

/* ───── תמונות: גרסת צפייה (2048) וממוזער (800) ───── */
function run(cmd, args) {
  return new Promise((res, rej) => execFile(cmd, args, { maxBuffer: 1 << 24 }, (e, out, err) => e ? rej(new Error(cmd + ': ' + (err || e.message))) : res(String(out))));
}
function exifOrientation(buf) {
  // קורא את כיוון הצילום מתוך JPEG (EXIF), כדי לדעת אם להחליף רוחב וגובה
  try {
    if (buf[0] !== 0xFF || buf[1] !== 0xD8) return 1;
    let i = 2;
    while (i < buf.length - 4) {
      if (buf[i] !== 0xFF) return 1;
      const m = buf[i + 1], len = buf.readUInt16BE(i + 2);
      if (m === 0xE1 && buf.toString('ascii', i + 4, i + 8) === 'Exif') {
        const t = i + 10, le = buf.toString('ascii', t, t + 2) === 'II';
        const r16 = o => le ? buf.readUInt16LE(o) : buf.readUInt16BE(o), r32 = o => le ? buf.readUInt32LE(o) : buf.readUInt32BE(o);
        const ifd = t + r32(t + 4), n = r16(ifd);
        for (let k = 0; k < n; k++) { const e = ifd + 2 + k * 12; if (r16(e) === 0x0112) return r16(e + 8); }
        return 1;
      }
      if (m === 0xDA) return 1;
      i += 2 + len;
    }
  } catch (e) {}
  return 1;
}
async function prepImage(file, outBase) {
  const p = outBase + '-p.jpg', t = outBase + '-t.jpg';
  let w, h;
  if (MAC) {
    const info = await run('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file]);
    w = +(info.match(/pixelWidth:\s*(\d+)/) || [])[1]; h = +(info.match(/pixelHeight:\s*(\d+)/) || [])[1];
    if (!w || !h) throw new Error('לא הצלחתי לקרוא את התמונה');
    const max = Math.max(w, h);
    await run('sips', [...(max > 2048 ? ['-Z', '2048'] : []), '-s', 'format', 'jpeg', '-s', 'formatOptions', '86', file, '--out', p]);
    await run('sips', ['-Z', '800', '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', p, '--out', t]);
  } else {
    // לבדיקות מחוץ למק
    const out = await run('python3', ['-c', `
import sys
from PIL import Image, ImageOps
im = ImageOps.exif_transpose(Image.open(sys.argv[1])).convert('RGB')
W, H = im.size
a = im.copy(); a.thumbnail((2048, 2048)); a.save(sys.argv[2], quality=86)
b = a.copy(); b.thumbnail((800, 800)); b.save(sys.argv[3], quality=80)
print(W, H)`, file, p, t]);
    [w, h] = out.trim().split(' ').map(Number);
    return { w, h, p, t };
  }
  const head = Buffer.alloc(65536);
  const fh = await fsp.open(file, 'r'); try { await fh.read(head, 0, 65536, 0); } finally { await fh.close(); }
  if (exifOrientation(head) >= 5) [w, h] = [h, w];
  return { w, h, p, t };
}

/* ───── סריקת תיקייה: תת-תיקייה ראשונה = פרק בגלריה ───── */
async function scanFolder(root) {
  const files = [];
  async function walk(dir, rel) {
    const ents = await fsp.readdir(dir, { withFileTypes: true });
    for (const e of ents) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name), r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) await walk(full, r);
      else if (e.isFile() && IMG_RX.test(e.name)) {
        const st = await fsp.stat(full);
        const parts = r.split('/');
        files.push({ rel: r, name: e.name, sec: parts.length >= 2 ? parts[0] : '', size: st.size });
      }
    }
  }
  await walk(root, '');
  files.sort((a, b) => natCmp(a.sec, b.sec) || natCmp(a.name, b.name));
  return files;
}

/* ───── ניהול התור ───── */
function jobSummary(j) {
  const done = j.files.filter(f => f.st === 'done'), failed = j.files.filter(f => f.st === 'failed');
  return {
    id: j.id, galleryId: j.galleryId, title: j.title, folder: j.folder, state: j.state, n: j.files.length, done: done.length, failed: failed.length,
    bytes: done.reduce((a, f) => a + f.size, 0) + (j._live || 0), total: j.files.reduce((a, f) => a + f.size, 0), cur: j._cur || '', speed: j._speed || 0,
    created: j.created, error: j.error || '',
  };
}
async function filesFromList(list) {
  const out = [];
  for (const p of list) {
    if (!IMG_RX.test(p)) continue;
    const st = await fsp.stat(p).catch(() => null);
    if (st && st.isFile()) out.push({ rel: path.basename(p), abs: p, name: path.basename(p), sec: '', size: st.size });
  }
  out.sort((a, b) => natCmp(a.name, b.name));
  return out;
}
async function addJob(o) {
  const list = Array.isArray(o.files) ? o.files.map(String) : null;
  const folder = list ? path.dirname(list[0] || '') : String(o.path || '');
  if (!list && (!folder || !fs.existsSync(folder))) throw new Error('התיקייה לא נמצאה');
  const files = list ? await filesFromList(list) : await scanFolder(folder);
  if (!files.length) throw new Error('לא נמצאו תמונות JPG/PNG בתיקייה');
  const job = {
    id: rid(10), galleryId: String(o.galleryId || ''), title: String(o.title || path.basename(folder)), folder,
    files: files.map(f => Object.assign(f, { fid: rid(11), st: 'pending' })), state: 'queued', created: new Date().toISOString(),
  };
  Q.jobs.push(job);
  await saveQueue();
  log('job added', job.id, job.title, files.length, 'files');
  kick();
  return jobSummary(job);
}
function command(id, cmd) {
  const j = Q.jobs.find(x => x.id === id);
  if (!j) throw new Error('not found');
  if (cmd === 'pause' && (j.state === 'uploading' || j.state === 'queued')) j.state = 'paused';
  else if (cmd === 'resume' && (j.state === 'paused' || j.state === 'error' || j.state === 'stopped')) { j.state = 'queued'; j.error = ''; j.files.forEach(f => { if (f.st === 'failed') { f.st = 'pending'; f.tries = 0; } }); }
  else if (cmd === 'stop' && j.state !== 'done') { j.state = 'stopped'; abortAll(j); }
  else if (cmd === 'remove' && j.state !== 'uploading') Q.jobs = Q.jobs.filter(x => x !== j);
  saveQueue(); report(j).catch(() => {}); kick();
  return jobSummary(j);
}

/* ───── הגבלת מהירות: לא לחנוק את האינטרנט בבית בזמן העלאה ───── */
// בתחילת כל העלאה מודדים את המהירות המלאה, ואז מגבילים ל-70% ממנה, כדי שיישאר רוחב פס לטלפונים ולשאר המכשירים
const LIM = {
  rate: 0, allowance: 0, t: Date.now(), sent: 0,
  async take(n) {
    this.sent += n;
    if (!this.rate) return;
    for (;;) {
      const now = Date.now();
      this.allowance = Math.min(this.rate, this.allowance + (now - this.t) / 1000 * this.rate); this.t = now;
      if (this.allowance >= n) { this.allowance -= n; return; }
      await sleep(Math.max(5, Math.ceil((n - this.allowance) / this.rate * 1000)));
    }
  },
};
function calibrate() {
  if (CFG.maxMBps > 0) { LIM.rate = CFG.maxMBps * 1e6; return; }
  if (CFG.maxMBps === 0) { LIM.rate = 0; return; } // 0 = בלי הגבלה
  LIM.rate = 0;
  const s0 = LIM.sent, t0 = Date.now();
  setTimeout(() => {
    const measured = (LIM.sent - s0) / ((Date.now() - t0) / 1000);
    if (measured > 0) { LIM.rate = Math.max(250e3, measured * (CFG.share || 0.7)); log('speed', (measured / 1e6).toFixed(2), 'MB/s → limit', (LIM.rate / 1e6).toFixed(2)); }
  }, 25000).unref();
}

/* ───── העלאה ───── */
const ACTIVE = new Map(); // job id -> Set(AbortController)
function abortAll(j) { const s = ACTIVE.get(j.id); if (s) s.forEach(c => { try { c.abort(); } catch (e) {} }); }
function put(j, url, buf, type) {
  if (!ACTIVE.has(j.id)) ACTIVE.set(j.id, new Set());
  return new Promise((resolve, reject) => {
    const u = new URL(url), mod = u.protocol === 'https:' ? https : http;
    let done = false;
    const fin = (e) => { if (done) return; done = true; ACTIVE.get(j.id).delete(ctl); e ? reject(e) : resolve(); };
    const req = mod.request(u, { method: 'PUT', headers: { 'Content-Type': type, 'Content-Length': buf.length }, timeout: 120000 }, r => {
      r.resume();
      r.on('end', () => { if (r.statusCode < 300) fin(); else fin(Object.assign(new Error('Cloudflare ' + r.statusCode), { status: r.statusCode })); });
      r.on('error', e => fin(e));
    });
    const ctl = { abort: () => req.destroy(new Error('aborted')) };
    ACTIVE.get(j.id).add(ctl);
    req.on('error', e => fin(e));
    req.on('timeout', () => req.destroy(new Error('timeout')));
    (async () => {
      for (let o = 0; o < buf.length; o += 65536) {
        const c = buf.subarray(o, o + 65536);
        await LIM.take(c.length);
        if (done) return;
        if (!req.write(c)) await new Promise(r => req.once('drain', r));
      }
      req.end();
    })().catch(e => req.destroy(e));
  });
}
const isNetErr = e => !e.status && !e.server; // נפילת רשת/שינה – מנסים שוב בלי הגבלה
async function getManifest(base) {
  try {
    const r = await fetch(base + 'manifest.json?t=' + Date.now(), { cache: 'no-store' });
    if (r.ok) return await r.json();
  } catch (e) {}
  return { v: 1, sections: [] };
}

let running = false, wake = null;
function kick() { if (wake) { wake(); wake = null; } }
async function loop() {
  for (;;) {
    const j = Q.jobs.find(x => x.state === 'uploading') || Q.jobs.find(x => x.state === 'queued');
    if (!j) { await new Promise(r => { wake = r; setTimeout(r, 30000); }); continue; }
    try { await runJob(j); }
    catch (e) { log('job error', j.id, e); if (isNetErr(e)) await sleep(15000); else { j.state = 'error'; j.error = e.message; saveQueue(); } }
  }
}

async function runJob(j) {
  j.state = 'uploading'; j.started = j.started || new Date().toISOString(); saveQueue();
  calibrate();
  const info = await api('adminR2Presign', j.galleryId, [], true);
  const base = info.base, gid = info.gid;
  const man = await getManifest(base);
  man.sections = man.sections || [];
  const have = new Set();
  man.sections.forEach(s => (s.items || []).forEach(i => have.add((s.title || '') + '/' + i.n)));
  // תמונות שכבר בגלריה (העלאה קודמת) מסומנות כגמורות
  j.files.forEach(f => { if (f.st === 'pending' && have.has(f.sec + '/' + f.name)) f.st = 'done'; });
  const secOf = title => { let s = man.sections.find(x => (x.title || '') === title); if (!s) { s = { title, items: [] }; man.sections.push(s); } return s; };
  let dirty = 0, manChain = Promise.resolve();
  // תמונות שעלו לפני הפעלה מחדש אבל עוד לא נרשמו ברשימת הגלריה – נרשמות עכשיו
  const ids = new Set(); man.sections.forEach(s => (s.items || []).forEach(i => ids.add(i.id)));
  j.files.forEach(f => {
    const id = 'r-' + gid + '-' + f.fid;
    if (f.st === 'done' && f.w && !ids.has(id)) { secOf(f.sec).items.push({ id, n: f.name, w: f.w, h: f.h, e: (f.name.split('.').pop() || 'jpg').toLowerCase(), s: f.size }); dirty++; }
  });
  const saveManifest = () => (manChain = manChain.then(async () => {
    man.sections.forEach(s => s.items.sort((a, b) => natCmp(a.n, b.n)));
    man.sections.sort((a, b) => (a.title ? 1 : 0) - (b.title ? 1 : 0) || natCmp(a.title || '', b.title || ''));
    man.updated = new Date().toISOString();
    for (let a = 1; ; a++) {
      try { const r = await api('adminR2Presign', j.galleryId, [], true); await put(j, r.manifest, Buffer.from(JSON.stringify(man)), 'application/json'); dirty = 0; return; }
      catch (e) { if (a > 50 || (!isNetErr(e) && a > 4)) throw e; await sleep(Math.min(60000, 2000 * a)); }
    }
  }).catch(e => log('manifest', e)));

  const t0 = Date.now(); let sentAtStart = j.files.filter(f => f.st === 'done').reduce((a, f) => a + f.size, 0), sent = 0;
  const repT = setInterval(() => { j._speed = (Date.now() - t0) > 3000 ? Math.round(sent / ((Date.now() - t0) / 1000)) : 0; report(j).catch(() => {}); }, 6000);
  report(j, true).catch(() => {});
  await fsp.mkdir(TMP, { recursive: true });

  const urls = {};
  const presign = async files => {
    const r = await api('adminR2Presign', j.galleryId, files.map(f => ({ fid: f.fid, ext: (f.name.split('.').pop() || 'jpg').toLowerCase() })), false);
    r.files.forEach(x => { urls[x.fid] = Object.assign(x, { at: Date.now() }); });
  };

  const worker = async () => {
    for (;;) {
      if (j.state !== 'uploading') return;
      const f = j.files.find(x => x.st === 'pending' && !x._busy);
      if (!f) return;
      f._busy = true; j._cur = f.name;
      const full = f.abs || path.join(j.folder, f.rel), tmpBase = path.join(TMP, j.id + '-' + f.fid);
      try {
        for (let a = 1; ; a++) {
          try {
            if (j.state !== 'uploading') return;
            if (!fs.existsSync(full)) throw Object.assign(new Error('הקובץ לא נמצא (אולי הדיסק נותק?)'), { status: 404 });
            const img = await prepImage(full, tmpBase);
            if (!urls[f.fid] || Date.now() - urls[f.fid].at > 45 * 60000) {
              const batch = [f].concat(j.files.filter(x => x.st === 'pending' && !x._busy && !urls[x.fid]).slice(0, 15));
              await presign(batch);
            }
            const u = urls[f.fid], ext = (f.name.split('.').pop() || 'jpg').toLowerCase();
            const type = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
            await put(j, u.t, await fsp.readFile(img.t), 'image/jpeg');
            await put(j, u.p, await fsp.readFile(img.p), 'image/jpeg');
            await put(j, u.o, await fsp.readFile(full), type);
            f.st = 'done'; f.w = img.w; f.h = img.h; sent += f.size;
            secOf(f.sec).items.push({ id: 'r-' + gid + '-' + f.fid, n: f.name, w: img.w, h: img.h, e: ext, s: f.size });
            if (++dirty >= 10) saveManifest();
            saveQueue();
            break;
          } catch (e) {
            if (j.state !== 'uploading') return;
            if (e.status === 403) delete urls[f.fid]; // פג תוקף הכתובת החתומה
            if (isNetErr(e)) { log('net retry', f.name, e.message); await sleep(Math.min(60000, 3000 * a)); continue; }
            if (a >= 5) { f.st = 'failed'; f.err = e.message; log('failed', f.rel, e.message); saveQueue(); break; }
            await sleep(2000 * a);
          }
        }
      } finally {
        f._busy = false;
        fsp.rm(tmpBase + '-p.jpg', { force: true }).catch(() => {}); fsp.rm(tmpBase + '-t.jpg', { force: true }).catch(() => {});
      }
    }
  };
  try {
    await Promise.all([worker(), worker()]);
  } finally {
    clearInterval(repT); j._cur = ''; j._speed = 0;
    if (dirty) await saveManifest(); else await manChain;
  }
  if (j.state === 'uploading') {
    const failed = j.files.filter(f => f.st === 'failed').length;
    j.state = failed && failed === j.files.length ? 'error' : 'done';
    j.finished = new Date().toISOString();
    try { await api('adminR2Done', j.galleryId); } catch (e) { log('done call', e); }
    notify(j.state === 'done' ? `ההעלאה הסתיימה: ${j.title}` : `ההעלאה נכשלה: ${j.title}`, failed ? `${failed} תמונות לא עלו` : `${j.files.length} תמונות`);
  }
  saveQueue();
  await report(j).catch(() => {});
  void sentAtStart;
}

/* ───── דיווח לדף ההעלאות + קבלת פקודות מהטלפון ───── */
async function report(j, first) {
  if (!CFG.token) return;
  const s = jobSummary(j);
  const map = { queued: 'paused', uploading: 'uploading', paused: 'paused', done: 'done', stopped: 'stopped', error: 'error' };
  const r = await api('adminUpReport', { uid: j.id, device: CFG.device || os.hostname(), galleryId: j.galleryId, title: j.title, done: s.done, n: s.n,
    bytes: s.bytes, total: s.total, speed: s.speed, failed: s.failed, cur: s.cur, state: map[j.state] || 'uploading', started: j.started || j.created, first: !!first });
  if (r && r.cmd) { log('remote cmd', j.id, r.cmd); command(j.id, r.cmd); }
}
// גם עבודות מושהות מדווחות מדי פעם, כדי שאפשר יהיה לחדש אותן מהטלפון
setInterval(() => { Q.jobs.filter(j => j.state === 'paused' || j.state === 'queued').slice(-3).forEach(j => report(j).catch(() => {})); }, 25000).unref();

function notify(title, msg) {
  if (!MAC) return;
  const q = s => String(s).replace(/["\\]/g, ' ');
  execFile('osascript', ['-e', `display notification "${q(msg)}" with title "${q(title)}"`], () => {});
}

/* ───── שרת מקומי: דף הניהול (באותו מק) מדבר איתו ───── */
function allowed(origin) { return origin && (['https://yisphoto.github.io'].concat(CFG.origins || [])).includes(origin); }
function pickFolder() {
  if (process.env.YIS_PICK_PATH) return Promise.resolve(process.env.YIS_PICK_PATH); // לבדיקות
  if (!MAC) return Promise.reject(new Error('בחירת תיקייה זמינה רק במק'));
  const js = `const a = Application.currentApplication(); a.includeStandardAdditions = true; a.activate();
    a.chooseFolder({ withPrompt: 'בחרו את תיקיית התמונות להעלאה' }).toString();`;
  return run('osascript', ['-l', 'JavaScript', '-e', js]).then(s => s.trim(), e => { if (/-128/.test(e.message)) return ''; throw e; });
}
function pickFiles() {
  if (process.env.YIS_PICK_FILES) return Promise.resolve(process.env.YIS_PICK_FILES.split('|')); // לבדיקות
  if (!MAC) return Promise.reject(new Error('בחירת קבצים זמינה רק במק'));
  const js = `const a = Application.currentApplication(); a.includeStandardAdditions = true; a.activate();
    const r = a.chooseFile({ withPrompt: 'בחרו תמונות להעלאה', multipleSelectionsAllowed: true });
    (Array.isArray(r) ? r : [r]).map(x => x.toString()).join('\\n');`;
  return run('osascript', ['-l', 'JavaScript', '-e', js]).then(s => s.split('\n').map(x => x.trim()).filter(Boolean), e => { if (/-128/.test(e.message)) return []; throw e; });
}
function startServer() {
  const srv = http.createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    const send = (code, obj) => {
      const h = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
      if (allowed(origin)) Object.assign(h, { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Private-Network': 'true', 'Vary': 'Origin' });
      res.writeHead(code, h); res.end(obj === undefined ? '' : JSON.stringify(obj));
    };
    if (origin && !allowed(origin)) return send(403, { error: 'origin' });
    if (req.method === 'OPTIONS') return send(204);
    let body = '';
    for await (const c of req) { body += c; if (body.length > 1e5) return send(413, { error: 'big' }); }
    let b = {}; try { b = body ? JSON.parse(body) : {}; } catch (e) {}
    try {
      const u = req.url.split('?')[0];
      if (u === '/status') return send(200, { ok: true, version: VERSION, limitMBps: +(LIM.rate / 1e6).toFixed(2), device: CFG.device || os.hostname(), connected: !!CFG.token, jobs: Q.jobs.slice(-30).map(jobSummary) });
      if (req.method !== 'POST') return send(404, { error: 'not found' });
      if (u === '/pick') {
        const p = await pickFolder();
        if (!p) return send(200, { cancelled: true });
        const files = await scanFolder(p);
        const secs = [...new Set(files.map(f => f.sec).filter(Boolean))];
        return send(200, { path: p, name: path.basename(p), count: files.length, bytes: files.reduce((a, f) => a + f.size, 0), sections: secs });
      }
      if (u === '/pick-files') {
        const list = await pickFiles();
        if (!list.length) return send(200, { cancelled: true });
        const files = await filesFromList(list);
        return send(200, { files: files.map(f => f.abs), name: files.length + ' קבצים', count: files.length, bytes: files.reduce((a, f) => a + f.size, 0), sections: [] });
      }
      if (u === '/add') return send(200, await addJob(b));
      if (u === '/cmd') return send(200, command(String(b.id || ''), String(b.cmd || '')));
      return send(404, { error: 'not found' });
    } catch (e) {
      log('local api', e);
      return send(500, { error: /EPERM|EACCES/.test(e.message) ? 'אין הרשאה לתיקייה. ראו "גישה מלאה לדיסק" בהוראות ההתקנה' : e.message });
    }
  });
  srv.on('error', e => { log('server', e); if (e.code === 'EADDRINUSE') { log('another uploader is running – exiting'); process.exit(0); } });
  srv.listen(PORT, '127.0.0.1', () => log('listening on', PORT));
}

/* ───── התראות לכל המכשירים (Web Push, RFC 8291 + VAPID) ───── */
const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
let EMAIL = '';
function vapidKeys() {
  if (!CFG.vapid) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    CFG.vapid = { priv: privateKey.export({ format: 'jwk' }), pub: b64u(publicKey.export({ format: 'der', type: 'spki' }).subarray(-65)) };
    try { fs.writeFileSync(CFG_F, JSON.stringify(CFG, null, 1), { mode: 0o600 }); } catch (e) { log('save vapid', e); }
  }
  return CFG.vapid;
}
function vapidAuth(endpoint) {
  const v = vapidKeys(), aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:' + (EMAIL || 'admin@example.com') }));
  const key = crypto.createPrivateKey({ key: v.priv, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${v.pub}`;
}
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
function encryptPush(sub, payload) {
  const ua = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const as = ecdh.getPublicKey(), shared = ecdh.computeSecret(ua);
  const ikm = hmac(hmac(auth, shared), Buffer.concat([Buffer.from('WebPush: info\0'), ua, as, Buffer.from([1])]));
  const salt = crypto.randomBytes(16), prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([as.length]), as, ct]);
}
async function sendPush(sub, msg) {
  const body = encryptPush(sub, JSON.stringify(msg));
  const r = await fetch(sub.endpoint, { method: 'POST', body, headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high', Authorization: vapidAuth(sub.endpoint), ...(msg.tag ? { Topic: String(msg.tag).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) } : {}) } });
  return r.status;
}
async function pushLoop() {
  if (!CFG.token) return;
  try {
    const r = await api('pushPull');
    if (!r.queue.length || !r.subs.length) return;
    const dead = [];
    for (const msg of r.queue) for (const sub of r.subs) {
      try { const st = await sendPush(sub, msg); if (st === 404 || st === 410) dead.push(sub.endpoint); else if (st >= 300) log('push', st, sub.endpoint.slice(0, 40)); }
      catch (e) { log('push err', e.message); }
    }
    if (dead.length) await api('pushDrop', [...new Set(dead)]);
    log('pushed', r.queue.length, 'msgs to', r.subs.length, 'devices');
  } catch (e) { if (!isNetErr(e)) log('pushPull', e.message); }
}

/* ───── שליטה מרחוק: הטלפון מבקש דרך השרת, המק עונה ───── */
async function remoteLs(p) {
  const home = os.homedir();
  if (!p) {
    const roots = [['בית', home], ['שולחן העבודה', path.join(home, 'Desktop')], ['תמונות', path.join(home, 'Pictures')], ['הורדות', path.join(home, 'Downloads')], ['מסמכים', path.join(home, 'Documents')]];
    try { for (const v of await fsp.readdir('/Volumes')) if (!v.startsWith('.') && v !== 'Macintosh HD') roots.push(['כונן: ' + v, path.join('/Volumes', v)]); } catch (e) {}
    return { path: '', name: 'המק', parent: null, dirs: roots.filter(r => fs.existsSync(r[1])).map(r => ({ name: r[0], path: r[1] })), images: 0 };
  }
  p = path.resolve(String(p));
  const ents = await fsp.readdir(p, { withFileTypes: true });
  const dirs = [], imgs = [];
  for (const e of ents) {
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory()) dirs.push({ name: e.name, path: path.join(p, e.name) });
    else if (IMG_RX.test(e.name)) imgs.push(e.name);
  }
  dirs.sort((a, b) => natCmp(a.name, b.name));
  const parent = path.dirname(p) === p ? '' : path.dirname(p);
  return { path: p, name: path.basename(p) || p, parent, dirs: dirs.slice(0, 500), more: Math.max(0, dirs.length - 500), images: imgs.length };
}
async function remoteHandle(r) {
  const a = r.args || {};
  if (r.op === 'ls') return remoteLs(a.path);
  if (r.op === 'scan') {
    const files = await scanFolder(String(a.path));
    const secs = [...new Set(files.map(f => f.sec).filter(Boolean))];
    return { path: String(a.path), name: path.basename(String(a.path)), count: files.length, bytes: files.reduce((x, f) => x + f.size, 0), sections: secs };
  }
  if (r.op === 'add') return addJob({ galleryId: a.galleryId, title: a.title, path: a.path });
  throw new Error('bad op');
}
let rmFast = 0;
async function remoteLoop() {
  if (CFG.token) {
    try {
      const { reqs } = await api('remotePull');
      for (const r of reqs) {
        rmFast = Date.now() + 180000;
        let out;
        try { out = { ok: true, data: await remoteHandle(r) }; }
        catch (e) { out = { error: /EPERM|EACCES/.test(e.message) ? 'אין הרשאה לתיקייה הזו במק ("גישה מלאה לדיסק")' : /ENOENT/.test(e.message) ? 'התיקייה לא נמצאה' : e.message }; }
        log('remote', r.op, out.error || 'ok');
        await api('remoteDone', r.id, out).catch(e => log('remoteDone', e.message));
      }
    } catch (e) { if (!isNetErr(e)) log('remotePull', e.message); }
  }
  setTimeout(remoteLoop, Date.now() < rmFast ? 1500 : 12000).unref();
}

/* ───── עדכון עצמי ───── */
const vnum = v => String(v).split('.').map(n => +n || 0).reduce((a, n) => a * 1000 + n, 0);
async function selfUpdate() {
  if (process.env.YIS_NO_UPDATE) return;
  try {
    const r = await fetch(UPDATE_URL + '?t=' + Date.now());
    if (!r.ok) return;
    const src = await r.text();
    const m = src.match(/const VERSION = '([\d.]+)'/);
    if (!m || vnum(m[1]) <= vnum(VERSION) || !src.includes('YisUploader')) return;
    if (Q.jobs.some(j => j.state === 'uploading')) return; // לא באמצע העלאה
    await fsp.writeFile(__filename + '.new', src);
    await fsp.rename(__filename + '.new', __filename);
    log('updated to', m[1], '– restarting');
    process.exit(0); // LaunchAgent מפעיל מחדש
  } catch (e) { log('update check', e.message); }
}

/* ───── הפעלה ───── */
async function main() {
  await fsp.mkdir(DIR, { recursive: true });
  try { CFG = JSON.parse(await fsp.readFile(CFG_F, 'utf8')); } catch (e) { log('no config', e.message); }
  try { Q = JSON.parse(await fsp.readFile(Q_F, 'utf8')); } catch (e) { Q = { jobs: [] }; }
  // אחרי הפעלה מחדש: מה שהיה באמצע ממשיך מאיפה שעצר
  Q.jobs.forEach(j => { j.files.forEach(f => { delete f._busy; }); });
  // ניקוי עבודות ישנות שהסתיימו (מעל 30 יום)
  const old = Date.now() - 30 * 864e5;
  Q.jobs = Q.jobs.filter(j => !(j.state === 'done' && new Date(j.finished || j.created).getTime() < old));
  log('start', VERSION, Q.jobs.length, 'jobs');
  startServer();
  if (CFG.token) {
    for (let a = 1; ; a++) {
      try { const h = await api('deviceHello', { version: VERSION }); PUB = h.pub; EMAIL = h.email || ''; if (h.name && !CFG.device) CFG.device = h.name; break; }
      catch (e) { log('hello', e.message); if (e.server && /auth/.test(e.message)) { log('device token rejected'); break; } await sleep(Math.min(60000, 5000 * a)); }
    }
  }
  setInterval(selfUpdate, 1800e3).unref(); setTimeout(selfUpdate, 60e3).unref();
  if (CFG.token) {
    api('pushSetup', vapidKeys().pub).catch(e => log('pushSetup', e.message));
    setInterval(pushLoop, 20000).unref(); setTimeout(pushLoop, 5000).unref();
    setTimeout(remoteLoop, 3000);
  }
  loop();
}
process.on('unhandledRejection', e => log('unhandled', e));
if (require.main === module) main();
module.exports = { remoteLs, remoteHandle, scanFolder, exifOrientation, addJob, command, jobSummary, encryptPush, vapidAuth, _q: () => Q, _setCfg: c => { CFG = c; } };
