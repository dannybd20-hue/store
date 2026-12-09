'use strict';
// הסוכן של Switchboard.
// רץ על המחשב שלכם, קורא את חוקי ההעברה מ-Firestore ומעביר הודעות בין וואטסאפ לטלגרם.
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

function setAgent(data) {
  return agentRef.set({ ...data, lastSeen: FV.serverTimestamp() }, { merge: true })
    .catch(e => log('שגיאה בעדכון המצב באתר:', e.message));
}

// ---------- חוקים ----------
let rules = [];
function listenRules() {
  userRef.collection('rules').onSnapshot(s => {
    rules = s.docs.map(d => ({ id: d.id, ...d.data() }));
    log(`נטענו ${rules.length} חוקי העברה (${rules.filter(r => r.enabled !== false).length} פעילים)`);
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
  const matched = rules.filter(r =>
    r.enabled !== false && r.from && r.to && r.to.chatId &&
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
  record(r, m, ok, error);
}

async function send(type, chatId, text) {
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

let logWrites = 0;
function record(r, m, ok, error) {
  const d = today();
  const upd = { date: d, [ok ? 'forwarded' : 'failed']: FV.increment(1) };
  if (ok) {
    upd.byRule = { [r.id]: FV.increment(1) };
    upd.byDest = { [r.to.type]: FV.increment(1) };
  }
  userRef.collection('stats').doc(d).set(upd, { merge: true }).catch(e => log('שגיאה בעדכון מונים:', e.message));
  userRef.collection('log').add({
    at: FV.serverTimestamp(), ruleId: r.id, ruleName: r.name || '',
    fromType: m.source, from: m.chatName, sender: m.sender || '',
    toType: r.to.type, to: r.to.chatName || String(r.to.chatId),
    text: m.text.slice(0, 300), ok, error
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
  await handleIncoming({ source: 'whatsapp', chatId, chatName, sender, text, isGroup });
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
          sender, text, isGroup: m.chat.type !== 'private'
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

// ---------- הפעלה ----------
async function main() {
  console.log(`\nSwitchboard — סוכן גרסה ${VERSION}\n`);
  let u;
  try { u = await userRef.get(); } catch (e) { fail('לא הצלחתי להתחבר ל-Firebase: ' + e.message); }
  if (!u.exists) fail('המפתח (agentKey) לא מוכר. ודאו שהעתקתם אותו מלשונית "הסוכן שלי" באתר, ושקובץ service-account.json שייך לאותו פרויקט.');
  log('מחובר לחשבון:', u.get('name') || u.get('email') || cfg.agentKey);

  await setAgent({
    online: true, version: VERSION, host: os.hostname(), startedAt: FV.serverTimestamp(),
    whatsapp: useWhatsApp ? { state: 'starting', qr: null, error: null } : { state: 'off', qr: null, error: null },
    telegram: tgToken ? { state: 'starting', error: null } : { state: 'off', error: null }
  });
  setInterval(() => setAgent({ online: true }), 30e3);

  listenRules();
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
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main();
