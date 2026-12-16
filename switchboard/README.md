# Switchboard

מעביר הודעות בין וואטסאפ לטלגרם לפי חוקים שקובעים באתר, ושולח לבד:

- **מתוזמנות:** הודעה בשעה קבועה, פעם אחת, כל יום, כל שבוע או כל חודש.
- **ברכות מעוצבות:** בתאריך של כל אחד נשלחת תמונת ברכה עם השם שלו (העיצוב ב-`agent/card.js`).
- **מקורות מהאינטרנט:** כל פריט חדש בפיד RSS או Atom נשלח ליעד.

- **האתר** (`index.html`): כניסה עם Google, לוח מצב, חוקי העברה, מצב החיבורים ורשימות הצ'אטים.
- **הסוכן** (`agent/`): תוכנה שרצה על המחשב שלכם. היא מתחברת לוואטסאפ כ"מכשיר מקושר" ולבוט טלגרם, ומעבירה הודעות לפי החוקים.

האתר והסוכן מדברים דרך Firestore: האתר כותב חוקים, והסוכן כותב מצב, צ'אטים, מונים ויומן.

הכתובת אחרי פרסום: `https://dannybd20-hue.github.io/store/switchboard/`

## הגדרה חד-פעמית של Firebase

1. **פרויקט חדש:** ב-https://console.firebase.google.com לוחצים Add project, למשל `switchboard`. Google Analytics לא נחוץ.
2. **כניסה עם Google:** Build ← Authentication ← Get started ← Sign-in method ← Google ← Enable ← Save.
3. **דומיין מורשה:** Authentication ← Settings ← Authorized domains ← Add domain ← `dannybd20-hue.github.io`.
4. **בסיס נתונים:** Build ← Firestore Database ← Create database ← Production mode.
5. **כללי גישה:** בלשונית Rules מדביקים את התוכן של `firestore.rules` ← Publish. כל משתמש רואה רק את הנתונים שלו.
6. **פרטי האתר:** בדף הפרויקט לוחצים `</>` ← Register app ← מעתיקים את האובייקט שבתוך `firebaseConfig = { ... }`.
7. **מכניסים לקובץ:** ב-`config.js` מחליפים את `null` באובייקט. הפרטים האלה לא סודיים.

## התקנת הסוכן

ההוראות המלאות מופיעות באתר, בלשונית **הסוכן שלי**, עם המפתח האישי שלכם כבר בתוך `config.json`. בקצרה:

1. מתקינים Node.js גרסה 20 ומעלה (LTS) מ-https://nodejs.org.
2. מעתיקים את התיקייה `agent` למקום קבוע במחשב.
3. Firebase Console ← ⚙️ Project settings ← Service accounts ← **Generate new private key**. שומרים את הקובץ בתיקיית הסוכן בשם `service-account.json`.
4. יוצרים `config.json` לפי `config.example.json`:
   - `agentKey`: המפתח מלשונית "הסוכן שלי".
   - `whatsapp`: `false` אם לא רוצים וואטסאפ.
   - `telegramToken`: הטוקן מ-@BotFather. ריק = בלי טלגרם.
5. ב-Windows: לחיצה כפולה על `start.bat`. במחשב אחר: `npm install` ואז `npm start`.
6. סורקים את קוד ה-QR (מופיע באתר ובחלון) בטלפון: וואטסאפ ← הגדרות ← מכשירים מקושרים.

## חשוב לדעת

- **`service-account.json` סודי.** הוא נותן גישה מלאה לפרויקט ה-Firebase. הוא ו-`config.json` נמצאים ב-`.gitignore`. לא מעלים אותם ל-GitHub ולא שולחים אותם לאף אחד.
- **וואטסאפ לא רשמי.** הסוכן משתמש בספרייה `whatsapp-web.js`, שמתחברת כמו וואטסאפ ווב. זה לא הממשק הרשמי לעסקים, ויש סיכון שוואטסאפ תחסום את המספר. מומלץ לא להשתמש במספר הראשי.
- **הסוכן עובד רק כשהמחשב דולק.** כדי שירוץ כל הזמן, מתקינים אותו על מחשב שתמיד דולק או על שרת קטן.
- **טלגרם בקבוצות:** כדי שהבוט יראה את כל ההודעות, שולחים ל-@BotFather את `/setprivacy` ← Disable, או הופכים את הבוט למנהל. בערוץ הבוט חייב להיות מנהל.
- **מדיה:** בשלב הזה עובר רק טקסט. תמונה, קובץ או הקלטה עוברים כתיאור, למשל `[תמונה] הכיתוב`.
- **יומן:** נשמרות 200 ההעברות האחרונות, כולל 300 התווים הראשונים של כל הודעה, ב-Firestore של הפרויקט שלכם.

## האפליקציות שלי (יט"ר, יחפ"ץ ואחרות)
הודעה בקבוצת וואטסאפ/טלגרם שמכילה מילת מפתח הופכת לטיוטת אירוע באוסף `waDrafts` בפרויקט Firebase של האפליקציה.
אחמ"ש או קצין רואה את הטיוטה בלשונית האירועים, ופותח ממנה אירוע (הטופס הרגיל, ממולא בטקסט) או דוחה. שום הקפצה לא יוצאת בלי אישור.
טיוטות שלא טופלו נמחקות אחרי יום.

ב-`config.json` של הסוכן, קובץ מפתח (service account) לכל אפליקציה:
```json
"apps": {
  "yatar": "yatar-key.json",
  "yahpatz": "yahpatz-key.json",
  "ichud": { "key": "ichud-key.json", "label": "איחוד הצלה" }
}
```
מסמך טיוטה: `text, group, sender, keyword, rule, source, test, at`.
אפליקציה נוספת צריכה: כלל גישה ל-`waDrafts` (קריאה ומחיקה לצוות) ומסך שמציג את הטיוטות.

## מבנה הנתונים ב-Firestore

```
users/{uid}                 שם ומייל (האתר כותב בכניסה)
users/{uid}/rules/{id}      חוקי העברה, מתוזמנות, ברכות ומקורות, לפי השדה kind (האתר)
users/{uid}/meta/agent      מצב הסוכן, QR, וואטסאפ וטלגרם (הסוכן)
users/{uid}/chats/{id}      צ'אטים שהסוכן מכיר (הסוכן)
users/{uid}/stats/{date}    מונים יומיים (הסוכן)
users/{uid}/log/{id}        העברות אחרונות (הסוכן)
```

## עדכון הסוכן

עוצרים את הסוכן (Ctrl+C) ומריצים ב-PowerShell:

```powershell
cd C:\switchboard-agent
foreach ($f in 'index.js','card.js','random.js','package.json') { Invoke-WebRequest https://raw.githubusercontent.com/dannybd20-hue/store/main/switchboard/agent/$f -OutFile $f }
.\start.bat
```

## בהמשך

אימייל, Google Sheets, יומן Google ו-Webhook. כל אחד מהם צריך חיבור חשבון שהמשתמש מאשר.
