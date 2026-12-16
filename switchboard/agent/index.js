'use strict';
// הסוכן של Switchboard.
// רץ על המחשב שלכם, קורא את החוקים מ-Firestore ומעביר הודעות בין וואטסאפ לטלגרם.
// הוא גם שולח הודעות מתוזמנות, ברכות מעוצבות ופריטים חדשים ממקורות RSS.
// הוא מדווח לאתר: מצב החיבור, קוד QR לוואטסאפ, רשימת צ'אטים, מונים ויומן העברות.

const fs = require('fs');
const os = require('os');
const path = require('path');

const VERSION = require('./package.json').version;
const CONFIG_PATH = path.join(__dirname, 'config.json');

const log = (...a) => console.log(new Date().toLocaleTimeString('he-IL'), ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const today = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD לפי שעון המחשב

function fail(msg) {
  console.error('\n✖ ' + msg + '\n');
  process.exit(1);
}

// ---------- הגדרות ----------
if (!fs.existsSync(CONFIG_PATH)) {
  fail('לא נמצא config.json. העתיקו את config.example.json ל-config.json ומלאו את הפרטים (ההסבר באתר, בלשונית "הסוכן שלי").');
}
let cfg;
try { cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { fail('config.json לא תקין: ' + e.message); }
if (!cfg.agentKey || /^</.test(cfg.agentKey)) fail('חסר agentKey ב-config.json. מעתיקים אותו מהאתר, בלשונית "הסוכן שלי".');
const saPath = path.resolve(__dirname, cfg.serviceAccount || 'service-account.json');
if (!fs.existsSync(saPath)) fail('לא נמצא קובץ המפתח של Firebase: ' + saPath);
const useWhatsApp = cfg.whatsapp !== false;
// מצב יבש: "dryRun": true ב-config.json או node index.js --dry-run. שום הודעה לא נשלחת, רק נרשמת בחלון
const DRY = cfg.dryRun === true || process.argv.includes('--dry-run');
const tgToken = String(cfg.telegramToken || '').trim();

// ---------- Firebase ----------
const admin = require('firebase-admin');
let serviceAccount;
try { serviceAccount = JSON.parse(fs.readFileSync(saPath, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { fail('קובץ המפתח של Firebase לא תקין: ' + e.message); }
try { admin.initializeApp({ credential: admin.credential.cert(serviceAccount) }); } catch (e) { fail('קובץ המפתח של Firebase לא תקין: ' + e.message); }
const db = admin.firestore();
const FV = admin.firestore.FieldValue;
const userRef = db.collection('users').doc(cfg.agentKey);
const agentRef = userRef.collection('meta').doc('agent');

// ---------- האפליקציות שלי (יט"ר / יחפ"ץ) ----------
// לכל אפליקציה קובץ מפתח נפרד של הפרויקט שלה, ב-config.json תחת apps. הסוכן כותב רק לאוסף waDrafts שם.
const APPS = { yatar: { label: 'יט"ר', project: 'yatar-israel' }, yahpatz: { label: 'יחפ"ץ', project: 'yahpatz-43111' } };
// אפליקציה נוספת (למשל איחוד הצלה): "apps": { "ichud": { "key": "ichud-key.json", "label": "איחוד הצלה" } }
for (const [key, v] of Object.entries(cfg.apps || {})) {
  if (!APPS[key] && v && typeof v === 'object' && /^[a-z0-9_-]{1,30}$/i.test(key)) APPS[key] = { label: String(v.label || key) };
}
const appDbs = {}, appState = {};
for (const [key, A] of Object.entries(APPS)) {
  const v = cfg.apps && cfg.apps[key], file = v && typeof v === 'object' ? v.key : v;
  if (!file) { appState[key] = { label: A.label, state: 'off' }; continue; }
  try {
    const p = path.resolve(__dirname, file);
    if (!fs.existsSync(p)) throw new Error('לא נמצא הקובץ ' + p);
    const sa = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
    if (A.project && sa.project_id !== A.project) throw new Error(`הקובץ שייך לפרויקט ${sa.project_id} ולא ל-${A.project}`);
    appDbs[key] = admin.firestore(admin.initializeApp({ credential: admin.credential.cert(sa) }, 'app_' + key));
    appState[key] = { label: A.label, state: 'ok', project: sa.project_id };
  } catch (e) { appState[key] = { label: A.label, state: 'שגיאה: ' + e.message }; }
}

function setAgent(data) {
  return agentRef.set({ ...data, lastSeen: FV.serverTimestamp() }, { merge: true })
    .catch(e => log('שגיאה בעדכון המצב באתר:', e.message));
}

// ---------- חוקים ----------
let rules = [];
function listenRules() {
  userRef.collection('rules').onSnapshot(s => {
    rules = s.docs.map(d => ({ id: d.id, ...d.data() }));
    const on = rules.filter(r => r.enabled !== false);
    const count = k => on.filter(r => (r.kind || 'forward') === k).length;
    log(`פעילים: ${count('forward')} חוקי העברה, ${count('scheduled')} מתוזמנות, ${count('greeting')} ברכות, ${count('rss')} מקורות, ${count('random')} אקראיות, ${count('app')} התראות לאפליקציות`);
    handleSendNow();
  }, e => log('שגיאה בטעינת החוקים:', e.message));
}

// ---------- רשימת צ'אטים לאתר ----------
const chatSeen = new Map();
const chatKey = (type, chatId) => `${type}_${chatId}`.replace(/\//g, '_');

function rememberChat(type, chatId, name, isGroup) {
  const key = chatKey(type, chatId);
  const prev = chatSeen.get(key);
  if (prev && prev.name === name && Date.now() - prev.t < 10 * 60e3) return;
  chatSeen.set(key, { name, t: Date.now() });
  userRef.collection('chats').doc(key).set({
    type, chatId: String(chatId), name: name || String(chatId), isGroup: !!isGroup, lastAt: FV.serverTimestamp()
  }, { merge: true }).catch(e => log('שגיאה בשמירת צ\'אט:', e.message));
}

async function rememberChatsBulk(type, list) {
  for (let i = 0; i < list.length; i += 400) {
    const batch = db.batch();
    for (const c of list.slice(i, i + 400)) {
      chatSeen.set(chatKey(type, c.chatId), { name: c.name, t: Date.now() });
      batch.set(userRef.collection('chats').doc(chatKey(type, c.chatId)), {
        type, chatId: String(c.chatId), name: c.name || String(c.chatId), isGroup: !!c.isGroup,
        lastAt: c.ts ? admin.firestore.Timestamp.fromMillis(c.ts) : FV.serverTimestamp()
      }, { merge: true });
    }
    await batch.commit();
  }
}

// ---------- מניעת לולאות ----------
// הודעה שהסוכן עצמו שלח לא תועבר שוב.
const recentSent = new Map();
const sentKey = (type, chatId, text) => `${type}|${chatId}|${text}`;
function markSent(type, chatId, text) { recentSent.set(sentKey(type, chatId, text), Date.now() + 60e3); }
function wasSentByUs(type, chatId, text) {
  const k = sentKey(type, chatId, text);
  const exp = recentSent.get(k);
  if (exp && exp > Date.now()) { recentSent.delete(k); return true; }
  return false;
}
setInterval(() => { const now = Date.now(); for (const [k, exp] of recentSent) if (exp < now) recentSent.delete(k); }, 60e3).unref();

// ---------- התאמה והעברה ----------
function keywordsOk(rule, text) {
  const kw = String(rule.contains || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!kw.length) return true;
  const t = text.toLowerCase();
  return kw.some(k => t.includes(k));
}

async function handleIncoming(m) {
  rememberChat(m.source, m.chatId, m.chatName, m.isGroup);
  if (wasSentByUs(m.source, m.chatId, m.text)) return;
  // לאפליקציות: רק טקסט (או כיתוב של תמונה). תמונה בלי כיתוב לא יוצרת טיוטה
  const am = { ...m, text: (m.body != null ? m.body : m.text).trim() };
  const appHits = !am.text ? [] : rules.filter(r =>
    r.kind === 'app' && r.enabled !== false && r.from && r.to && APPS[r.to.chatId] &&
    r.from.type === m.source && (r.from.chatId === '*' || String(r.from.chatId) === m.chatId) &&
    (r.from.chatId !== '*' || String(r.contains || '').trim()) && // כל הצ'אטים: רק עם מילות מפתח
    !ownAppMessage(r.to.chatId, am.text) && keywordsOk(r, am.text));
  const doneApps = new Set();
  for (const r of appHits) if (!doneApps.has(r.to.chatId)) { doneApps.add(r.to.chatId); await toApp(r, am); }
  const matched = rules.filter(r =>
    isForward(r) && r.enabled !== false && r.from && r.to && r.to.chatId &&
    r.from.type === m.source &&
    (r.from.chatId === '*' || String(r.from.chatId) === m.chatId) &&
    !(r.to.type === m.source && String(r.to.chatId) === m.chatId) &&
    keywordsOk(r, m.text));
  for (const r of matched) await forward(r, m);
}

async function forward(r, m) {
  const header = r.header !== false
    ? `${m.chatName}${m.sender && m.sender !== m.chatName ? ' · ' + m.sender : ''}:\n`
    : '';
  const text = header + m.text;
  let ok = true, error = null;
  try { await send(r.to.type, String(r.to.chatId), text); } catch (e) { ok = false; error = e.message; }
  log(ok ? '→' : '✖', `${r.name || 'חוק'}: ${m.chatName} → ${r.to.chatName || r.to.chatId}${error ? ' (' + error + ')' : ''}`);
  recordEvent(r, { fromType: m.source, from: m.chatName, sender: m.sender, text: m.text }, ok, error);
}
const isForward = r => !r.kind || r.kind === 'forward';

// הודעה שהאפליקציה עצמה שלחה לקבוצה (יש בה קישור לאתר שלה, למשל ביפר של אירוע שכבר נפתח) לא חוזרת אליה כטיוטה
function ownAppMessage(key, text) {
  const proj = (appState[key] && appState[key].project) || (APPS[key] && APPS[key].project);
  return !!proj && new RegExp(proj.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.(web\\.app|firebaseapp\\.com)', 'i').test(text);
}
// הודעה מתאימה בקבוצה -> טיוטת אירוע באפליקציה (waDrafts). אחמ"ש/קצין מאשר ופותח אירוע, או דוחה.
const matchedWord = (r, text) => String(r.contains || '').split(',').map(s => s.trim()).filter(Boolean).find(k => text.toLowerCase().includes(k.toLowerCase())) || '';
async function toApp(r, m, test) {
  const key = r.to.chatId, label = APPS[key].label;
  let ok = true, error = null;
  try {
    const fdb = appDbs[key];
    if (!fdb) throw new Error(appState[key].state === 'off' ? `אין קובץ מפתח ל${label} ב-config.json` : appState[key].state);
    const id = require('crypto').createHash('sha1').update(`${m.source}|${m.chatId}|${m.id || m.text}`).digest('hex').slice(0, 24);
    await fdb.collection('waDrafts').doc(id).create({
      text: String(m.text).slice(0, 2000), group: m.chatName || '', sender: m.sender || '', keyword: test ? 'בדיקה' : matchedWord(r, m.text),
      rule: r.name || '', source: m.source, test: !!test, auto: !test && r.mode === 'event', at: admin.firestore.Timestamp.now()
    }).catch(e => { if (e.code !== 6) throw e; }); // 6 = כבר קיים (אותה הודעה)
  } catch (e) { ok = false; error = e.message; }
  log(ok ? '→' : '✖', `${label}: ${!test && r.mode === 'event' ? 'אירוע' : 'טיוטת אירוע'} מ-${m.chatName}${error ? ' (' + error + ')' : ''}`);
  ruleDoc(r.id).set({ lastSentAt: FV.serverTimestamp(), lastError: error }, { merge: true }).catch(() => {});
  recordEvent(r, { fromType: m.source, from: m.chatName, sender: m.sender, text: m.text }, ok, error);
}
// טיוטות שלא טופלו נמחקות אחרי יום
async function pruneDrafts() {
  const old = admin.firestore.Timestamp.fromMillis(Date.now() - 24 * 3600e3);
  for (const fdb of Object.values(appDbs)) {
    const s = await fdb.collection('waDrafts').where('at', '<', old).limit(100).get().catch(() => null);
    if (s && !s.empty) { const b = fdb.batch(); s.docs.forEach(d => b.delete(d.ref)); await b.commit().catch(() => {}); }
  }
}

async function send(type, chatId, text) {
  if (DRY) { log(`[יבש] היה נשלח ל-${type} ${chatId}: ${String(text).slice(0, 120)}`); return; }
  if (type === 'whatsapp') {
    if (!wa || !waReady) throw new Error('וואטסאפ לא מחובר');
    markSent(type, chatId, text);
    await wa.sendMessage(chatId, text, { sendSeen: false }); // לא לסמן את צ'אט היעד כנקרא
    return;
  }
  if (type === 'telegram') {
    if (!tgToken) throw new Error('לא הוגדר בוט טלגרם');
    await tg('sendMessage', { chat_id: chatId, text: text.slice(0, 4096) });
    return;
  }
  throw new Error('יעד לא מוכר: ' + type);
}

async function sendImage(type, chatId, png, caption) {
  if (DRY) { log(`[יבש] הייתה נשלחת תמונה ל-${type} ${chatId}: ${String(caption || '').slice(0, 80)}`); return; }
  if (type === 'whatsapp') {
    if (!wa || !waReady) throw new Error('וואטסאפ לא מחובר');
    const { MessageMedia } = require('whatsapp-web.js');
    markSent(type, chatId, '[תמונה]' + (caption ? ' ' + caption : ''));
    await wa.sendMessage(chatId, new MessageMedia('image/png', png.toString('base64'), 'greeting.png'), { caption, sendSeen: false });
    return;
  }
  if (type === 'telegram') {
    if (!tgToken) throw new Error('לא הוגדר בוט טלגרם');
    const form = new FormData();
    form.append('chat_id', chatId);
    if (caption) form.append('caption', caption.slice(0, 1024));
    form.append('photo', new Blob([png], { type: 'image/png' }), 'greeting.png');
    const r = await fetch(`https://api.telegram.org/bot${tgToken}/sendPhoto`, { method: 'POST', body: form });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error(j.description || ('HTTP ' + r.status));
    return;
  }
  throw new Error('יעד לא מוכר: ' + type);
}

// ev: { fromType, from, sender, text }
let logWrites = 0;
function recordEvent(r, ev, ok, error) {
  const d = today();
  const upd = { date: d, [ok ? 'forwarded' : 'failed']: FV.increment(1) };
  if (ok) {
    upd.byRule = { [r.id]: FV.increment(1) };
    upd.byDest = { [r.to.type]: FV.increment(1) };
  }
  userRef.collection('stats').doc(d).set(upd, { merge: true }).catch(e => log('שגיאה בעדכון מונים:', e.message));
  userRef.collection('log').add({
    at: FV.serverTimestamp(), ruleId: r.id, ruleName: r.name || '',
    fromType: ev.fromType, from: ev.from || '', sender: ev.sender || '',
    toType: r.to.type, to: r.to.chatName || String(r.to.chatId),
    text: String(ev.text || '').slice(0, 300), ok, error
  }).catch(e => log('שגיאה ביומן:', e.message));
  if (++logWrites % 25 === 0) pruneLog().catch(() => {});
}

// שומרים רק את 200 ההעברות האחרונות ביומן.
async function pruneLog() {
  const s = await userRef.collection('log').orderBy('at', 'desc').offset(200).limit(300).get();
  if (s.empty) return;
  const batch = db.batch();
  s.docs.forEach(d => batch.delete(d.ref));
  await batch.commit();
}

// ---------- וואטסאפ ----------
let wa = null, waReady = false;
const WA_MEDIA = { image: 'תמונה', video: 'סרטון', audio: 'הקלטה', ptt: 'הודעה קולית', document: 'קובץ', sticker: 'מדבקה', location: 'מיקום', vcard: 'איש קשר' };
const WA_SKIP = new Set(['e2e_notification', 'notification_template', 'gp2', 'call_log', 'protocol', 'revoked', 'ciphertext']);

// הדפדפן שוואטסאפ ווב רץ בו: הכרום של puppeteer אם הותקן, אחרת Chrome או Edge שכבר במחשב.
function findBrowser() {
  if (cfg.browserPath) return cfg.browserPath;
  try {
    const p = require('puppeteer').executablePath();
    if (p && fs.existsSync(p)) return undefined; // puppeteer ימצא אותו לבד
  } catch {}
  const pf = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env['LOCALAPPDATA']].filter(Boolean);
  const candidates = [
    ...pf.map(d => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe')),
    ...pf.map(d => path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'
  ];
  return candidates.find(p => fs.existsSync(p));
}

function startWhatsApp() {
  const { Client, LocalAuth } = require('whatsapp-web.js');
  const qrcodeTerminal = require('qrcode-terminal');
  const QRCode = require('qrcode');

  wa = new Client({
    authStrategy: new LocalAuth({ dataPath: path.join(__dirname, '.wwebjs_auth') }),
    puppeteer: { headless: true, executablePath: findBrowser(), protocolTimeout: 600000, args: ['--no-sandbox', '--disable-setuid-sandbox'] }
  });

  wa.on('qr', async qr => {
    log('סרקו את הקוד בטלפון: וואטסאפ ← הגדרות ← מכשירים מקושרים ← קישור מכשיר. הקוד מוצג גם באתר.');
    qrcodeTerminal.generate(qr, { small: true });
    setAgent({ whatsapp: { state: 'qr', qr: await QRCode.toDataURL(qr, { margin: 1, width: 280 }), error: null } });
  });
  wa.on('authenticated', () => setAgent({ whatsapp: { state: 'authenticated', qr: null } }));
  wa.on('auth_failure', m => {
    log('וואטסאפ: ההתחברות נכשלה:', m);
    setAgent({ whatsapp: { state: 'error', qr: null, error: String(m) } });
  });
  wa.on('ready', async () => {
    waReady = true;
    const me = wa.info || {};
    const meName = `${me.pushname || ''}${me.wid ? ' (+' + me.wid.user + ')' : ''}`.trim();
    log('וואטסאפ מחובר:', meName);
    setAgent({ whatsapp: { state: 'ready', qr: null, error: null, me: meName } });
    // להופיע "לא מחובר": כך הטלפון ממשיך להציג התראות, ואחרים לא רואים אתכם מחוברים.
    wa.sendPresenceUnavailable().catch(() => {});
    loadWaChats();
  });
  wa.on('disconnected', async reason => {
    waReady = false;
    log('וואטסאפ התנתק:', reason, '— מתחבר מחדש בעוד 10 שניות');
    setAgent({ whatsapp: { state: 'disconnected', error: String(reason) } });
    await sleep(10000);
    try { await wa.destroy(); } catch {}
    wa.initialize().catch(e => log('וואטסאפ:', e.message));
  });
  // message_create תופס גם הודעות שכתבתם בעצמכם מהטלפון. הודעות שהסוכן שלח מסוננות ב-wasSentByUs.
  wa.on('message_create', msg => onWaMessage(msg).catch(e => log('שגיאה בהודעת וואטסאפ:', e.message)));

  setAgent({ whatsapp: { state: 'starting', qr: null, error: null } });
  log('מפעיל את וואטסאפ (בפעם הראשונה זה לוקח דקה)...');
  wa.initialize().catch(e => {
    log('וואטסאפ לא עלה:', e.message);
    setAgent({ whatsapp: { state: 'error', error: e.message } });
  });
}

const withTimeout = (p, ms, fallback) => Promise.race([Promise.resolve(p).catch(() => fallback), sleep(ms).then(() => fallback)]);
const waNames = new Map(); // chatId -> שם

// רשימת הצ'אטים לאתר. קוראים רק מזהה, שם וזמן, כי getChats() המלא נתקע בחשבונות גדולים.
// בפעם הראשונה אחרי קישור, וואטסאפ עוד מסנכרן, אז מנסים שוב כמה פעמים.
let loadingChats = false;
async function loadWaChats() {
  if (loadingChats) return;
  loadingChats = true;
  try {
    for (const waitMin of [0, 1, 3, 10]) {
      if (waitMin) { log(`אנסה לטעון שוב את רשימת הצ'אטים בעוד ${waitMin} דק'`); await sleep(waitMin * 60e3); }
      if (!waReady) return;
      try {
        const list = await wa.pupPage.evaluate(() => (window.require ? window.require('WAWebCollections').Chat : window.Store.Chat).getModelsArray().map(c => ({
          chatId: c.id._serialized,
          name: c.formattedTitle || c.name || (c.contact && (c.contact.name || c.contact.pushname)) || c.id.user,
          isGroup: c.id.server === 'g.us',
          ts: (c.t || 0) * 1000
        })));
        const chats = list.filter(c => !c.chatId.endsWith('@broadcast')).sort((a, b) => b.ts - a.ts).slice(0, 300);
        chats.forEach(c => waNames.set(c.chatId, c.name));
        if (!chats.length) throw new Error('וואטסאפ עוד לא סיים לסנכרן');
        await rememberChatsBulk('whatsapp', chats);
        log(`נשלחו לאתר ${chats.length} צ'אטים של וואטסאפ`);
        return;
      } catch (e) { log('לא הצלחתי לקרוא את רשימת הצ\'אטים:', e.message); }
    }
  } finally { loadingChats = false; }
}

async function onWaMessage(msg) {
  if (msg.isStatus || msg.from === 'status@broadcast' || WA_SKIP.has(msg.type)) return;
  const chatId = msg.fromMe ? msg.to : msg.from;
  if (!chatId || chatId.endsWith('@broadcast')) return;
  const isGroup = chatId.endsWith('@g.us');
  let chatName = waNames.get(chatId);
  if (!chatName) {
    const chat = await withTimeout(msg.getChat(), 8000, null);
    chatName = (chat && chat.name) || chatId.split('@')[0];
    waNames.set(chatId, chatName);
  }
  let text = msg.body || '';
  if (msg.hasMedia || WA_MEDIA[msg.type]) {
    const label = WA_MEDIA[msg.type] || 'קובץ';
    text = `[${label}]` + (msg.body && msg.type !== 'location' && msg.type !== 'vcard' ? ' ' + msg.body : '');
  }
  if (!text.trim()) return;
  let sender = '';
  if (msg.fromMe) sender = 'אני';
  else if (isGroup) {
    sender = (msg._data && msg._data.notifyName) || '';
    if (!sender) {
      const c = await withTimeout(msg.getContact(), 5000, null);
      sender = c ? (c.pushname || c.name || c.number || '') : '';
    }
  }
  log('← הודעה ב-' + chatName);
  const body = msg.type === 'location' || msg.type === 'vcard' ? '' : (msg.body || ''); // הטקסט עצמו / כיתוב התמונה, בלי [תמונה]
  await handleIncoming({ source: 'whatsapp', chatId, chatName, sender, text, body, isGroup, id: msg.id && msg.id._serialized });
}

// ---------- טלגרם ----------
async function tg(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${tgToken}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {})
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.description || ('HTTP ' + r.status));
  return j.result;
}
const tgChatName = c => c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || (c.username ? '@' + c.username : String(c.id));

async function startTelegram() {
  let botName;
  try {
    const me = await tg('getMe');
    botName = '@' + me.username;
    log('בוט טלגרם מחובר:', botName);
    setAgent({ telegram: { state: 'ready', bot: botName, error: null } });
  } catch (e) {
    log('טלגרם: הטוקן לא עובד:', e.message);
    setAgent({ telegram: { state: 'error', error: e.message } });
    return;
  }
  let offset = 0, hadError = false;
  for (;;) {
    try {
      const ups = await tg('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'channel_post', 'my_chat_member'] });
      if (hadError) { hadError = false; setAgent({ telegram: { state: 'ready', bot: botName, error: null } }); }
      for (const u of ups) {
        offset = u.update_id + 1;
        if (u.my_chat_member) {
          const c = u.my_chat_member.chat;
          rememberChat('telegram', String(c.id), tgChatName(c), c.type !== 'private');
          continue;
        }
        const m = u.message || u.channel_post;
        if (!m) continue;
        let text = m.text || '';
        if (!m.text) {
          const label = m.photo ? 'תמונה' : m.video ? 'סרטון' : m.voice ? 'הודעה קולית' : m.audio ? 'הקלטה'
            : m.document ? 'קובץ' : m.sticker ? 'מדבקה' : m.location ? 'מיקום' : m.contact ? 'איש קשר' : null;
          if (label) text = `[${label}]` + (m.caption ? ' ' + m.caption : '');
        }
        if (!text.trim()) continue;
        const sender = m.from ? [m.from.first_name, m.from.last_name].filter(Boolean).join(' ') : (m.author_signature || '');
        await handleIncoming({
          source: 'telegram', chatId: String(m.chat.id), chatName: tgChatName(m.chat),
          sender, text, body: m.text || m.caption || '', isGroup: m.chat.type !== 'private', id: String(m.message_id)
        }).catch(e => log('שגיאה בהודעת טלגרם:', e.message));
      }
    } catch (e) {
      log('טלגרם:', e.message);
      if (!hadError) setAgent({ telegram: { state: 'error', bot: botName, error: e.message } });
      hadError = true;
      await sleep(5000);
    }
  }
}

// ---------- מתוזמנות, ברכות ומקורות ----------
// כולם נשמרים באוסף rules עם שדה kind (scheduled / greeting / rss), כדי שלא יהיה צריך לשנות את כללי הגישה.
const { greetingHtml } = require('./card.js');
const KIND_LABEL = { scheduled: 'הודעה מתוזמנת', greeting: 'ברכה', rss: 'מקור', random: 'הודעה אקראית' };
const ruleDoc = id => userRef.collection('rules').doc(id);

const hm = s => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim()); return m ? (+m[1]) * 60 + (+m[2]) : NaN; };
// שולחים עד 15 דקות אחרי השעה, כדי שגם הפעלה קצת מאוחרת של הסוכן תשלח.
const inWindow = (at, now) => { const t = hm(at), n = now.getHours() * 60 + now.getMinutes(); return !isNaN(t) && n >= t && n - t <= 15; };

function scheduledKey(r, now) {
  if (!inWindow(r.at, now)) return null;
  const d = now.toLocaleDateString('sv-SE');
  if (r.mode === 'once') { if (r.date !== d) return null; }
  else if (r.mode === 'weekly') { if (!(r.days || []).map(Number).includes(now.getDay())) return null; }
  else if (r.mode === 'monthly') {
    const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    if (Math.min(Number(r.dom) || 1, last) !== now.getDate()) return null;
  }
  return `${d} ${r.at}`;
}

function greetingKey(r, now) {
  if (!inWindow(r.at || '09:00', now)) return null;
  const md = String(r.date || '').slice(-5);
  const y = now.getFullYear();
  const todayMd = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const leap = new Date(y, 1, 29).getDate() === 29;
  if (md !== todayMd && !(md === '02-29' && !leap && todayMd === '02-28')) return null;
  return String(y);
}

const fillName = (t, name) => String(t || '').replace(/\{name\}/g, name || '');

// צילום הברכה לתמונה. משתמשים בדפדפן של וואטסאפ אם הוא פתוח, אחרת פותחים אחד.
let cardBrowser = null;
async function renderCard(opts) {
  let browser = wa && wa.pupBrowser;
  if (!browser) {
    if (!cardBrowser) {
      cardBrowser = await require('puppeteer').launch({ headless: true, executablePath: findBrowser(), args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    }
    browser = cardBrowser;
  }
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 1080, height: 1080 });
    await page.setContent(greetingHtml(opts), { waitUntil: 'load' });
    return Buffer.from(await page.screenshot({ type: 'png' }));
  } finally { await page.close().catch(() => {}); }
}

const firing = new Set();
async function fireItem(r, key) {
  const id = r.id + '|' + key;
  if (firing.has(id)) return;
  firing.add(id);
  const isTest = key.startsWith('now');
  if (!isTest) await ruleDoc(r.id).set({ lastKey: key }, { merge: true }).catch(() => {});
  let ok = true, error = null, text = '';
  try {
    if (r.kind === 'scheduled') {
      text = String(r.text || '');
      if (!text.trim()) throw new Error('אין טקסט להודעה');
      await send(r.to.type, String(r.to.chatId), text);
    } else if (r.kind === 'greeting') {
      text = fillName(r.caption || 'מזל טוב {name}! 🎉', r.person);
      const png = await renderCard({ style: r.style, title: r.title, name: r.person, sub: r.sub });
      await sendImage(r.to.type, String(r.to.chatId), png, text);
      text = '[ברכה] ' + text;
    }
  } catch (e) { ok = false; error = e.message; }

  const upd = { lastSentAt: FV.serverTimestamp(), lastError: error };
  if (ok && !isTest && r.kind === 'scheduled' && r.mode === 'once') upd.enabled = false;
  if (!ok && !isTest) {
    // נכשל (למשל וואטסאפ עוד לא מחובר): ננסה שוב בעוד 3 דקות, כל עוד אנחנו בחלון של 15 הדקות.
    upd.lastKey = null;
    setTimeout(() => firing.delete(id), 3 * 60e3);
  }
  ruleDoc(r.id).set(upd, { merge: true }).catch(() => {});
  log(ok ? '→' : '✖', `${KIND_LABEL[r.kind]}: ${r.name || r.person || ''} → ${r.to.chatName || r.to.chatId}${error ? ' (' + error + ')' : ''}`);
  recordEvent(r, { fromType: r.kind, from: KIND_LABEL[r.kind], text }, ok, error);
}

// ----- הודעה אקראית (random.js): דקה אקראית בטווח, נוסח מסבב מעורבב, אחת ביום לכל היותר -----
const { randomStep, afterSent, textsOf } = require('./random.js');
const randomBusy = new Set(), randomRetry = new Map();
async function randomTick(r, now) {
  if (randomBusy.has(r.id) || (randomRetry.get(r.id) || 0) > Date.now()) return;
  randomBusy.add(r.id);
  try {
    const st = randomStep(r, now);
    if (st.update) {
      await ruleDoc(r.id).set(st.update, { merge: true });   // התוכנית נשמרת לפני כל שליחה: הפעלה מחדש לא מגרילה שוב
      Object.assign(r, st.update);
      if (st.update.plan) log(`${KIND_LABEL.random}: ${r.name || ''} → השליחה הבאה ${st.update.plan.date} ${st.update.plan.at}`);
      if (st.update.skipped) log(`${KIND_LABEL.random}: ${r.name || ''} → דילוג על ${st.update.skipped} (הסוכן היה כבוי עד שהטווח נסגר)`);
    }
    if (!st.send) return;
    await ruleDoc(r.id).set({ sending: st.send.date }, { merge: true });
    let ok = true, error = null;
    try { await send(r.to.type, String(r.to.chatId), st.send.text); } catch (e) { ok = false; error = e.message; }
    const upd = ok ? afterSent(r, st.send) : { sending: null, lastError: error };
    if (ok) upd.lastSentAt = FV.serverTimestamp(); else randomRetry.set(r.id, Date.now() + 3 * 60e3);   // נכשל: ננסה שוב בעוד 3 דקות, כל עוד הטווח פתוח
    await ruleDoc(r.id).set(upd, { merge: true });
    Object.assign(r, upd);
    log(ok ? '→' : '✖', `${KIND_LABEL.random}: ${r.name || ''} → ${r.to.chatName || r.to.chatId}${error ? ' (' + error + ')' : ''}`);
    recordEvent(r, { fromType: 'random', from: KIND_LABEL.random, text: st.send.text }, ok, error);
  } catch (e) { log(`${KIND_LABEL.random}:`, e.message); }
  finally { randomBusy.delete(r.id); }
}

function tick() {
  const now = new Date();
  for (const r of rules) {
    if (r.enabled === false || !r.to || !r.to.chatId) continue;
    if (r.kind === 'random') { randomTick(r, now); continue; }
    const key = r.kind === 'scheduled' ? scheduledKey(r, now) : r.kind === 'greeting' ? greetingKey(r, now) : null;
    if (key && r.lastKey !== key) fireItem(r, key);
  }
}

// כפתור "שליחה עכשיו" באתר כותב sendNow; הסוכן שולח פעם אחת ומוחק את השדה.
const handledNow = new Set();
function handleSendNow() {
  for (const r of rules) {
    if (!r.sendNow || !r.to || !r.to.chatId) continue;
    const k = r.id + '|' + r.sendNow;
    if (handledNow.has(k)) continue;
    handledNow.add(k);
    ruleDoc(r.id).update({ sendNow: FV.delete() }).catch(() => {});
    if (r.kind === 'rss') checkFeed(r, true).catch(e => log('מקור:', e.message));
    else if (r.kind === 'app' && APPS[r.to.chatId]) toApp(r, { source: r.from.type, chatId: r.from.chatId, chatName: r.from.chatName || 'בדיקה', sender: 'Switchboard', text: 'הודעת בדיקה מ-Switchboard: כך תיראה טיוטת אירוע מקבוצת וואטסאפ', id: 'test' + r.sendNow }, true);
    else if (r.kind === 'scheduled' || r.kind === 'greeting') fireItem(r, 'now:' + r.sendNow);
    else if (r.kind === 'random') {   // בדיקה: שולח את הנוסח המתוכנן עכשיו, בלי לשנות את הסבב ואת התוכנית
      const texts = textsOf(r), text = (r.plan && r.plan.text) || texts[0];
      if (text) send(r.to.type, String(r.to.chatId), text).then(() => log('→ בדיקת הודעה אקראית:', r.name || ''), e => log('✖ בדיקת הודעה אקראית:', e.message));
    }
  }
}

// ----- RSS -----
function decodeXml(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, ' ') // כותרות Atom מסוג html מגיעות עם תגיות מקודדות
    .replace(/\s+/g, ' ').trim();
}
function xmlTag(block, name) {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  return m ? m[1] : '';
}
function parseFeed(xml) {
  const items = [];
  const re = /<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const b = m[2];
    let link = decodeXml(xmlTag(b, 'link'));
    if (!link) { const h = /<link[^>]*href=["']([^"']+)["']/i.exec(b); if (h) link = h[1].replace(/&amp;/g, '&'); }
    const title = decodeXml(xmlTag(b, 'title'));
    const id = decodeXml(xmlTag(b, 'guid')) || decodeXml(xmlTag(b, 'id')) || link || title;
    if (id) items.push({ id: id.slice(0, 300), title, link });
  }
  return items;
}
async function fetchFeed(url) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (Switchboard RSS reader)', accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' },
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const items = parseFeed(await res.text());
  if (!items.length) throw new Error('לא נמצאו פריטים. ודאו שזו כתובת של פיד RSS');
  return items;
}

async function checkFeed(r, test) {
  let items;
  try { items = await fetchFeed(r.url); }
  catch (e) {
    log('מקור', r.name || r.url, ':', e.message);
    ruleDoc(r.id).set({ lastCheck: FV.serverTimestamp(), lastError: e.message }, { merge: true }).catch(() => {});
    return;
  }
  const seen = new Set(r.seen || []);
  const firstTime = !Array.isArray(r.seen);
  const matching = items.filter(i => keywordsOk(r, i.title));
  // בבדיקה: הפריט האחרון. בפעם הראשונה: רק זוכרים את מה שכבר יש, בלי לשלוח. אחר כך: עד 5 פריטים חדשים.
  const toSend = test ? matching.slice(0, 1) : firstTime ? [] : matching.filter(i => !seen.has(i.id)).slice(0, 5).reverse();
  if (firstTime && !test) log(`מקור ${r.name || r.url}: נמצאו ${items.length} פריטים. מעכשיו יישלחו רק פריטים חדשים.`);
  let lastError = null;
  for (const i of toSend) {
    const text = `📰 ${r.name || 'חדש'}\n${i.title}${i.link ? '\n' + i.link : ''}`;
    let ok = true, error = null;
    try { await send(r.to.type, String(r.to.chatId), text); } catch (e) { ok = false; error = lastError = e.message; }
    log(ok ? '→' : '✖', `מקור ${r.name}: ${i.title}${error ? ' (' + error + ')' : ''}`);
    recordEvent(r, { fromType: 'rss', from: r.name || 'מקור', text: i.title }, ok, error);
  }
  const newSeen = [...new Set([...items.map(i => i.id), ...(r.seen || [])])].slice(0, 300);
  ruleDoc(r.id).set({ seen: newSeen, lastCheck: FV.serverTimestamp(), lastError, itemCount: items.length }, { merge: true }).catch(() => {});
}

const feedChecked = new Map();
function checkFeeds() {
  for (const r of rules) {
    if (r.kind !== 'rss' || r.enabled === false || !r.url || !r.to || !r.to.chatId) continue;
    const every = Math.max(5, Number(r.every) || 15) * 60e3;
    if (Date.now() - (feedChecked.get(r.id) || 0) < every) continue;
    feedChecked.set(r.id, Date.now());
    checkFeed(r).catch(e => log('מקור:', e.message));
  }
}

// ---------- הפעלה ----------
async function main() {
  console.log(`\nSwitchboard — סוכן גרסה ${VERSION}\n`);
  if (DRY) console.log('*** מצב יבש: שום הודעה לא נשלחת, רק נרשמת כאן ***\n');
  let u;
  try { u = await userRef.get(); } catch (e) { fail('לא הצלחתי להתחבר ל-Firebase: ' + e.message); }
  if (!u.exists) fail('המפתח (agentKey) לא מוכר. ודאו שהעתקתם אותו מלשונית "הסוכן שלי" באתר, ושקובץ service-account.json שייך לאותו פרויקט.');
  log('מחובר לחשבון:', u.get('name') || u.get('email') || cfg.agentKey);

  await setAgent({
    online: true, version: VERSION, host: os.hostname(), startedAt: FV.serverTimestamp(),
    whatsapp: useWhatsApp ? { state: 'starting', qr: null, error: null } : { state: 'off', qr: null, error: null },
    telegram: tgToken ? { state: 'starting', error: null } : { state: 'off', error: null },
    apps: appState
  });
  for (const st of Object.values(appState)) if (st.state !== 'off') log(`${st.label}:`, st.state === 'ok' ? 'מחובר' : st.state);
  setInterval(() => pruneDrafts().catch(() => {}), 3600e3);
  setInterval(() => setAgent({ online: true }), 30e3);

  listenRules();
  setInterval(tick, 20e3);
  setInterval(checkFeeds, 60e3);
  setTimeout(() => { tick(); checkFeeds(); }, 15e3);
  if (useWhatsApp) startWhatsApp();
  if (tgToken) startTelegram();
  if (!useWhatsApp && !tgToken) log('שימו לב: וואטסאפ כבוי ואין טוקן טלגרם, אז אין מה להעביר.');
  log('הסוכן פועל. כדי לעצור: Ctrl+C');
}

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  log('עוצר...');
  await agentRef.set({ online: false, lastSeen: FV.serverTimestamp() }, { merge: true }).catch(() => {});
  if (wa) await Promise.race([wa.destroy().catch(() => {}), sleep(5000)]);
  if (cardBrowser) await cardBrowser.close().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main();
