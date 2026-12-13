/**
 * ════════════════════════════════════════════════════════════════
 *   גלריות ללקוחות — על בסיס Google Drive
 *   Client photo galleries powered by Google Drive + Apps Script
 * ════════════════════════════════════════════════════════════════
 *
 *   ⚠ חובה לפני הפריסה: כתבו כאן סיסמת ניהול משלכם (לפחות 6 תווים).
 *     אפשר לשנות אותה אחר כך גם מתוך מסך ההגדרות.
 */
const ADMIN_PASSWORD = 'CHANGE_ME'; // בשרת עצמו נשארת הסיסמה שלך – העדכון האוטומטי לא נוגע בשורה הזו
const CODE_VERSION = '2026-12-13.3';

/* ───────── הגדרות מתקדמות (לא חובה לגעת) ───────── */
const ROOT_FOLDER_NAME   = 'גלריות ללקוחות'; // שם התיקייה הראשית שתיווצר בדרייב
const LIST_CACHE_SECONDS = 600;               // כל כמה זמן רשימת התמונות מתרעננת אוטומטית
const CLIENT_TOKEN_DAYS  = 30;                // כמה זמן לקוח נשאר מחובר אחרי סיסמה
const ADMIN_TOKEN_DAYS   = 7;

const T_GAL = 'Galleries', T_VIS = 'Visitors', T_COM = 'Comments', T_REV = 'Reviews', T_UPL = 'Uploads';
const HEADERS = {
  Galleries: ['id', 'slug', 'folderId', 'data', 'updatedAt'],
  Visitors:  ['galleryId', 'visitorKey', 'data', 'updatedAt'],
  Comments:  ['galleryId', 'fileId', 'data', 'createdAt'],
  Reviews:   ['id', 'galleryId', 'data', 'createdAt'],
  Uploads:   ['id', 'data', 'updatedAt'],
};
const MAX_DOWNLOAD_MB = 35; // קובץ גדול מזה (למשל וידאו ארוך) לא יעבור דרך הסקריפט

/* ════════════════════ הרצה ראשונה ════════════════════ */

/** הריצו פעם אחת מהעורך כדי לאשר הרשאות וליצור את התיקייה ומסד הנתונים */
function setup() {
  const root = rootFolder_();
  const ss = db_();
  Drive.Files.list({ pageSize: 1, fields: 'files(id)' });
  try { MailApp.getRemainingDailyQuota(); } catch (e) {}
  try { UrlFetchApp.fetch('https://api.github.com', { muteHttpExceptions: true }); } catch (e) {}
  ensureCleanupTrigger_();
  Logger.log('✔ ניקוי יומי של גלריות ישנות מ-Cloudflare פעיל');
  Logger.log('✔ תיקיית הגלריות: ' + root.getUrl());
  Logger.log('✔ מסד הנתונים: ' + ss.getUrl());
  Logger.log('השלב הבא: Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone)');
}

/* ════════════════════ נקודת החיבור לאתר (GitHub Pages) ════════════════════ */

function doGet() {
  const R = remote_(); if (R) return R.doGet();
  return json_({ ok: true, service: 'galleries-api' });
}

/** האתר ב־GitHub שולח לכאן בקשות בפורמט {fn, args} */
function doPost(e) {
  const R = remote_(); if (R) return R.doPost(e);
  const API = {
    getSettings, getGallery, unlockGallery, getVisitorData, toggleFavorite, submitSelection, addComment, logDownload,
    getFileData, addReview, requestExtension,
    adminR2Presign, adminR2Done, adminUpReport, adminUpList, adminUpCmd, adminPairDevice, adminDevices, adminRevokeDevice, deviceHello,
    adminPfLoad, adminPfBlob, adminPfCommit, adminPfMark, adminCreateShare, adminSelfUpdate, adminServerInfo, adminRemoteDevices, adminRemote, adminRemoteResult, remotePull, remoteDone, adminFacesStatus, adminFacesState,
    adminPushKey, adminPushSubscribe, adminPushTest, pushSetup, pushPull, pushSubs, adminFcmRegister, adminFcmTest, fcmProgress, pushDrop,
    adminLogin, adminGetReviews, adminDeleteReview, adminPublishAll, adminGetData, adminListFolders, adminCreateFolder, adminFolderFromLink, adminFolderPhotos,
    adminSaveGallery, adminSetStatus, adminDeleteGallery, adminGetSelections, adminRefresh, adminSaveSettings,
  };
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const fn = Object.prototype.hasOwnProperty.call(API, req.fn) ? API[req.fn] : null;
    if (!fn) throw new Error('unknown function');
    return json_({ ok: true, result: fn.apply(null, Array.isArray(req.args) ? req.args : []) });
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* ════════════════════ API ללקוח ════════════════════ */

function getSettings() { return publicSettings_(); }

function getGallery(slug, token, countView, sid) {
  const settings = publicSettings_();
  const g = findGallery_(slug);
  if (!g) return { error: 'notfound', settings: settings };
  const state = galleryState_(g);
  const m = meta_(g);
  if (state !== 'ok') {
    const canExtend = state === 'expired' && isR2_(g) && !g.data.extended && !g.data.purged
      && new Date(g.data.deleteAt || r2Dates_(g.data).deleteAt).getTime() - Date.now() > 864e5;
    return { error: state, meta: { title: m.title, lang: m.lang, canExtend: canExtend }, settings: settings };
  }
  sid = String(sid || '').replace(/[^a-z0-9]/g, '').slice(0, 20);
  const share = sid && g.data.shares && g.data.shares[sid];
  if (share) {
    // קישור לבחירה מסוימת (למשל לבית דפוס): בלי סיסמה, רק התמונות שנבחרו
    const want = {}; share.ids.forEach((id, i) => { want[id] = i + 1; });
    const items = [];
    treeOf_(g).forEach(sec => sec.items.forEach(it => { if (want[it.id]) items.push(it); }));
    items.sort((a, b) => want[a.id] - want[b.id]);
    m.subset = { name: share.name || '', n: items.length };
    m.locked = false; m.allowFavorites = false; m.allowComments = false; m.allowDownload = true; m.watermark = '';
    const r2s = isR2_(g);
    if (r2s) { m.storage = 'r2'; m.closes = g.data.expires || ''; m.deletes = g.data.deleteAt || ''; }
    return { meta: m, sections: [{ title: '', folderUrl: '', items: items }], folderUrl: '', settings: settings,
      token: g.data.pwHash ? makeToken_('g', g.id, g.data.pwHash, 30) : '' };
  }
  if (m.locked && !checkToken_(token, 'g', g.id, g.data.pwHash)) {
    return { locked: true, settings: settings, meta: { title: m.title, client: m.client, date: m.date, coverId: m.coverId, coverPos: m.coverPos, lang: m.lang } };
  }
  if (countView) { try { bump_(g.id, 'views'); } catch (e) {} }
  m.shareUrl = shareUrl_(g);
  const allowDl = g.data.allowDownload !== false, r2 = isR2_(g);
  const sections = treeOf_(g).map(sec => ({
    title: sec.title,
    folderUrl: allowDl && !r2 ? folderUrl_(sec.id) : '',
    items: sec.items,
  }));
  if (r2) { m.storage = 'r2'; m.closes = g.data.expires || ''; m.deletes = g.data.deleteAt || ''; m.faces = !!g.data.facesOn; }
  return { meta: m, sections: sections, folderUrl: allowDl && !r2 ? folderUrl_(g.folderId) : '', settings: settings };
}

function unlockGallery(slug, password) {
  const g = findGallery_(slug);
  if (!g) return { error: 'notfound' };
  if (!g.data.pwHash) return { token: '' };
  const cache = CacheService.getScriptCache();
  const key = 'fail_' + g.id;
  const fails = Number(cache.get(key) || 0);
  if (fails >= 15) return { error: 'toomany' };
  if (hash_(String(password || '').trim()) !== g.data.pwHash) {
    cache.put(key, String(fails + 1), 900);
    return { error: 'wrong' };
  }
  return { token: makeToken_('g', g.id, g.data.pwHash, CLIENT_TOKEN_DAYS) };
}

function getVisitorData(slug, token, visitor) {
  const g = authGallery_(slug, token);
  const v = cleanVisitor_(visitor);
  const r = findVisitor_(g.id, v.key);
  const comments = rows_(T_COM)
    .filter(c => c.galleryId === g.id && c.data.vk === v.key)
    .map(c => ({ fileId: c.fileId, text: c.data.text }));
  return {
    favs: r ? (r.data.favs || []) : [],
    submittedAt: r ? (r.data.submittedAt || '') : '',
    comments: comments,
  };
}

function toggleFavorite(slug, token, visitor, fileId, on) {
  const g = authGallery_(slug, token);
  if (g.data.allowFavorites === false) throw new Error('disabled');
  const v = cleanVisitor_(visitor);
  fileId = cleanId_(fileId);
  if (!fileIndex_(g)[fileId]) throw new Error('badfile');
  return withLock_(() => {
    const r = findVisitor_(g.id, v.key);
    const data = r ? r.data : { favs: [] };
    if (v.name) data.name = v.name;
    if (v.email) data.email = v.email;
    const favs = (data.favs || []).filter(x => x !== fileId);
    if (on) {
      const lim = Number(g.data.selectionLimit) || 0;
      if (lim && favs.length >= lim) return { error: 'limit', favs: data.favs || [] };
      favs.push(fileId);
    }
    data.favs = favs;
    data.updatedAt = new Date().toISOString();
    writeRow_(T_VIS, { galleryId: g.id, visitorKey: v.key, data: data, updatedAt: data.updatedAt }, r && r._row);
    return { favs: favs };
  });
}

function submitSelection(slug, token, visitor, note) {
  const g = authGallery_(slug, token);
  const v = cleanVisitor_(visitor);
  const res = withLock_(() => {
    const r = findVisitor_(g.id, v.key);
    if (!r || !(r.data.favs || []).length) return { error: 'empty' };
    r.data.submittedAt = new Date().toISOString();
    r.data.note = str_(note, 2000);
    if (v.name) r.data.name = v.name;
    if (v.email) r.data.email = v.email;
    writeRow_(T_VIS, { galleryId: g.id, visitorKey: v.key, data: r.data, updatedAt: r.data.submittedAt }, r._row);
    return { data: r.data };
  });
  if (res.error) return res;
  try { notifySelection_(g, res.data); } catch (e) { console.error(e); }
  return { ok: true, submittedAt: res.data.submittedAt };
}

function addComment(slug, token, visitor, fileId, text) {
  const g = authGallery_(slug, token);
  if (!g.data.allowComments) throw new Error('disabled');
  const v = cleanVisitor_(visitor);
  fileId = cleanId_(fileId);
  const names = fileIndex_(g);
  if (!names[fileId]) throw new Error('badfile');
  text = str_(text, 2000);
  if (!text) throw new Error('empty');
  withLock_(() => writeRow_(T_COM, {
    galleryId: g.id, fileId: fileId, createdAt: new Date().toISOString(),
    data: { vk: v.key, name: v.name, email: v.email, text: text, fileName: names[fileId] },
  }));
  return { ok: true };
}

function logDownload(slug, token, kind) {
  const g = authGallery_(slug, token);
  if (g.data.allowDownload === false) throw new Error('disabled');
  try { bump_(g.id, 'downloads'); } catch (e) {}
  return { ok: true };
}

/** הורדה ישירה: מחזיר את הקובץ המקורי (base64) – רק קבצים ששייכים לגלריה, ורק אם ההורדה מותרת */
function getFileData(slug, token, fileId) {
  const g = authGallery_(slug, token);
  if (g.data.allowDownload === false) throw new Error('disabled');
  if (isR2_(g)) throw new Error('r2');
  fileId = cleanId_(fileId);
  const names = fileIndex_(g);
  if (!names[fileId]) throw new Error('badfile');
  const file = DriveApp.getFileById(fileId);
  if (file.getSize() > MAX_DOWNLOAD_MB * 1024 * 1024) return { error: 'toolarge' };
  const blob = file.getBlob();
  return { name: names[fileId], mime: blob.getContentType(), b64: Utilities.base64Encode(blob.getBytes()) };
}

/** המלצה מהלקוח (לקוח שכותב שוב באותה גלריה – ההמלצה שלו מתעדכנת) */
function addReview(slug, token, r) {
  const g = authGallery_(slug, token);
  r = r || {};
  const key = String(r.key || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  const text = str_(r.text, 3000), name = str_(r.name, 80);
  const rating = Math.max(0, Math.min(5, parseInt(r.rating, 10) || 0));
  if (!text && !rating) throw new Error('empty');
  const now = new Date().toISOString();
  const data = { name: name, rating: rating, text: text, vk: key };
  withLock_(() => {
    const old = key ? rows_(T_REV).find(x => x.galleryId === g.id && x.data.vk === key) : null;
    writeRow_(T_REV, { id: old ? old.id : randomId_(12), galleryId: g.id, data: data, createdAt: now }, old && old._row);
  });
  try { notifyReview_(g, data); } catch (e) { console.error(e); }
  return { ok: true };
}

/* ════════════════════ API לניהול ════════════════════ */

function adminGetReviews(t) {
  admin_(t);
  const titles = {};
  rows_(T_GAL).forEach(g => { titles[g.id] = g.data.title || g.slug; });
  return {
    reviews: rows_(T_REV).map(r => ({
      id: r.id, gallery: titles[r.galleryId] || '', name: r.data.name || '',
      rating: Number(r.data.rating) || 0, text: r.data.text || '', ts: r.createdAt,
    })),
  };
}

function adminDeleteReview(t, id) {
  admin_(t);
  return withLock_(() => {
    const r = rows_(T_REV).find(x => x.id === id);
    if (r) db_().getSheetByName(T_REV).deleteRow(r._row);
    return { ok: true };
  });
}


function adminLogin(password) {
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('afail') || 0);
  if (fails >= 10) return { error: 'toomany' };
  const stored = props_().getProperty('ADMIN_HASH');
  let ok;
  if (stored) ok = hash_(String(password || '')) === stored;
  else {
    if (!ADMIN_PASSWORD || ADMIN_PASSWORD === 'CHANGE_ME' || ADMIN_PASSWORD.length < 6) return { error: 'setpassword' };
    ok = String(password || '') === ADMIN_PASSWORD;
  }
  if (!ok) { cache.put('afail', String(fails + 1), 900); return { error: 'wrong' }; }
  return { token: makeToken_('a', 'admin', adminKey_(), ADMIN_TOKEN_DAYS) };
}

function adminGetData(t, siteUrl) {
  admin_(t);
  siteUrl = String(siteUrl || '');
  if (/^https?:\/\//.test(siteUrl) && siteUrl !== props_().getProperty('SITE_URL')) props_().setProperty('SITE_URL', siteUrl);
  const vis = rows_(T_VIS), com = rows_(T_COM);
  const galleries = rows_(T_GAL).map(g => {
    const d = g.data, stats = d.stats || {};
    const vv = vis.filter(v => v.galleryId === g.id);
    return {
      id: g.id, slug: g.slug, folderId: g.folderId,
      title: d.title || '', client: d.client || '', clientEmail: d.clientEmail || '', date: d.date || '',
      password: d.pw || '', expires: d.expires || '', status: d.status || 'active', state: galleryState_(g),
      allowDownload: d.allowDownload !== false, allowFavorites: d.allowFavorites !== false,
      allowComments: !!d.allowComments, selectionLimit: Number(d.selectionLimit) || 0,
      watermark: d.watermark || '', lang: d.lang || 'he', coverId: d.coverId || '', coverPos: d.coverPos || '50% 50%',
      message: d.message || '', notes: d.notes || '', createdAt: d.createdAt || '', shareUrl: shareUrl_(g),
      storage: isR2_(g) ? 'r2' : 'drive', deleteAt: d.deleteAt || '', purged: d.purged || '', extended: d.extended || '', count: d.count || 0, pfOffer: d.pfOffer || '', secOrder: d.secOrder || [], facesOn: !!d.facesOn, facesState: d.facesState || null,
      views: stats.views || 0, downloads: stats.downloads || 0,
      visitors: vv.length,
      favorites: vv.reduce((a, v) => a + (v.data.favs || []).length, 0),
      submitted: vv.filter(v => v.data.submittedAt).length,
      comments: com.filter(c => c.galleryId === g.id).length,
    };
  }).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const s = settings_();
  return {
    galleries: galleries,
    settings: Object.assign(publicSettings_(), { notifyEmail: s.notifyEmail || '', ghRepo: ghRepo_(), ghOn: !!props_().getProperty('GH_TOKEN'),
      r2On: r2Cfg_().on, r2Account: r2Cfg_().account, r2Bucket: r2Cfg_().bucket, r2KeySet: !!r2Cfg_().key,
      r2Close: R2_CLOSE_DAYS, r2Extend: R2_EXTEND_DAYS, r2Delete: R2_DELETE_DAYS,
      pfOn: !!props_().getProperty('PF_TOKEN'), pfRepo: pfRepo_(), pfSite: pfSite_(),
      fcmOn: !!props_().getProperty('FCM_KEY'), fcmDevices: fcmTokens_().map(x => x.name), fcmLast: JSON.parse(props_().getProperty('FCM_LAST') || 'null') }),
    accountEmail: accountEmail_(),
    rootUrl: rootFolder_().getUrl(),
    dbUrl: db_().getUrl(),
    siteUrl: siteUrl_(),
  };
}

function adminListFolders(t) {
  admin_(t);
  const linked = {};
  rows_(T_GAL).forEach(g => { linked[g.folderId] = g.data.title || g.slug; });
  const root = rootFolder_();
  const out = [];
  const it = root.getFolders();
  while (it.hasNext()) {
    const f = it.next();
    out.push({ id: f.getId(), name: f.getName(), linkedTo: linked[f.getId()] || '' });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, 'he'));
  return { folders: out, rootUrl: root.getUrl() };
}

function adminCreateFolder(t, name) {
  admin_(t);
  name = str_(name, 120) || ('גלריה ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'));
  const f = rootFolder_().createFolder(name);
  return { id: f.getId(), name: f.getName(), url: f.getUrl() };
}

function adminFolderFromLink(t, link) {
  admin_(t);
  const id = parseId_(link);
  if (!id) throw new Error('הקישור לא נראה כמו קישור לתיקייה בדרייב');
  try {
    const f = DriveApp.getFolderById(id);
    return { id: f.getId(), name: f.getName(), url: f.getUrl() };
  } catch (e) { throw new Error('לא הצלחתי לפתוח את התיקייה. ודאו שהיא בדרייב שלכם.'); }
}

function adminFolderPhotos(t, folderId, fresh) {
  admin_(t);
  folderId = cleanId_(folderId);
  const tree = listTree_(folderId, !!fresh);
  const items = [];
  tree.forEach(s => s.items.forEach(i => items.push(i)));
  return { count: items.length, sections: tree.filter(s => s.title).map(s => s.title), items: items.slice(0, 400), url: folderUrl_(folderId) };
}

function adminSaveGallery(t, g) {
  admin_(t);
  g = g || {};
  // גלריה ב-Cloudflare: אין תיקייה בדרייב, התמונות עולות מדף הניהול
  const prev = g.id ? rows_(T_GAL).find(r => r.id === g.id) : null;
  const wantR2 = prev ? isR2_(prev) : g.storage === 'r2';
  if (wantR2) r2Need_();
  let folderId = '', folder = null;
  if (!wantR2) {
    folderId = parseId_(g.folderId);
    if (!folderId) throw new Error('בחרו תיקייה לגלריה');
    try { folder = DriveApp.getFolderById(folderId); folder.getName(); }
    catch (e) { throw new Error('אין גישה לתיקייה שנבחרה'); }
  }

  let slug = String(g.slug || '').toLowerCase().trim()
    .replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  if (!slug) slug = randomId_(8).toLowerCase();

  const res = withLock_(() => {
    const all = rows_(T_GAL);
    const existing = g.id ? all.find(r => r.id === g.id) : null;
    if (g.id && !existing) throw new Error('הגלריה לא נמצאה');
    if (all.some(r => r.slug === slug && (!existing || r.id !== existing.id))) {
      throw new Error('הכתובת "' + slug + '" כבר תפוסה — בחרו כתובת אחרת');
    }
    const d = existing ? existing.data : { createdAt: new Date().toISOString(), stats: { views: 0, downloads: 0 }, status: 'active' };
    if (wantR2 && !existing) {
      const dates = r2Dates_(d);
      d.storage = 'r2'; d.gid = randomId_(12); d.deleteAt = dates.deleteAt; d.closeAt = dates.closeAt;
    }
    if (wantR2) folderId = 'r2:' + d.gid;
    d.title = str_(g.title, 200);
    d.client = str_(g.client, 200);
    d.clientEmail = str_(g.clientEmail, 200);
    d.date = date_(g.date);
    d.expires = date_(g.expires);
    if (wantR2) {
      // נסגרת אחרי 3 שבועות כברירת מחדל, ולעולם לא אחרי מועד המחיקה
      const lastDay = r2Dates_(d).fmt(new Date(new Date(d.deleteAt).getTime() - 864e5));
      if (!d.expires || !existing) d.expires = d.closeAt;
      if (d.expires > lastDay) d.expires = lastDay;
    }
    d.allowDownload = !!g.allowDownload;
    d.allowFavorites = !!g.allowFavorites;
    d.allowComments = !!g.allowComments;
    d.selectionLimit = Math.max(0, parseInt(g.selectionLimit, 10) || 0);
    d.watermark = str_(g.watermark, 60);
    d.lang = g.lang === 'en' ? 'en' : 'he';
    d.message = str_(g.message, 3000);
    d.facesOn = !!g.facesOn;
    d.secOrder = (Array.isArray(g.secOrder) ? g.secOrder : []).slice(0, 60).map(x => str_(x, 200)).filter(Boolean);
    d.notes = str_(g.notes, 3000);
    d.coverPos = /^\d{1,3}% \d{1,3}%$/.test(String(g.coverPos || '')) ? g.coverPos : '50% 50%';
    d.coverId = parseId_(g.coverId) || '';

    const pw = String(g.password || '').trim();
    if (pw) { if (pw !== d.pw) { d.pw = pw; d.pwHash = hash_(pw); } }
    else { delete d.pw; delete d.pwHash; }

    if (existing && existing.folderId !== folderId) cacheDel_('tree_' + existing.folderId);
    if (!wantR2 && (!d.coverId || (existing && existing.folderId !== folderId && g.coverId === existing.data.coverId))) {
      const first = firstImage_(folderId);
      d.coverId = first ? first.id : '';
    }
    if (!wantR2 && d.status !== 'archived') {
      try { folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); }
      catch (e) { throw new Error('לא הצלחתי לשתף את התיקייה בקישור: ' + e.message); }
    }
    const id = existing ? existing.id : randomId_(12);
    const oldSlug = existing ? existing.slug : '';
    writeRow_(T_GAL, { id: id, slug: slug, folderId: folderId, data: d, updatedAt: new Date().toISOString() }, existing && existing._row);
    return { id: id, slug: slug, oldSlug: oldSlug };
  });
  // דף תצוגה מקדימה לוואטסאפ (תמונת השער + שם הגלריה) – לא מפיל את השמירה אם נכשל
  let warn = '';
  const gNow = rows_(T_GAL).find(r => r.id === res.id);
  if (props_().getProperty('GH_TOKEN') && !(isR2_(gNow) && !gNow.data.coverId)) {
    try {
      const g2 = gNow;
      publishSharePage_(g2);
      if (res.oldSlug && res.oldSlug !== res.slug) { try { deleteSharePage_(res.oldSlug); } catch (e) {} }
    } catch (e) { warn = 'הגלריה נשמרה, אבל דף התצוגה המקדימה לא נוצר: ' + e.message; }
  }
  const g3 = rows_(T_GAL).find(r => r.id === res.id);
  return { id: res.id, slug: res.slug, url: shareUrl_(g3), warn: warn };
}

function adminSetStatus(t, id, status) {
  admin_(t);
  status = status === 'archived' ? 'archived' : 'active';
  return withLock_(() => {
    const g = rows_(T_GAL).find(r => r.id === id);
    if (!g) throw new Error('הגלריה לא נמצאה');
    g.data.status = status;
    try {
      const f = DriveApp.getFolderById(g.folderId);
      if (status === 'archived') f.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
      else f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (e) {}
    writeRow_(T_GAL, { id: g.id, slug: g.slug, folderId: g.folderId, data: g.data, updatedAt: new Date().toISOString() }, g._row);
    return { ok: true };
  });
}

function adminDeleteGallery(t, id, makePrivate) {
  admin_(t);
  return withLock_(() => {
    const g = rows_(T_GAL).find(r => r.id === id);
    if (!g) throw new Error('הגלריה לא נמצאה');
    if (makePrivate) {
      try { DriveApp.getFolderById(g.folderId).setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); } catch (e) {}
    }
    const delRows = (name, rows) => rows.map(r => r._row).sort((a, b) => b - a)
      .forEach(n => db_().getSheetByName(name).deleteRow(n));
    delRows(T_COM, rows_(T_COM).filter(r => r.galleryId === id));
    delRows(T_VIS, rows_(T_VIS).filter(r => r.galleryId === id));
    if (isR2_(g) && !g.data.purged) {
      try { r2DeletePrefix_(r2Need_(), 'g/' + g.data.gid + '/'); cacheDel_('man_' + g.data.gid); }
      catch (e) { throw new Error('לא הצלחתי למחוק את התמונות מ-Cloudflare: ' + e.message); }
    }
    db_().getSheetByName(T_GAL).deleteRow(g._row);
    cacheDel_('tree_' + g.folderId);
    if (g.data.sharePage) { try { deleteSharePage_(g.slug); } catch (e) {} }
    return { ok: true };
  });
}

function adminGetSelections(t, id) {
  admin_(t);
  const g = rows_(T_GAL).find(r => r.id === id);
  if (!g) throw new Error('הגלריה לא נמצאה');
  const names = fileIndex_(g);
  const visitors = rows_(T_VIS).filter(v => v.galleryId === id).map(v => ({
    name: v.data.name || '', email: v.data.email || '',
    submittedAt: v.data.submittedAt || '', updatedAt: v.data.updatedAt || '', note: v.data.note || '',
    favs: (v.data.favs || []).map(fid => ({ id: fid, n: names[fid] || '(הקובץ הוסר)' })),
  })).sort((a, b) => String(b.submittedAt || b.updatedAt).localeCompare(String(a.submittedAt || a.updatedAt)));
  const comments = rows_(T_COM).filter(c => c.galleryId === id).map(c => ({
    fileId: c.fileId, fileName: names[c.fileId] || c.data.fileName || '',
    name: c.data.name || '', email: c.data.email || '', text: c.data.text || '', ts: c.createdAt,
  })).sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
  return { title: g.data.title || g.slug, visitors: visitors, comments: comments };
}

function adminRefresh(t, id) {
  admin_(t);
  const g = rows_(T_GAL).find(r => r.id === id);
  if (!g) throw new Error('הגלריה לא נמצאה');
  const tree = treeOf_(g, true);
  return { count: tree.reduce((a, s) => a + s.items.length, 0) };
}

function adminSaveSettings(t, s) {
  admin_(t);
  s = s || {};
  const cur = settings_();
  ['studioName', 'tagline', 'accent', 'notifyEmail', 'phone', 'whatsapp', 'instagram', 'facebook', 'website', 'email']
    .forEach(k => { cur[k] = str_(s[k], 300); });
  if (cur.accent && !/^#[0-9a-fA-F]{6}$/.test(cur.accent)) cur.accent = '';
  cur.logoSize = ['s', 'm', 'l', 'xl'].indexOf(s.logoSize) >= 0 ? s.logoSize : 'l';
  cur.gridSize = ['s', 'm', 'l', 'xl'].indexOf(s.gridSize) >= 0 ? s.gridSize : 'm';
  cur.gridGap = ['none', 's', 'm', 'l', 'xl'].indexOf(s.gridGap) >= 0 ? s.gridGap : 'm';

  // לוגו: שם קובץ שהועלה ל-GitHub (למשל logo.png), כתובת אינטרנט, או קישור לקובץ בדרייב
  const logoIn = str_(s.logo, 500);
  delete cur.logoId; delete cur.logoUrl;
  if (/drive\.google\.com|docs\.google\.com/.test(logoIn)) {
    const logo = parseId_(logoIn);
    try {
      DriveApp.getFileById(logo).setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      cur.logoId = logo;
    } catch (e) { throw new Error('לא הצלחתי לגשת לקובץ הלוגו בדרייב. ודאו שהקישור נכון.'); }
  } else if (logoIn) {
    if (!/^(https:\/\/)?[\w\-.\/%~]+\.(png|svg|jpe?g|webp|gif)(\?.*)?$/i.test(logoIn)) throw new Error('הלוגו צריך להיות שם קובץ תמונה (למשל logo.png) או קישור לקובץ בדרייב');
    cur.logoUrl = logoIn;
  }

  const rid = parseId_(s.rootFolder);
  if (rid && rid !== props_().getProperty('ROOT_ID')) {
    try { DriveApp.getFolderById(rid).getName(); props_().setProperty('ROOT_ID', rid); }
    catch (e) { throw new Error('לא הצלחתי לגשת לתיקייה הראשית שהוזנה'); }
  }
  props_().setProperty('SETTINGS', JSON.stringify(cur));

  // חיבור ל-GitHub (לדפי התצוגה המקדימה). המפתח נשמר רק בשרת ולא נשלח לאתר
  const repo = str_(s.ghRepo, 120).replace(/^https?:\/\/github\.com\//, '').replace(/\/+$/, '');
  if (repo && /^[\w.-]+\/[\w.-]+$/.test(repo)) props_().setProperty('GH_REPO', repo);
  const tok = str_(s.ghToken, 300);
  if (tok) {
    const r = UrlFetchApp.fetch('https://api.github.com/repos/' + ghRepo_(), { headers: ghHeaders_(tok), muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw new Error('המפתח של GitHub לא עובד (קוד ' + r.getResponseCode() + '). ודאו שהעתקתם אותו נכון ושנתתם לו גישה ל-' + ghRepo_());
    props_().setProperty('GH_TOKEN', tok);
  }
  if (s.ghRemove) props_().deleteProperty('GH_TOKEN');

  // מפתח Firebase (חשבון שירות) – לשליחת התראות לאפליקציית האנדרואיד. נשמר רק בשרת
  if (s.fcmKey) {
    let k; try { k = JSON.parse(String(s.fcmKey)); } catch (e) { throw new Error('קובץ המפתח של Firebase לא תקין'); }
    if (k.type !== 'service_account' || !k.project_id || !k.client_email || !/BEGIN PRIVATE KEY/.test(k.private_key || '')) throw new Error('זה לא קובץ המפתח הנכון. צריך את הקובץ מ-Service accounts ← Generate new private key');
    props_().setProperty('FCM_KEY', JSON.stringify({ project_id: k.project_id, client_email: k.client_email, private_key: k.private_key }));
    CacheService.getScriptCache().remove('fcm_at');
    fcmAccess_(); // בודק שהמפתח עובד
  }
  if (s.fcmRemove) props_().deleteProperty('FCM_KEY');

  // מפתח GitHub לתיק העבודות (ארגון yehudasitbon)
  const pfTok = str_(s.pfToken, 300);
  if (pfTok) {
    const r = UrlFetchApp.fetch('https://api.github.com/repos/' + pfRepo_(), { headers: ghHeaders_(pfTok), muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw new Error('המפתח של תיק העבודות לא עובד (קוד ' + r.getResponseCode() + '). ודאו שבחרתם Resource owner = yehudasitbon ונתתם גישה ל-' + pfRepo_());
    const perm = JSON.parse(r.getContentText()).permissions || {};
    if (perm.push === false) throw new Error('למפתח של תיק העבודות אין הרשאת כתיבה. בהרשאות צריך Contents: Read and write');
    props_().setProperty('PF_TOKEN', pfTok);
  }

  // חיבור ל-Cloudflare R2. המפתחות נשמרים רק בשרת ולא נשלחים לאתר
  const r2in = {
    R2_ACCOUNT: str_(s.r2Account, 64).replace(/[^a-f0-9]/gi, ''), R2_BUCKET: str_(s.r2Bucket, 64).replace(/[^a-z0-9-]/g, ''),
    R2_KEY: str_(s.r2Key, 128).replace(/\s/g, ''), R2_SECRET: str_(s.r2Secret, 128).replace(/\s/g, ''),
  };
  let pub = str_(s.r2Public, 200).replace(/\s/g, '');
  if (pub && !/^https:\/\/[^\/]+/.test(pub)) throw new Error('כתובת ה-Public URL של Cloudflare צריכה להתחיל ב-https://');
  if (pub && !/\/$/.test(pub)) pub += '/';
  const touched = Object.keys(r2in).some(k => r2in[k]) || pub;
  if (touched) {
    const before = {};
    ['R2_ACCOUNT', 'R2_BUCKET', 'R2_KEY', 'R2_SECRET', 'R2_PUBLIC'].forEach(k => { before[k] = props_().getProperty(k); });
    Object.keys(r2in).forEach(k => { if (r2in[k]) props_().setProperty(k, r2in[k]); });
    if (pub) props_().setProperty('R2_PUBLIC', pub);
    const c = r2Cfg_();
    if (c.on) {
      let code = 0, txt = '';
      try { const r = r2Request_(c, 'GET', '', { 'list-type': '2', 'max-keys': '1' }); code = r.getResponseCode(); txt = r.getContentText(); }
      catch (e) { txt = e.message; }
      if (code !== 200) {
        Object.keys(before).forEach(k => { if (before[k]) props_().setProperty(k, before[k]); else props_().deleteProperty(k); });
        throw new Error('החיבור ל-Cloudflare נכשל (' + (code || 'שגיאה') + '). בדקו את ה-Account ID, שם ה-bucket והמפתחות. ' + (txt.match(/<Message>([^<]+)/) || ['', ''])[1]);
      }
    }
  }

  let relogin = false;
  const np = String(s.newPassword || '');
  if (np) {
    if (np.length < 6) throw new Error('סיסמת הניהול צריכה להכיל לפחות 6 תווים');
    props_().setProperty('ADMIN_HASH', hash_(np));
    relogin = true;
  }
  return { ok: true, relogin: relogin };
}

/* ════════════════════ Drive ════════════════════ */

function listTree_(folderId, fresh) {
  const key = 'tree_' + folderId;
  if (!fresh) {
    const c = cacheGet_(key);
    if (c) { try { return JSON.parse(c); } catch (e) {} }
  }
  const root = listChildren_(folderId);
  const sections = [{ id: folderId, title: '', items: root.items }];
  root.folders.forEach(f => {
    const sub = listChildren_(f.id);
    let items = sub.items;
    sub.folders.forEach(ff => { items = items.concat(listChildren_(ff.id).items); }); // רמה שנייה מצטרפת לפרק
    sections.push({ id: f.id, title: f.name, items: items });
  });
  const out = sections.filter(s => s.items.length);
  cachePut_(key, JSON.stringify(out), LIST_CACHE_SECONDS);
  return out;
}

function listChildren_(folderId) {
  const items = [], folders = [];
  let pageToken = null;
  do {
    const args = {
      q: "'" + folderId + "' in parents and trashed = false",
      fields: 'nextPageToken, files(id,name,mimeType,imageMediaMetadata(width,height,rotation),videoMediaMetadata(width,height))',
      pageSize: 1000,
      orderBy: 'name_natural',
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    };
    if (pageToken) args.pageToken = pageToken;
    const res = Drive.Files.list(args);
    (res.files || []).forEach(f => {
      if (f.mimeType === 'application/vnd.google-apps.folder') { folders.push({ id: f.id, name: f.name }); return; }
      const isImg = /^image\//.test(f.mimeType), isVid = /^video\//.test(f.mimeType);
      if (!isImg && !isVid) return;
      const m = isImg ? f.imageMediaMetadata : f.videoMediaMetadata;
      let w = 0, h = 0;
      if (m) {
        w = m.width || 0; h = m.height || 0;
        if (isImg && m.rotation % 2 === 1) { const tmp = w; w = h; h = tmp; }
      }
      if (!w || !h) { w = 3; h = 2; }
      const it = { id: f.id, n: f.name, w: w, h: h };
      if (isVid) it.v = 1;
      items.push(it);
    });
    pageToken = res.nextPageToken;
  } while (pageToken);
  return { items: items, folders: folders };
}

function firstImage_(folderId) {
  const tree = listTree_(folderId);
  for (const s of tree) for (const i of s.items) if (!i.v) return i;
  return null;
}

function fileIndex_(g) {
  const idx = {};
  treeOf_(g).forEach(s => s.items.forEach(i => { idx[i.id] = i.n; }));
  return idx;
}

function folderUrl_(id) { return 'https://drive.google.com/drive/folders/' + id; }

function rootFolder_() {
  const p = props_();
  const id = p.getProperty('ROOT_ID');
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {} }
  const f = DriveApp.createFolder(ROOT_FOLDER_NAME);
  p.setProperty('ROOT_ID', f.getId());
  return f;
}

/* ════════════════════ מסד נתונים (Google Sheet) ════════════════════ */

let DB_ = null;
function db_() {
  if (DB_) return DB_;
  const p = props_();
  let ss = null;
  const id = p.getProperty('DB_ID');
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; } }
  if (!ss) {
    ss = SpreadsheetApp.create('מסד נתונים — גלריות (לא למחוק)');
    p.setProperty('DB_ID', ss.getId());
    try { DriveApp.getFileById(ss.getId()).moveTo(rootFolder_()); } catch (e) {}
  }
  Object.keys(HEADERS).forEach(name => {
    if (!ss.getSheetByName(name)) {
      const sh = ss.insertSheet(name);
      sh.getRange('A:Z').setNumberFormat('@');
      sh.getRange(1, 1, 1, HEADERS[name].length).setValues([HEADERS[name]]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
  });
  ss.getSheets().forEach(sh => { if (!HEADERS[sh.getName()] && ss.getSheets().length > 3) ss.deleteSheet(sh); });
  DB_ = ss;
  return ss;
}

function rows_(name) {
  const sh = db_().getSheetByName(name);
  const last = sh.getLastRow();
  if (last < 2) return [];
  const cols = HEADERS[name];
  return sh.getRange(2, 1, last - 1, cols.length).getValues().map((v, i) => {
    const o = { _row: i + 2 };
    cols.forEach((h, j) => { o[h] = v[j] === '' ? '' : String(v[j]); });
    try { o.data = o.data ? JSON.parse(o.data) : {}; } catch (e) { o.data = {}; }
    return o;
  }).filter(o => o[cols[0]] !== '');
}

function writeRow_(name, obj, rowNum) {
  const sh = db_().getSheetByName(name);
  const vals = HEADERS[name].map(h => h === 'data' ? JSON.stringify(obj.data || {}) : (obj[h] == null ? '' : String(obj[h])));
  if (rowNum) sh.getRange(rowNum, 1, 1, vals.length).setValues([vals]);
  else sh.appendRow(vals);
}

function findGallery_(slug) {
  const s = String(slug || '').trim().toLowerCase();
  if (!s) return null;
  return rows_(T_GAL).find(r => String(r.slug).toLowerCase() === s) || null;
}

function findVisitor_(gid, key) {
  return rows_(T_VIS).find(r => r.galleryId === gid && r.visitorKey === key) || null;
}

function bump_(gid, field) {
  withLock_(() => {
    const g = rows_(T_GAL).find(r => r.id === gid);
    if (!g) return;
    g.data.stats = g.data.stats || {};
    g.data.stats[field] = (Number(g.data.stats[field]) || 0) + 1;
    writeRow_(T_GAL, { id: g.id, slug: g.slug, folderId: g.folderId, data: g.data, updatedAt: g.updatedAt }, g._row);
  });
}

/* ════════════════════ אבטחה ════════════════════ */

function authGallery_(slug, token) {
  const g = findGallery_(slug);
  if (!g) throw new Error('notfound');
  if (galleryState_(g) !== 'ok') throw new Error('unavailable');
  if (g.data.pwHash && !checkToken_(token, 'g', g.id, g.data.pwHash)) throw new Error('locked');
  return g;
}

function admin_(t) {
  if (checkToken_(t, 'a', 'admin', adminKey_())) return;
  // מכשיר מחובר (המעלה במק) – טוקן ארוך טווח שאפשר לבטל
  const p = String(t || '').split('.');
  if (p[0] === 'd' && devices_()[p[1]] && checkToken_(t, 'd', p[1], devKey_())) return;
  throw new Error('auth');
}
function devKey_() { return hash_('devices|' + secret_()); }
function devices_() { try { return JSON.parse(props_().getProperty('DEVICES') || '{}'); } catch (e) { return {}; } }

/** יוצר טוקן למכשיר חדש (המעלה במק). הטוקן נכנס לקובץ ההתקנה */
function adminPairDevice(t, name) {
  admin_(t);
  if (!String(t || '').startsWith('a.')) throw new Error('auth');
  const id = randomId_(10), d = devices_();
  d[id] = { name: str_(name, 60) || 'Mac', created: new Date().toISOString() };
  props_().setProperty('DEVICES', JSON.stringify(d));
  return { id: id, token: makeToken_('d', id, devKey_(), 3650), api: '' };
}
function adminDevices(t) {
  admin_(t);
  const d = devices_();
  return { devices: Object.keys(d).map(id => Object.assign({ id: id }, d[id])) };
}
function adminRevokeDevice(t, id) {
  admin_(t);
  if (!String(t || '').startsWith('a.')) throw new Error('auth');
  const d = devices_(); delete d[id];
  props_().setProperty('DEVICES', JSON.stringify(d));
  return { ok: true };
}
/** המעלה במק מזדהה בהפעלה – מחזיר את כתובת האחסון */
function deviceHello(t, info) {
  admin_(t);
  const p = String(t).split('.'), d = devices_();
  if (p[0] === 'd' && d[p[1]]) {
    d[p[1]].seen = new Date().toISOString(); d[p[1]].version = str_(info && info.version, 20);
    props_().setProperty('DEVICES', JSON.stringify(d));
  }
  const c = r2Cfg_();
  return { ok: true, r2: c.on, pub: c.pub, name: p[0] === 'd' && d[p[1]] ? d[p[1]].name : '', email: settings_().notifyEmail || accountEmail_() };
}
function adminKey_() { return props_().getProperty('ADMIN_HASH') || hash_('cfg|' + ADMIN_PASSWORD); }

function galleryState_(g) {
  const d = g.data;
  if (d.status === 'archived' || d.purged) return 'unavailable';
  if (d.storage === 'r2' && d.deleteAt && new Date(d.deleteAt).getTime() < Date.now()) return 'unavailable';
  if (d.expires) {
    const end = new Date(d.expires + 'T23:59:59');
    if (!isNaN(end) && end.getTime() < Date.now()) return 'expired';
  }
  return 'ok';
}

function meta_(g) {
  const d = g.data;
  return {
    title: d.title || '', client: d.client || '', date: d.date || '',
    coverId: d.coverId || '', coverPos: d.coverPos || '50% 50%', lang: d.lang || 'he',
    locked: !!d.pwHash,
    allowDownload: d.allowDownload !== false, allowFavorites: d.allowFavorites !== false,
    allowComments: !!d.allowComments, selectionLimit: Number(d.selectionLimit) || 0,
    watermark: d.watermark || '', message: d.message || '',
  };
}

function secret_() {
  let s = props_().getProperty('SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props_().setProperty('SECRET', s); }
  return s;
}
function hash_(s) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, secret_() + '|' + s, Utilities.Charset.UTF_8));
}
function sign_(s) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(s, secret_(), Utilities.Charset.UTF_8)).replace(/=+$/, '');
}
function makeToken_(kind, id, extra, days) {
  const payload = [kind, id, Date.now() + days * 864e5].join('.');
  return payload + '.' + sign_(payload + '|' + (extra || ''));
}
function checkToken_(token, kind, id, extra) {
  if (!token) return false;
  const p = String(token).split('.');
  if (p.length !== 4 || p[0] !== kind || p[1] !== String(id) || Number(p[2]) < Date.now()) return false;
  return p[3] === sign_(p.slice(0, 3).join('.') + '|' + (extra || ''));
}

/* ════════════════════ Cloudflare R2 (אחסון התמונות) ════════════════════ */

const R2_CLOSE_DAYS  = 21;  // אחרי כמה ימים הגלריה נסגרת ללקוח
const R2_EXTEND_DAYS = 7;   // הארכה שהלקוח יכול לבקש (פעם אחת)
const R2_DELETE_DAYS = 30;  // אחרי כמה ימים התמונות נמחקות מ-Cloudflare לצמיתות

function r2Cfg_() {
  const p = props_();
  const c = {
    account: p.getProperty('R2_ACCOUNT') || '', key: p.getProperty('R2_KEY') || '', secret: p.getProperty('R2_SECRET') || '',
    bucket: p.getProperty('R2_BUCKET') || '', pub: p.getProperty('R2_PUBLIC') || '',
  };
  c.on = !!(c.account && c.key && c.secret && c.bucket && c.pub);
  c.host = c.account + '.r2.cloudflarestorage.com';
  return c;
}
function r2Need_() { const c = r2Cfg_(); if (!c.on) throw new Error('Cloudflare עוד לא מחובר. הזינו את הפרטים בהגדרות'); return c; }

function isR2_(g) { return !!(g && g.data && g.data.storage === 'r2' && g.data.gid); }

/* ---- חתימת AWS Signature V4 (R2 תואם S3) ---- */
function hex_(bytes) { return bytes.map(b => ((b & 0xff) < 16 ? '0' : '') + (b & 0xff).toString(16)).join(''); }
function sha256hex_(v) { return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, v, Utilities.Charset.UTF_8)); }
function sha256hexBytes_(bytes) { return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes)); }
function hmac_(key, msg) { return Utilities.computeHmacSha256Signature(Utilities.newBlob(msg).getBytes(), key); }
function awsEnc_(s) { return encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()); }
function awsPath_(key) { return String(key).split('/').map(awsEnc_).join('/'); }
function amzDate_(d) { return Utilities.formatDate(d || new Date(), 'UTC', "yyyyMMdd'T'HHmmss'Z'"); }
function sigKey_(secret, date, region, service) {
  let k = hmac_(Utilities.newBlob('AWS4' + secret).getBytes(), date);
  k = hmac_(k, region); k = hmac_(k, service); return hmac_(k, 'aws4_request');
}
function canonQuery_(q) {
  return Object.keys(q).sort().map(k => awsEnc_(k) + '=' + awsEnc_(q[k])).join('&');
}

/**
 * חותם בקשה. opt: {method, host, path (כבר מקודד), query{}, headers{}, payloadHash, accessKey, secret, region, service, date, presign, expires}
 * מחזיר {url, headers} – ב-presign החתימה נכנסת לכתובת
 */
function sigv4_(opt) {
  const region = opt.region || 'auto', service = opt.service || 's3';
  const amz = opt.date || amzDate_(), day = amz.slice(0, 8);
  const scope = day + '/' + region + '/' + service + '/aws4_request';
  const q = Object.assign({}, opt.query || {});
  const headers = Object.assign({ host: opt.host }, opt.headers || {});
  const payloadHash = opt.payloadHash || 'UNSIGNED-PAYLOAD';
  if (!opt.presign) { headers['x-amz-date'] = amz; headers['x-amz-content-sha256'] = payloadHash; }
  const hk = Object.keys(headers).map(h => h.toLowerCase()).sort();
  const lower = {}; Object.keys(headers).forEach(h => { lower[h.toLowerCase()] = String(headers[h]).trim(); });
  const signed = hk.join(';');
  if (opt.presign) {
    q['X-Amz-Algorithm'] = 'AWS4-HMAC-SHA256';
    q['X-Amz-Credential'] = opt.accessKey + '/' + scope;
    q['X-Amz-Date'] = amz;
    q['X-Amz-Expires'] = String(opt.expires || 3600);
    q['X-Amz-SignedHeaders'] = signed;
  }
  const canon = [opt.method, opt.path, canonQuery_(q), hk.map(h => h + ':' + lower[h]).join('\n') + '\n', signed, payloadHash].join('\n');
  const sts = ['AWS4-HMAC-SHA256', amz, scope, sha256hex_(canon)].join('\n');
  const sig = hex_(hmac_(sigKey_(opt.secret, day, region, service), sts));
  if (opt.presign) {
    q['X-Amz-Signature'] = sig;
    return { url: 'https://' + opt.host + opt.path + '?' + canonQuery_(q), headers: {} };
  }
  const out = {};
  Object.keys(headers).forEach(h => { if (h !== 'host') out[h] = headers[h]; });
  out.Authorization = 'AWS4-HMAC-SHA256 Credential=' + opt.accessKey + '/' + scope + ', SignedHeaders=' + signed + ', Signature=' + sig;
  const qs = canonQuery_(opt.query || {});
  return { url: 'https://' + opt.host + opt.path + (qs ? '?' + qs : ''), headers: out };
}

function r2Presign_(c, method, key, expires) {
  return sigv4_({ method: method, host: c.host, path: '/' + c.bucket + '/' + awsPath_(key), accessKey: c.key, secret: c.secret, presign: true, expires: expires || 3600 }).url;
}

function r2Request_(c, method, key, query, body, headers) {
  const bytes = body ? Utilities.newBlob(body).getBytes() : [];
  const s = sigv4_({
    method: method, host: c.host, path: '/' + c.bucket + (key ? '/' + awsPath_(key) : ''), query: query || {},
    headers: headers || {}, payloadHash: sha256hexBytes_(bytes), accessKey: c.key, secret: c.secret,
  });
  const opt = { method: method.toLowerCase(), headers: s.headers, muteHttpExceptions: true };
  if (body) { opt.payload = bytes; if (headers && headers['content-type']) opt.contentType = headers['content-type']; }
  return UrlFetchApp.fetch(s.url, opt);
}

/** רשימת כל הקבצים תחת תיקייה */
function r2List_(c, prefix) {
  const keys = []; let token = '';
  do {
    const q = { 'list-type': '2', prefix: prefix, 'max-keys': '1000' };
    if (token) q['continuation-token'] = token;
    const r = r2Request_(c, 'GET', '', q);
    if (r.getResponseCode() !== 200) throw new Error('Cloudflare ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
    const xml = r.getContentText();
    (xml.match(/<Key>([\s\S]*?)<\/Key>/g) || []).forEach(k => keys.push(xmlUnesc_(k.replace(/<\/?Key>/g, ''))));
    const m = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/);
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) && m ? xmlUnesc_(m[1]) : '';
  } while (token);
  return keys;
}
function xmlUnesc_(s) { return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'); }
function xmlEsc_(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;'); }

/** מחיקה סופית של כל הקבצים תחת תיקייה. מחזיר כמה נמחקו */
function r2DeletePrefix_(c, prefix) {
  if (!/^g\/[a-z0-9]{6,}\/$/.test(prefix)) throw new Error('bad prefix'); // הגנה: מוחקים רק תיקיית גלריה
  const keys = r2List_(c, prefix);
  for (let i = 0; i < keys.length; i += 1000) {
    const chunk = keys.slice(i, i + 1000);
    const body = '<?xml version="1.0" encoding="UTF-8"?><Delete><Quiet>true</Quiet>' + chunk.map(k => '<Object><Key>' + xmlEsc_(k) + '</Key></Object>').join('') + '</Delete>';
    const md5 = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, body, Utilities.Charset.UTF_8));
    const r = r2Request_(c, 'POST', '', { 'delete': '' }, body, { 'content-type': 'application/xml', 'content-md5': md5 });
    if (r.getResponseCode() !== 200) throw new Error('Cloudflare delete ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  }
  return keys.length;
}

/* ---- מזהים: r-<גלריה>-<קובץ>, כך שכל מקום באתר יודע לבנות כתובת לתמונה ---- */
function r2Id_(gid, fid) { return 'r-' + gid + '-' + fid; }
function r2Parse_(id) { const m = String(id || '').match(/^r-([a-z0-9]+)-([a-z0-9]+)$/); return m ? { gid: m[1], fid: m[2] } : null; }
function r2Url_(id, kind, ext) {
  const p = r2Parse_(id), c = r2Cfg_();
  if (!p || !c.pub) return '';
  return c.pub + 'g/' + p.gid + '/' + kind + '/' + p.fid + '.' + (kind === 'o' ? (ext || 'jpg') : 'jpg');
}

/** רשימת התמונות של גלריה מ-manifest.json (נשמר ב-R2 על ידי דף הניהול) */
function r2Tree_(g, fresh) {
  const key = 'man_' + g.data.gid;
  if (!fresh) { const cached = cacheGet_(key); if (cached) { try { return JSON.parse(cached); } catch (e) {} } }
  const c = r2Cfg_();
  let out = [];
  if (c.pub) {
    const r = UrlFetchApp.fetch(c.pub + 'g/' + g.data.gid + '/manifest.json?t=' + Date.now(), { muteHttpExceptions: true });
    if (r.getResponseCode() === 200) {
      try {
        const man = JSON.parse(r.getContentText());
        out = (man.sections || []).map(s => ({
          id: '', title: str_(s.title, 200),
          items: (s.items || []).filter(i => r2Parse_(i.id)).map(i => ({ id: i.id, n: str_(i.n, 200), w: +i.w || 3, h: +i.h || 2, e: String(i.e || 'jpg').replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 5) })),
        })).filter(s => s.items.length);
      } catch (e) {}
    }
  }
  cachePut_(key, JSON.stringify(out), LIST_CACHE_SECONDS);
  return out;
}

/** עץ התמונות של גלריה – Drive או R2 */
function treeOf_(g, fresh) {
  const tree = isR2_(g) ? r2Tree_(g, fresh) : listTree_(g.folderId, fresh);
  const ord = (g.data && g.data.secOrder) || [];
  if (!ord.length) return tree;
  const pos = t => { if (!t) return -1; const i = ord.indexOf(t); return i < 0 ? 1e6 : i; };
  return tree.map((s, i) => ({ s: s, i: i })).sort((a, b) => pos(a.s.title) - pos(b.s.title) || a.i - b.i).map(o => o.s);
}

function r2Dates_(d) {
  const created = new Date(d.createdAt || Date.now());
  const day = 864e5;
  const fmt = x => Utilities.formatDate(x, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return { closeAt: fmt(new Date(created.getTime() + R2_CLOSE_DAYS * day)), deleteAt: new Date(created.getTime() + R2_DELETE_DAYS * day).toISOString(), fmt: fmt };
}

/* ---- API לניהול ---- */

/** כתובות העלאה חתומות (שעה) לכל קובץ: מקור, תצוגה וממוזער */
function adminR2Presign(t, id, files, withManifest, withFaces) {
  admin_(t);
  const c = r2Need_();
  const g = rows_(T_GAL).find(r => r.id === id);
  if (!isR2_(g)) throw new Error('הגלריה לא נמצאה');
  if (g.data.purged) throw new Error('הגלריה כבר נמחקה');
  const gid = g.data.gid, base = 'g/' + gid + '/';
  const out = (files || []).slice(0, 60).map(f => {
    const fid = String(f.fid || '').replace(/[^a-z0-9]/g, '').slice(0, 20);
    const ext = String(f.ext || 'jpg').replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 5) || 'jpg';
    if (fid.length < 8) throw new Error('bad file id');
    return { fid: fid, o: r2Presign_(c, 'PUT', base + 'o/' + fid + '.' + ext), p: r2Presign_(c, 'PUT', base + 'p/' + fid + '.jpg'), t: r2Presign_(c, 'PUT', base + 't/' + fid + '.jpg') };
  });
  return { files: out, manifest: withManifest ? r2Presign_(c, 'PUT', base + 'manifest.json') : '', base: c.pub + base, gid: gid,
    faces: withFaces ? r2Presign_(c, 'PUT', base + 'faces.json') : '', facesOn: !!g.data.facesOn };
}

/** המק מדווח על מצב זיהוי הפנים בגלריה */
function adminFacesStatus(t, id, stt) {
  admin_(t);
  stt = stt || {};
  const res = withLock_(() => {
    const g = rows_(T_GAL).find(r => r.id === id);
    if (!g) throw new Error('הגלריה לא נמצאה');
    if (stt.on) g.data.facesOn = true;
    const was = (g.data.facesState || {}).st;
    g.data.facesState = { st: str_(stt.st, 20), n: +stt.n || 0, total: +stt.total || 0, faces: +stt.faces || 0, people: +stt.people || 0, err: str_(stt.err, 300), at: new Date().toISOString() };
    writeRow_(T_GAL, { id: g.id, slug: g.slug, folderId: g.folderId, data: g.data, updatedAt: g.updatedAt }, g._row);
    return { ok: true, g: g, was: was };
  });
  const st = res.g.data.facesState, name = res.g.data.title || res.g.slug;
  if (st.st !== res.was && (st.st === 'done' || st.st === 'error')) {
    pushQueue_(st.st === 'done'
      ? { title: 'זיהוי הפנים הסתיים ✓', body: name + ' · נמצאו ' + st.people + ' אנשים', url: siteUrl_() + '?g=' + encodeURIComponent(res.g.slug), tag: 'f-' + id }
      : { title: 'זיהוי הפנים נכשל', body: name + ' · ' + st.err, url: 'admin.html', tag: 'f-' + id });
  }
  return { ok: true };
}
function adminFacesState(t, id) {
  admin_(t);
  const g = rows_(T_GAL).find(r => r.id === id);
  return { facesOn: !!(g && g.data.facesOn), facesState: (g && g.data.facesState) || null };
}

/** אחרי העלאה: מרעננים את הרשימה, קובעים תמונת שער ומעדכנים את דף התצוגה המקדימה */
function adminR2Done(t, id) {
  admin_(t);
  const g = rows_(T_GAL).find(r => r.id === id);
  if (!isR2_(g)) throw new Error('הגלריה לא נמצאה');
  const tree = r2Tree_(g, true);
  const count = tree.reduce((a, s) => a + s.items.length, 0);
  const first = tree.length && tree[0].items.length ? tree[0].items[0].id : '';
  withLock_(() => {
    const cur = rows_(T_GAL).find(r => r.id === id);
    if (!cur) return;
    if (!cur.data.coverId || !tree.some(s => s.items.some(i => i.id === cur.data.coverId))) cur.data.coverId = first;
    cur.data.count = count;
    writeRow_(T_GAL, { id: cur.id, slug: cur.slug, folderId: cur.folderId, data: cur.data, updatedAt: new Date().toISOString() }, cur._row);
  });
  let warn = '';
  const gNow = rows_(T_GAL).find(r => r.id === id);
  if (props_().getProperty('GH_TOKEN')) {
    try { publishSharePage_(gNow); } catch (e) { warn = 'דף התצוגה המקדימה לא עודכן: ' + e.message; }
  }
  try {
    pushQueue_({ title: 'הגלריה עלתה ✓', body: (gNow.data.title || gNow.slug) + ' · ' + count + ' תמונות. רוצה לבחור תמונות לתיק העבודות?', url: 'admin.html#pick/' + id, tag: 'g-' + id });
  } catch (e) {}
  return { count: count, warn: warn };
}

/* ---- הארכה שהלקוח מבקש ---- */
function requestExtension(slug, name) {
  const g = findGallery_(slug);
  if (!isR2_(g)) throw new Error('notfound');
  const d = g.data;
  if (d.purged || d.status === 'archived') throw new Error('unavailable');
  if (d.extended) return { error: 'already' };
  if (galleryState_(g) !== 'expired') return { ok: true, expires: d.expires };
  const deleteAt = new Date(d.deleteAt || r2Dates_(d).deleteAt);
  const end = new Date(Math.min(Date.now() + R2_EXTEND_DAYS * 864e5, deleteAt.getTime() - 864e5));
  if (end.getTime() <= Date.now()) return { error: 'late' };
  const fmt = r2Dates_(d).fmt;
  withLock_(() => {
    const cur = rows_(T_GAL).find(r => r.id === g.id);
    cur.data.expires = fmt(end);
    cur.data.extended = new Date().toISOString();
    writeRow_(T_GAL, { id: cur.id, slug: cur.slug, folderId: cur.folderId, data: cur.data, updatedAt: new Date().toISOString() }, cur._row);
  });
  try {
    const to = settings_().notifyEmail || accountEmail_();
    if (to) MailApp.sendEmail({ to: to, name: settings_().studioName || 'גלריות',
      subject: 'הארכה לגלריה: ' + (d.title || g.slug),
      body: 'הלקוח' + (name ? ' (' + str_(name, 80) + ')' : '') + ' ביקש הארכה לגלריה "' + (d.title || g.slug) + '".\nהגלריה פתוחה שוב עד ' + fmt(end) + '.\nהתמונות יימחקו לצמיתות ב-' + fmt(deleteAt) + '.' });
  } catch (e) {}
  return { ok: true, expires: fmt(end) };
}

/* ---- ניקוי יומי: מוחק מ-Cloudflare גלריות שעבר עליהן חודש ---- */
function dailyCleanup() {
  const R = remote_(); if (R) return R.dailyCleanup();
  const c = r2Cfg_();
  if (!c.on) return;
  const now = Date.now(), done = [];
  rows_(T_GAL).filter(g => isR2_(g) && !g.data.purged).forEach(g => {
    const del = new Date(g.data.deleteAt || r2Dates_(g.data).deleteAt).getTime();
    if (del > now) return;
    try {
      const n = r2DeletePrefix_(c, 'g/' + g.data.gid + '/');
      withLock_(() => {
        const cur = rows_(T_GAL).find(r => r.id === g.id);
        if (!cur) return;
        cur.data.purged = new Date().toISOString(); cur.data.status = 'archived';
        writeRow_(T_GAL, { id: cur.id, slug: cur.slug, folderId: cur.folderId, data: cur.data, updatedAt: new Date().toISOString() }, cur._row);
      });
      cacheDel_('man_' + g.data.gid);
      if (g.data.sharePage) { try { deleteSharePage_(g.slug); } catch (e) {} }
      done.push((g.data.title || g.slug) + ' (' + n + ' קבצים)');
    } catch (e) { console.error('cleanup ' + g.slug + ': ' + e); }
  });
  if (done.length) {
    try {
      const to = settings_().notifyEmail || accountEmail_();
      if (to) MailApp.sendEmail({ to: to, name: settings_().studioName || 'גלריות', subject: 'נמחקו גלריות שעבר עליהן חודש',
        body: 'הגלריות האלה נמחקו מ-Cloudflare לצמיתות:\n\n' + done.join('\n') });
    } catch (e) {}
  }
}

function ensureCleanupTrigger_() {
  const has = ScriptApp.getProjectTriggers().some(tr => tr.getHandlerFunction() === 'dailyCleanup');
  if (!has) ScriptApp.newTrigger('dailyCleanup').timeBased().everyDays(1).atHour(4).create();
}

/* ════════════════════ תיק העבודות (yehudasitbon.github.io) ════════════════════ */
// האתר יושב ב-GitHub. דף הניהול מכין את התמונות בדפדפן, השרת מעלה אותן כ-blobs ויוצר commit אחד לכל שינוי

function pfRepo_() { return props_().getProperty('PF_REPO') || 'yehudasitbon/yehudasitbon.github.io'; }
function pfTok_() { const t = props_().getProperty('PF_TOKEN'); if (!t) throw new Error('תיק העבודות עוד לא מחובר. הדביקו את מפתח ה-GitHub שלו בהגדרות'); return t; }
function pfApi_(method, path, body) {
  const opt = { method: method.toLowerCase(), headers: ghHeaders_(pfTok_()), muteHttpExceptions: true };
  if (body) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(body); }
  const r = UrlFetchApp.fetch('https://api.github.com/repos/' + pfRepo_() + path, opt);
  const code = r.getResponseCode();
  if (code >= 300) throw new Error('GitHub ' + code + ': ' + r.getContentText().slice(0, 200));
  return code === 204 ? {} : JSON.parse(r.getContentText());
}
function pfSite_() { const r = pfRepo_().split('/'); return /\.github\.io$/i.test(r[1]) ? 'https://' + r[1] + '/' : 'https://' + r[0] + '.github.io/' + r[1] + '/'; }

/** קורא את data.js העדכני ישר מ-GitHub (בלי המטמון של האתר) */
function adminPfLoad(t) {
  admin_(t);
  const meta = pfApi_('GET', '/contents/assets/js/data.js?ref=main');
  const txt = Utilities.newBlob(Utilities.base64Decode(meta.content.replace(/\s/g, ''))).getDataAsString('UTF-8');
  const data = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1));
  return { data: data, site: pfSite_(), repo: pfRepo_() };
}

/** מעלה קובץ (base64) ומחזיר את ה-sha שלו. ה-commit נעשה אחר כך בבת אחת */
function adminPfBlob(t, b64) {
  admin_(t);
  if (!b64 || b64.length > 8e6) throw new Error('קובץ גדול מדי');
  return { sha: pfApi_('POST', '/git/blobs', { content: b64, encoding: 'base64' }).sha };
}

/** commit אחד: קבצים חדשים, קבצים למחיקה ו-data.js מעודכן */
function adminPfCommit(t, files, deletes, data, message) {
  admin_(t);
  const okPath = p => /^photos\/[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9-]+\.jpg$/i.test(String(p || ''));
  if (!data || !Array.isArray(data.categories)) throw new Error('bad data');
  const tree = [];
  (files || []).forEach(f => { if (!okPath(f.path) || !/^[a-f0-9]{40}$/.test(f.sha)) throw new Error('bad file ' + f.path); tree.push({ path: f.path, mode: '100644', type: 'blob', sha: f.sha }); });
  (deletes || []).forEach(p => { if (!okPath(p)) throw new Error('bad delete ' + p); tree.push({ path: p, mode: '100644', type: 'blob', sha: null }); });
  const js = '/* מנוהל מדף הניהול של הגלריות (תיק עבודות). אפשר לערוך שם */\nwindow.PORTFOLIO = ' + JSON.stringify(data) + ';\n';
  tree.push({ path: 'assets/js/data.js', mode: '100644', type: 'blob', content: js });
  return withLock_(() => {
    const ref = pfApi_('GET', '/git/ref/heads/main');
    const head = ref.object.sha;
    const base = pfApi_('GET', '/git/commits/' + head).tree.sha;
    const nt = pfApi_('POST', '/git/trees', { base_tree: base, tree: tree });
    const c = pfApi_('POST', '/git/commits', { message: str_(message, 200) || 'עדכון תיק עבודות', tree: nt.sha, parents: [head] });
    pfApi_('PATCH', '/git/refs/heads/main', { sha: c.sha });
    return { ok: true, commit: c.sha };
  });
}

/** הגלריה הוצעה לתיק העבודות: 'done' (נבחרו תמונות) או 'skip' (אולי בגלריה הבאה) */
function adminCreateShare(t, id, ids, name) {
  admin_(t);
  return withLock_(() => {
    const g = rows_(T_GAL).find(r => r.id === id);
    if (!g) throw new Error('הגלריה לא נמצאה');
    const idx = fileIndex_(g), seen = {};
    ids = (ids || []).map(cleanId_).filter(x => idx[x] && !seen[x] && (seen[x] = 1));
    if (!ids.length) throw new Error('אין תמונות לשיתוף');
    const shares = g.data.shares || {};
    const key = ids.join(',');
    let sid = Object.keys(shares).find(k => shares[k].ids.join(',') === key);
    if (!sid) {
      sid = randomId_(10);
      shares[sid] = { name: str_(name, 80), ids: ids, created: new Date().toISOString() };
      const ks = Object.keys(shares).sort((a, b) => String(shares[a].created).localeCompare(String(shares[b].created)));
      while (ks.length > 40) delete shares[ks.shift()];
      g.data.shares = shares;
      writeRow_(T_GAL, { id: g.id, slug: g.slug, folderId: g.folderId, data: g.data, updatedAt: g.updatedAt }, g._row);
    }
    return { sid: sid, n: ids.length, url: siteUrl_() + '?g=' + encodeURIComponent(g.slug) + '&s=' + sid };
  });
}

function adminPfMark(t, id, how) {
  admin_(t);
  return withLock_(() => {
    const g = rows_(T_GAL).find(r => r.id === id);
    if (!g) throw new Error('הגלריה לא נמצאה');
    g.data.pfOffer = how === 'done' ? 'done' : 'skip';
    writeRow_(T_GAL, { id: g.id, slug: g.slug, folderId: g.folderId, data: g.data, updatedAt: g.updatedAt }, g._row);
    return { ok: true };
  });
}

/* ════════════════════ עדכון אוטומטי של השרת מ-GitHub ════════════════════ */
// הקוד העדכני יושב ב-GitHub בקובץ server/Code.gs (בלי הסיסמה). השרת בודק אותו כל כמה דקות,
// ואם יש שם גרסה חדשה יותר – מריץ אותה במקום הקוד שמודבק כאן. אם משהו נכשל – ממשיך עם הקוד המודבק.
const SELF_SRC_PATH = 'server/Code.gs', SELF_CHECK_SEC = 300, SELF_CHUNK = 40000;
var __REMOTE;

function ghRaw_(path) {
  const tok = props_().getProperty('GH_TOKEN');
  const r = tok
    ? UrlFetchApp.fetch(ghPath_(path), { headers: { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github.raw', 'X-GitHub-Api-Version': '2022-11-28' }, muteHttpExceptions: true })
    : UrlFetchApp.fetch('https://raw.githubusercontent.com/' + ghRepo_() + '/main/' + path + '?t=' + Date.now(), { muteHttpExceptions: true });
  if (r.getResponseCode() === 404) return null;
  if (r.getResponseCode() >= 300) throw new Error('GitHub ' + r.getResponseCode());
  return r.getContentText();
}
const verOf_ = src => ((src || '').match(/const CODE_VERSION = '([^']+)'/) || [])[1] || '';

function remoteSrc_(force) {
  const c = CacheService.getScriptCache();
  if (force || !c.get('rs_chk')) {
    try {
      const src = ghRaw_(SELF_SRC_PATH);
      if (src && /function doPost\(/.test(src) && verOf_(src)) {
        const parts = {}, n = Math.ceil(src.length / SELF_CHUNK);
        for (let i = 0; i < n; i++) parts['rs_' + i] = src.slice(i * SELF_CHUNK, (i + 1) * SELF_CHUNK);
        parts.rs_n = String(n);
        c.putAll(parts, 21600);
      }
    } catch (e) {}
    c.put('rs_chk', '1', SELF_CHECK_SEC);
  }
  const n = Number(c.get('rs_n') || 0);
  if (!n) return '';
  const keys = []; for (let i = 0; i < n; i++) keys.push('rs_' + i);
  const got = c.getAll(keys);
  if (keys.some(k => got[k] == null)) return '';
  return keys.map(k => got[k]).join('');
}

function remote_(force) {
  if (globalThis.__IN_REMOTE) return null;           // אנחנו כבר בתוך הקוד מ-GitHub
  if (__REMOTE !== undefined && !force) return __REMOTE;
  __REMOTE = null;
  try {
    let src = remoteSrc_(force);
    if (!src || !(verOf_(src) > CODE_VERSION)) return null;
    src = src.replace(/^const ADMIN_PASSWORD = .*$/m, () => 'const ADMIN_PASSWORD = ' + JSON.stringify(ADMIN_PASSWORD) + ';');
    const mod = new Function(src + '\n;return { doPost: doPost, doGet: doGet, dailyCleanup: dailyCleanup };')();
    const wrap = fn => function () { globalThis.__IN_REMOTE = true; try { return fn.apply(null, arguments); } finally { globalThis.__IN_REMOTE = false; } };
    __REMOTE = { doPost: wrap(mod.doPost), doGet: wrap(mod.doGet), dailyCleanup: wrap(mod.dailyCleanup) };
  } catch (e) { console.error('remote code failed: ' + e); __REMOTE = null; }
  return __REMOTE;
}

function adminServerInfo(t) {
  admin_(t);
  let latest = '';
  try { latest = verOf_(remoteSrc_(false)); } catch (e) {}
  return { version: CODE_VERSION, latest: latest };
}

// הכפתור "עדכון שרת": מושך עכשיו (בלי לחכות 5 דקות). הבקשה הבאה כבר תרוץ על הקוד החדש
function adminSelfUpdate(t) {
  admin_(t);
  const src = remoteSrc_(true);
  if (!src) throw new Error('לא הצלחתי לקרוא את הקוד מ-GitHub');
  try { new Function(src); } catch (e) { if (e instanceof SyntaxError) throw new Error('יש שגיאה בקוד שב-GitHub, השרת ממשיך עם הגרסה הקודמת: ' + e.message); }
  return { ok: true, from: CODE_VERSION, to: verOf_(src) };
}

/* ════════════════════ שליטה במק מרחוק (מהטלפון) ════════════════════ */
// הטלפון משאיר בקשה (דפדוף בתיקיות / סריקה / התחלת העלאה), המעלה במק אוסף אותה כל כמה שניות ומחזיר תשובה
const RM_OPS = { ls: 1, scan: 1, add: 1, faces: 1 };
function devOf_(t) {
  admin_(t);
  const p = String(t).split('.');
  if (p[0] !== 'd' || !devices_()[p[1]]) throw new Error('auth');
  return p[1];
}
function adminRemoteDevices(t) {
  admin_(t);
  const d = devices_(), c = CacheService.getScriptCache();
  const seen = c.getAll(Object.keys(d).map(id => 'rm_seen_' + id));
  return { devices: Object.keys(d).map(id => ({ id: id, name: d[id].name, online: Date.now() - Number(seen['rm_seen_' + id] || 0) < 60000 })) };
}
function adminRemote(t, dev, op, args) {
  admin_(t);
  if (!String(t || '').startsWith('a.')) throw new Error('auth');
  dev = cleanId_(dev);
  if (!devices_()[dev]) throw new Error('המחשב לא נמצא');
  if (!RM_OPS[op]) throw new Error('bad op');
  const id = randomId_(12), c = CacheService.getScriptCache();
  withLock_(() => {
    let q = []; try { q = JSON.parse(c.get('rm_q_' + dev) || '[]'); } catch (e) {}
    q.push({ id: id, op: op, args: args || {}, ts: Date.now() });
    c.put('rm_q_' + dev, JSON.stringify(q.slice(-20)), 600);
  });
  return { id: id };
}
function adminRemoteResult(t, id) {
  admin_(t);
  const v = CacheService.getScriptCache().get('rm_r_' + cleanId_(id));
  return v ? JSON.parse(v) : { pending: true };
}
function remotePull(t) {
  const dev = devOf_(t), c = CacheService.getScriptCache();
  c.put('rm_seen_' + dev, String(Date.now()), 300);
  if (!c.get('rm_q_' + dev)) return { reqs: [] };
  let q = [];
  withLock_(() => { try { q = JSON.parse(c.get('rm_q_' + dev) || '[]'); } catch (e) {} c.remove('rm_q_' + dev); });
  return { reqs: q.filter(r => Date.now() - r.ts < 120000) };
}
function remoteDone(t, id, result) {
  devOf_(t);
  let s = JSON.stringify(result || {});
  if (s.length > 95000) s = JSON.stringify({ error: 'התשובה גדולה מדי' });
  CacheService.getScriptCache().put('rm_r_' + cleanId_(id), s, 600);
  return { ok: true };
}

/* ════════════════════ התראות (Web Push) ════════════════════ */
// המעלה במק מחזיק את המפתח הפרטי ושולח את ההתראות (ל-Apps Script אין את ההצפנה הנדרשת).
// השרת שומר את רשימת המכשירים שנרשמו ותור של הודעות שמחכות לשליחה

function pushSubs_() { try { return JSON.parse(props_().getProperty('PUSH_SUBS') || '[]'); } catch (e) { return []; } }
function pushQueue_(msg) {
  withLock_(() => {
    let q = []; try { q = JSON.parse(props_().getProperty('PUSH_Q') || '[]'); } catch (e) {}
    q.push(Object.assign({ at: new Date().toISOString() }, msg));
    props_().setProperty('PUSH_Q', JSON.stringify(q.slice(-20)));
  });
  try { fcmSendAll_(Object.assign({ type: 'event' }, msg)); } catch (e) { console.error('fcm: ' + e); props_().setProperty('FCM_LAST', JSON.stringify({ at: new Date().toISOString(), title: String(msg.title || ''), sent: 0, err: String(e.message || e).slice(0, 200) })); }
}

/* ───── התראות לאפליקציית האנדרואיד (Firebase Cloud Messaging) ───── */
function fcmKey_() { try { return JSON.parse(props_().getProperty('FCM_KEY') || 'null'); } catch (e) { return null; } }
function fcmTokens_() { try { return JSON.parse(props_().getProperty('FCM_TOKENS') || '[]'); } catch (e) { return []; } }
/** טוקן גישה לגוגל (JWT חתום במפתח החשבון), נשמר במטמון 50 דקות */
function fcmAccess_() {
  const c = CacheService.getScriptCache(), hit = c.get('fcm_at');
  if (hit) return hit;
  const k = fcmKey_(); if (!k) throw new Error('אין מפתח Firebase');
  const now = Math.floor(Date.now() / 1000);
  const b64 = o => Utilities.base64EncodeWebSafe(typeof o === 'string' ? o : JSON.stringify(o)).replace(/=+$/, '');
  const head = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(head, k.private_key)).replace(/=+$/, '');
  const r = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', { method: 'post', muteHttpExceptions: true,
    payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: head + '.' + sig } });
  if (r.getResponseCode() !== 200) throw new Error('המפתח של Firebase לא התקבל בגוגל: ' + r.getContentText().slice(0, 200));
  const at = JSON.parse(r.getContentText()).access_token;
  c.put('fcm_at', at, 3000);
  return at;
}
/** שולח הודעת נתונים לכל המכשירים הרשומים. מכשיר שההרשמה שלו פגה – יורד מהרשימה */
function fcmSendAll_(data) {
  const k = fcmKey_(), toks = fcmTokens_();
  if (!k || !toks.length) return 0;
  const at = fcmAccess_(), d = {};
  Object.keys(data).forEach(x => { if (data[x] != null) d[x] = String(data[x]); });
  const reqs = toks.map(x => ({ url: 'https://fcm.googleapis.com/v1/projects/' + k.project_id + '/messages:send', method: 'post', contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + at }, muteHttpExceptions: true,
    payload: JSON.stringify({ message: { token: x.token, data: d, android: { priority: 'high', ttl: data.type === 'progress' ? '300s' : '86400s' } } }) }));
  const res = UrlFetchApp.fetchAll(reqs), dead = {};
  let err = '';
  res.forEach((r, i) => { const c = r.getResponseCode(); if (c === 404 || (c === 400 && /UNREGISTERED|INVALID_ARGUMENT/.test(r.getContentText()))) dead[toks[i].token] = 1; else if (c >= 300) { err = c + ' ' + r.getContentText().slice(0, 200); console.error('fcm ' + err); } });
  if (data.type !== 'progress') props_().setProperty('FCM_LAST', JSON.stringify({ at: new Date().toISOString(), title: String(data.title || '').slice(0, 80), sent: toks.length - Object.keys(dead).length - (err ? 1 : 0), dead: Object.keys(dead).length, err: err }));
  if (Object.keys(dead).length) withLock_(() => props_().setProperty('FCM_TOKENS', JSON.stringify(fcmTokens_().filter(x => !dead[x.token]))));
  return toks.length - Object.keys(dead).length;
}
function adminFcmRegister(t, token, name) {
  admin_(t);
  token = String(token || '').trim();
  if (!/^[\w:\-]{20,400}$/.test(token)) throw new Error('bad token');
  withLock_(() => {
    const list = fcmTokens_().filter(x => x.token !== token && x.name !== str_(name, 60));
    list.push({ token: token, name: str_(name, 60) || 'אנדרואיד', at: new Date().toISOString() });
    props_().setProperty('FCM_TOKENS', JSON.stringify(list.slice(-10)));
  });
  return { ok: true, fcmOn: !!fcmKey_() };
}
function adminFcmTest(t) {
  admin_(t);
  if (!fcmKey_()) throw new Error('עוד לא הועלה מפתח Firebase בהגדרות');
  const n = fcmSendAll_({ type: 'event', title: 'בדיקת התראות ✓', body: 'אם רואים את זה – ההתראות לאפליקציה עובדות', url: 'admin.html', tag: 'test' });
  if (!n) throw new Error('אין עדיין מכשירים רשומים. פתחו את האפליקציה בטלפון ונסו שוב');
  return { ok: true, n: n };
}
/** המעלה במק מדווח התקדמות – נשלח לאפליקציה כפס התקדמות אמיתי */
function fcmProgress(t, m) {
  admin_(t);
  m = m || {};
  return { n: fcmSendAll_({ type: 'progress', tag: str_(m.tag, 60), title: str_(m.title, 120), pct: Math.max(0, Math.min(100, +m.pct || 0)), text: str_(m.text, 200), url: str_(m.url, 200) }) };
}
/** המעלה במק מפרסם את המפתח הציבורי שלו */
function pushSetup(t, pub) {
  admin_(t);
  pub = String(pub || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (pub.length < 80) throw new Error('bad key');
  if (props_().getProperty('PUSH_PUB') !== pub) { props_().setProperty('PUSH_PUB', pub); props_().setProperty('PUSH_SUBS', '[]'); }
  return { ok: true };
}
function adminPushKey(t) { admin_(t); return { pub: props_().getProperty('PUSH_PUB') || '', count: pushSubs_().length }; }
function adminPushSubscribe(t, sub, name) {
  admin_(t);
  if (!sub || !/^https:\/\//.test(sub.endpoint || '') || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) throw new Error('bad subscription');
  withLock_(() => {
    const subs = pushSubs_().filter(x => x.endpoint !== sub.endpoint);
    subs.push({ endpoint: String(sub.endpoint).slice(0, 600), keys: { p256dh: String(sub.keys.p256dh).slice(0, 200), auth: String(sub.keys.auth).slice(0, 60) }, name: str_(name, 60), at: new Date().toISOString() });
    props_().setProperty('PUSH_SUBS', JSON.stringify(subs.slice(-15)));
  });
  return { ok: true, count: pushSubs_().length };
}
function adminPushTest(t) { admin_(t); pushQueue_({ title: 'בדיקת התראות ✓', body: 'אם רואים את זה – ההתראות עובדות', url: 'admin.html' }); return { ok: true }; }
/** המעלה במק אוסף את ההודעות שמחכות ואת רשימת המכשירים */
/** רשימת המכשירים להתראות (המעלה במק שולח התראות התקדמות ישירות) */
function pushSubs(t) { admin_(t); return { subs: pushSubs_() }; }
function pushPull(t) {
  admin_(t);
  let q = [];
  withLock_(() => { try { q = JSON.parse(props_().getProperty('PUSH_Q') || '[]'); } catch (e) {} props_().setProperty('PUSH_Q', '[]'); });
  return { queue: q, subs: q.length ? pushSubs_() : [] };
}
/** מכשירים שההרשמה שלהם פגה */
function pushDrop(t, endpoints) {
  admin_(t);
  const drop = {}; (endpoints || []).forEach(e => { drop[e] = 1; });
  withLock_(() => props_().setProperty('PUSH_SUBS', JSON.stringify(pushSubs_().filter(x => !drop[x.endpoint]))));
  return { ok: true };
}

/* ════════════════════ מעקב העלאות (מכל מכשיר) ════════════════════ */
// המכשיר שמעלה מדווח כל כמה שניות. המצב החי נשמר במטמון, וההיסטוריה בגיליון

function upClean_(r) {
  r = r || {};
  const n = k => Math.max(0, Number(r[k]) || 0);
  return {
    uid: String(r.uid || '').replace(/[^a-z0-9]/g, '').slice(0, 20), device: str_(r.device, 60), galleryId: str_(r.galleryId, 20),
    title: str_(r.title, 200), done: n('done'), n: n('n'), bytes: n('bytes'), total: n('total'), speed: n('speed'),
    failed: n('failed'), cur: str_(r.cur, 200), state: ['uploading', 'paused', 'done', 'stopped', 'error'].indexOf(r.state) >= 0 ? r.state : 'uploading',
    started: str_(r.started, 40),
  };
}

function adminUpReport(t, rep) {
  admin_(t);
  const r = upClean_(rep);
  if (r.uid.length < 6) throw new Error('bad upload id');
  r.at = new Date().toISOString();
  const cache = CacheService.getScriptCache();
  cache.put('up_' + r.uid, JSON.stringify(r), 21600);
  const idx = JSON.parse(cache.get('up_index') || '[]');
  if (idx.indexOf(r.uid) < 0) { idx.unshift(r.uid); cache.put('up_index', JSON.stringify(idx.slice(0, 40)), 21600); }
  // בתחילת העלאה ובסופה – רישום בהיסטוריה
  const final = r.state === 'done' || r.state === 'stopped' || r.state === 'error';
  if (final || rep.first) {
    withLock_(() => {
      const old = rows_(T_UPL).find(x => x.id === r.uid);
      writeRow_(T_UPL, { id: r.uid, data: r, updatedAt: r.at }, old && old._row);
    });
  }
  const cmd = cache.get('upcmd_' + r.uid) || '';
  if (cmd) cache.remove('upcmd_' + r.uid);
  return { cmd: cmd };
}

function adminUpList(t) {
  admin_(t);
  const cache = CacheService.getScriptCache();
  const idx = JSON.parse(cache.get('up_index') || '[]');
  const got = idx.length ? cache.getAll(idx.map(u => 'up_' + u)) : {};
  const live = idx.map(u => got['up_' + u]).filter(Boolean).map(x => JSON.parse(x));
  const liveIds = {}; live.forEach(x => { liveIds[x.uid] = 1; });
  const cutoff = Date.now() - 60 * 864e5;
  const hist = rows_(T_UPL).filter(x => !liveIds[x.id] && new Date(x.updatedAt).getTime() > cutoff).map(x => x.data);
  const all = live.concat(hist).sort((a, b) => String(b.started || b.at).localeCompare(String(a.started || a.at))).slice(0, 80);
  return { uploads: all, now: new Date().toISOString() };
}

function adminUpCmd(t, uid, cmd) {
  admin_(t);
  if (['pause', 'resume', 'stop'].indexOf(cmd) < 0) throw new Error('bad command');
  CacheService.getScriptCache().put('upcmd_' + String(uid).replace(/[^a-z0-9]/g, ''), cmd, 600);
  return { ok: true };
}

/* ════════════════════ דפי תצוגה מקדימה (וואטסאפ / פייסבוק) ════════════════════ */

function adminPublishAll(t) {
  admin_(t);
  if (!props_().getProperty('GH_TOKEN')) throw new Error('קודם צריך לחבר את GitHub בהגדרות');
  const start = Date.now();
  let done = 0, failed = 0, left = 0;
  rows_(T_GAL).forEach(g => {
    if (Date.now() - start > 4.5 * 60 * 1000) { left++; return; } // מגבלת זמן של גוגל
    try { publishSharePage_(g); done++; } catch (e) { failed++; console.error(e); }
  });
  return { done: done, failed: failed, left: left };
}

function shareUrl_(g) {
  return siteUrl_() + (g && g.data && g.data.sharePage ? 'g/' + g.slug + '/' : '?g=' + (g ? g.slug : ''));
}

function ghRepo_() {
  const saved = props_().getProperty('GH_REPO');
  if (saved) return saved;
  const m = siteUrl_().match(/^https:\/\/([\w-]+)\.github\.io\/([\w.-]+)?/i);
  if (!m) return '';
  return m[1] + '/' + (m[2] || (m[1] + '.github.io'));
}
function ghHeaders_(tok) {
  return { Authorization: 'Bearer ' + (tok || props_().getProperty('GH_TOKEN')), Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
}
function ghPath_(path) { return 'https://api.github.com/repos/' + ghRepo_() + '/contents/' + path.split('/').map(encodeURIComponent).join('/'); }
function ghSha_(path) {
  const r = UrlFetchApp.fetch(ghPath_(path), { headers: ghHeaders_(), muteHttpExceptions: true });
  return r.getResponseCode() === 200 ? JSON.parse(r.getContentText()).sha : null;
}
function ghPut_(path, bytes, message) {
  const sha = ghSha_(path);
  const body = { message: message, content: Utilities.base64Encode(bytes) };
  if (sha) body.sha = sha;
  const r = UrlFetchApp.fetch(ghPath_(path), { method: 'put', headers: ghHeaders_(), contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true });
  if (r.getResponseCode() >= 300) throw new Error('GitHub ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 150));
}
function ghDelete_(path, message) {
  const sha = ghSha_(path);
  if (!sha) return;
  UrlFetchApp.fetch(ghPath_(path), { method: 'delete', headers: ghHeaders_(), contentType: 'application/json', payload: JSON.stringify({ message: message, sha: sha }), muteHttpExceptions: true });
}

function publishSharePage_(g) {
  if (!g || !ghRepo_()) throw new Error('לא ידוע לאיזה repo ב-GitHub להעלות (בדקו בהגדרות)');
  const d = g.data, slug = g.slug, site = siteUrl_();
  if (!site) throw new Error('כתובת האתר לא ידועה. היכנסו פעם אחת לדף הניהול מהאתר עצמו');
  const base = 'g/' + slug + '/';
  // תמונת השער נשמרת ב-GitHub עצמו, כדי שוואטסאפ יטען אותה בוודאות
  let hasImg = false;
  if (d.coverId) {
    let img = null;
    const coverUrls = r2Parse_(d.coverId) ? [r2Url_(d.coverId, 'p'), r2Url_(d.coverId, 't')]
      : [1200, 900, 700].map(w => 'https://lh3.googleusercontent.com/d/' + d.coverId + '=w' + w);
    coverUrls.some(u => {
      try {
        const r = UrlFetchApp.fetch(u, { muteHttpExceptions: true, followRedirects: true });
        if (r.getResponseCode() === 200) { img = r.getBlob().getBytes(); return img.length < 450 * 1024; }
      } catch (e) {}
      return false;
    });
    if (img) { ghPut_(base + 'cover.jpg', img, 'תצוגה מקדימה: ' + slug); hasImg = true; }
  }
  const s = settings_();
  const title = d.title || slug;
  const desc = [d.client, d.date ? Utilities.formatDate(new Date(d.date + 'T12:00:00'), Session.getScriptTimeZone(), 'dd.MM.yyyy') : '', s.studioName].filter(String).join(' · ');
  const e = x => String(x || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pageUrl = site + base, target = site + '?g=' + encodeURIComponent(slug), imgUrl = pageUrl + 'cover.jpg?v=' + (d.coverId || '').slice(-6);
  const html = '<!DOCTYPE html>\n<html lang="' + (d.lang === 'en' ? 'en' : 'he') + '"><head><meta charset="utf-8">\n'
    + '<title>' + e(title) + (s.studioName ? ' | ' + e(s.studioName) : '') + '</title>\n'
    + '<meta name="robots" content="noindex">\n'
    + '<meta property="og:type" content="website">\n'
    + '<meta property="og:title" content="' + e(title) + '">\n'
    + (desc ? '<meta property="og:description" content="' + e(desc) + '">\n' : '')
    + '<meta property="og:url" content="' + e(pageUrl) + '">\n'
    + (s.studioName ? '<meta property="og:site_name" content="' + e(s.studioName) + '">\n' : '')
    + (hasImg ? '<meta property="og:image" content="' + e(imgUrl) + '">\n<meta name="twitter:card" content="summary_large_image">\n' : '')
    + '<meta name="viewport" content="width=device-width,initial-scale=1">\n'
    + '<script>location.replace(' + JSON.stringify(target) + ' + location.hash);</script>\n'
    + '</head><body style="font-family:sans-serif;text-align:center;padding:40px"><a href="' + e(target) + '">' + e(title) + '</a></body></html>\n';
  ghPut_(base + 'index.html', Utilities.newBlob(html).getBytes(), 'תצוגה מקדימה: ' + slug);
  if (!d.sharePage) {
    withLock_(() => {
      const cur = rows_(T_GAL).find(r => r.id === g.id);
      if (!cur) return;
      cur.data.sharePage = true;
      writeRow_(T_GAL, { id: cur.id, slug: cur.slug, folderId: cur.folderId, data: cur.data, updatedAt: cur.updatedAt }, cur._row);
    });
    d.sharePage = true;
  }
}

function deleteSharePage_(slug) {
  ghDelete_('g/' + slug + '/index.html', 'הסרת תצוגה מקדימה: ' + slug);
  ghDelete_('g/' + slug + '/cover.jpg', 'הסרת תצוגה מקדימה: ' + slug);
}

/* ════════════════════ מייל ════════════════════ */

function notifySelection_(g, v) {
  const to = settings_().notifyEmail || accountEmail_();
  if (!to) return;
  const names = fileIndex_(g);
  const files = (v.favs || []).map(id => names[id] || id);
  const studio = settings_().studioName || 'גלריות';
  const title = g.data.title || g.slug;
  const body = [
    'התקבלה בחירת תמונות בגלריה "' + title + '"',
    '',
    'שם: ' + (v.name || '—'),
    'אימייל: ' + (v.email || '—'),
    'מספר תמונות: ' + files.length,
    v.note ? '\nהערה מהלקוח:\n' + v.note : '',
    '',
    'שמות הקבצים:',
    files.join('\n'),
    '',
    'לצפייה בממשק הניהול: ' + siteUrl_() + 'admin.html',
  ].join('\n');
  const opts = { to: to, subject: 'בחירת תמונות: ' + title + ' — ' + (v.name || 'לקוח'), body: body, name: studio };
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email || '')) opts.replyTo = v.email;
  MailApp.sendEmail(opts);
}

function notifyReview_(g, r) {
  const to = settings_().notifyEmail || accountEmail_();
  if (!to) return;
  const title = g.data.title || g.slug;
  const stars = r.rating ? '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating) : '';
  MailApp.sendEmail({
    to: to, name: settings_().studioName || 'גלריות',
    subject: 'המלצה חדשה: ' + (r.name || 'לקוח') + ' — ' + title,
    body: ['התקבלה המלצה חדשה בגלריה "' + title + '"', '', 'שם: ' + (r.name || '—'), stars ? 'דירוג: ' + stars : '', '', r.text || '', '',
      'לכל ההמלצות: ' + siteUrl_() + 'admin.html'].join('\n'),
  });
}

/* ════════════════════ עזרים ════════════════════ */

function props_() { return PropertiesService.getScriptProperties(); }
function settings_() { try { return JSON.parse(props_().getProperty('SETTINGS') || '{}'); } catch (e) { return {}; } }
function publicSettings_() {
  const s = settings_();
  const o = {};
  ['studioName', 'tagline', 'logoId', 'logoUrl', 'logoSize', 'gridSize', 'gridGap', 'accent', 'phone', 'whatsapp', 'instagram', 'facebook', 'website', 'email']
    .forEach(k => { o[k] = s[k] || ''; });
  o.r2Public = props_().getProperty('R2_PUBLIC') || '';
  if (!o.accent) o.accent = '#1a1a1a';
  if (!o.logoSize) o.logoSize = 'l';
  if (!o.gridSize) o.gridSize = 'm';
  if (!o.gridGap) o.gridGap = 'm';
  return o;
}
function siteUrl_() { return props_().getProperty('SITE_URL') || ''; }
function accountEmail_() { try { return Session.getEffectiveUser().getEmail() || ''; } catch (e) { return ''; } }
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function cleanVisitor_(v) {
  v = v || {};
  const key = String(v.key || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  if (key.length < 8) throw new Error('visitor');
  return { key: key, name: str_(v.name, 80), email: str_(v.email, 120) };
}
function cleanId_(s) { return String(s || '').replace(/[^a-zA-Z0-9_-]/g, ''); }
function parseId_(s) { const m = String(s || '').match(/[-\w]{25,}/); return m ? m[0] : ''; }
function str_(v, n) { return String(v == null ? '' : v).trim().slice(0, n); }
function date_(v) { v = String(v || '').trim(); return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''; }
function randomId_(n) {
  const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < n; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

/* מטמון שמפוצל לחלקים (מגבלת 100KB לערך) */
function cachePut_(key, str, ttl) {
  const size = 30000, n = Math.ceil(str.length / size), o = {};
  for (let i = 0; i < n; i++) o[key + '_' + i] = str.substr(i * size, size);
  o[key] = String(n);
  try { CacheService.getScriptCache().putAll(o, ttl); } catch (e) {}
}
function cacheGet_(key) {
  const c = CacheService.getScriptCache();
  const n = Number(c.get(key));
  if (!n) return null;
  const keys = [];
  for (let i = 0; i < n; i++) keys.push(key + '_' + i);
  const got = c.getAll(keys);
  let s = '';
  for (const k of keys) { if (got[k] == null) return null; s += got[k]; }
  return s;
}
function cacheDel_(key) { CacheService.getScriptCache().remove(key); }
