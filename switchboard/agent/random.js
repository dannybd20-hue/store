// הודעה "אקראית": בכל יום שנבחר נשלחת הודעה אחת, בדקה אקראית בתוך טווח שעות, מתוך רשימת נוסחים.
// הכל לפי שעון ישראל (Asia/Jerusalem), בלי קשר לשעון המחשב.
//
// המצב נשמר על מסמך החוק, כדי שהפעלה מחדש לא תגריל שוב ולא תשלח פעמיים:
//   plan     { date: 'YYYY-MM-DD', minute, idx, text }  השליחה הבאה המתוכננת (להצגה באתר)
//   lastSent 'YYYY-MM-DD'                               היום האחרון שבו נשלחה הודעה (לכל היותר אחת ביום)
//   doneDate 'YYYY-MM-DD'                               היום האחרון שטופל (נשלח, או דולג כי הסוכן היה כבוי עד שהטווח נסגר)
//   bag      [idx...]                                   הנוסחים שעוד לא נשלחו בסבב הנוכחי, בסדר מעורבב
//   lastIdx  idx                                        הנוסח שנשלח בפעם האחרונה (לא חוזר מיד אחריו)
// dayTexts { '0'..'6': 'טקסט' } (לא חובה): נוסח קבוע ליום מסוים בשבוע. ביום כזה נשלח הנוסח הקבוע
//   (בשעה אקראית כרגיל), והסבב האקראי לא מתקדם. בשאר הימים: נוסח אקראי מהרשימה.
// randomStep היא פונקציה טהורה: מקבלת חוק, זמן ומחולל אקראי, ומחזירה מה לעדכן ואם לשלוח.

const TZ = 'Asia/Jerusalem';
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

// התאריך, הדקה ביום והיום בשבוע בישראל
function jlm(now) {
  const p = Object.fromEntries(fmt.formatToParts(now).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minute: (+p.hour % 24) * 60 + (+p.minute), wd: WD[p.weekday] };
}
const hm = s => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim()); return m ? (+m[1]) * 60 + (+m[2]) : NaN; };
const hmText = n => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
// תאריך + n ימים (חישוב על תאריך בלבד, בלי שעות, כך ששעון קיץ לא משנה)
function addDays(date, n) {
  const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return { date: d.toISOString().slice(0, 10), wd: d.getUTCDay() };
}
const dayTextOf = (r, wd) => String((r.dayTexts || {})[wd] || '').trim();
const textsOf = r => (Array.isArray(r.texts) ? r.texts : String(r.texts || '').split('\n')).map(t => String(t).trim()).filter(Boolean);

function validate(r) {
  const texts = textsOf(r), from = hm(r.from), until = hm(r.until), days = (r.days || []).map(Number).filter(d => d >= 0 && d <= 6);
  if (isNaN(from) || isNaN(until) || until < from) return 'טווח השעות לא תקין';
  if (!days.length) return 'לא נבחרו ימים';
  if (!texts.length && days.some(d => !dayTextOf(r, d))) return 'אין נוסחים';
  return null;
}

// הנוסח הבא בסבב: בלי חזרה עד שכולם נשלחו, ולא אותו נוסח כמו בפעם הקודמת
function nextFromBag(bag, n, lastIdx, rng) {
  let b = (bag || []).filter(i => Number.isInteger(i) && i >= 0 && i < n);
  if (!b.length) {
    b = [...Array(n).keys()];
    for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
    if (n > 1 && b[0] === lastIdx) { const j = 1 + Math.floor(rng() * (n - 1)); [b[0], b[j]] = [b[j], b[0]]; }
  }
  return b;
}

// היום הפעיל הבא שעוד לא טופל, החל מהיום. היום עצמו נחשב רק אם הטווח שלו עוד לא נסגר
function nextDay(r, t, until) {
  const days = new Set((r.days || []).map(Number));
  for (let i = 0; i < 8; i++) {
    const d = i ? addDays(t.date, i) : { date: t.date, wd: t.wd };
    if (!i && t.minute > until) continue;
    if (days.has(d.wd) && d.date !== r.doneDate && d.date !== r.lastSent) return d;
  }
  return null;
}

/* מחזיר { update, send, log }:
   update: שדות לשמור על החוק (או null), send: { text, idx, date } אם צריך לשלוח עכשיו, log: הסבר קצר */
function randomStep(r, now, rng = Math.random) {
  const err = validate(r);
  if (err) return { update: r.lastError === err ? null : { lastError: err }, send: null, log: err };
  const texts = textsOf(r), from = hm(r.from), until = hm(r.until), t = jlm(now);
  let plan = r.plan && r.plan.date ? { ...r.plan } : null, bag = r.bag, update = {};

  // תוכנית של יום שעבר בלי שנשלחה: הסוכן היה כבוי עד שהטווח נסגר. מדלגים על אותו יום
  if (plan && (plan.date < t.date || (plan.date === t.date && t.minute > until))) {
    update.doneDate = plan.date; update.skipped = plan.date;
    r = { ...r, doneDate: plan.date }; plan = null;
  }
  // אין תוכנית: מגרילים ליום הפעיל הבא דקה בתוך הטווח ונוסח מהסבב, ושומרים מיד
  if (!plan) {
    const d = nextDay(r, t, until);
    if (!d) return { update: Object.keys(update).length ? update : null, send: null, log: 'אין יום פעיל' };
    const minute = from + Math.floor(rng() * (until - from + 1)), fixed = dayTextOf(r, d.wd);
    if (fixed) plan = { date: d.date, minute, at: hmText(minute), idx: null, fixed: true, text: fixed };
    else {
      bag = nextFromBag(bag, texts.length, r.lastIdx, rng);
      plan = { date: d.date, minute, at: hmText(minute), idx: bag[0], text: texts[bag[0]] };
      update.bag = bag;
    }
    update.plan = plan;
  }
  // הגיע הזמן (או שהזמן עבר והטווח עוד פתוח, כי הסוכן עלה באמצע): שולחים פעם אחת
  // sending = סימון שנכתב לפני השליחה: אם הסוכן נפל באמצע, לא שולחים שוב באותו יום
  if (plan.date === t.date && t.minute >= plan.minute && t.minute <= until && r.lastSent !== t.date && r.sending !== t.date) {
    const fixed = dayTextOf(r, t.wd);
    const idx = fixed ? null : Number.isInteger(plan.idx) && plan.idx < texts.length ? plan.idx : 0;
    return { update: Object.keys(update).length ? update : null, send: { text: fixed || texts[idx], idx, date: t.date }, log: `שליחה (${plan.at})` };
  }
  return { update: Object.keys(update).length ? update : null, send: null, log: `מתוכנן ל-${plan.date} ${plan.at}` };
}

// אחרי שליחה מוצלחת: מעדכנים את הסבב ומנקים את התוכנית (בטיק הבא תוגרל השליחה הבאה)
function afterSent(r, send) {
  if (send.idx == null) return { lastSent: send.date, doneDate: send.date, plan: null, sending: null, lastError: null };   // נוסח קבוע של היום: הסבב לא זז
  const bag = (r.bag || []).filter(i => i !== send.idx);
  return { lastSent: send.date, doneDate: send.date, lastIdx: send.idx, bag, plan: null, sending: null, lastError: null };
}

module.exports = { randomStep, afterSent, jlm, textsOf, dayTextOf, hmText };
