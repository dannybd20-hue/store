# פריסת כוננים

אתר לתכנון פריסת כוננים לפי שיטת הפריסה המבצעית: סניפים, יעדי היענות ויתירות, יום/לילה/שבת, ומפת OpenStreetMap עם כוננים, אירועים והמלצות מיקום.

הכתובת אחרי פרסום: `https://dannybd20-hue.github.io/store/responders/`

## הגדרה חד-פעמית (Firebase נפרד)

1. **פותחים פרויקט:** ב-https://console.firebase.google.com לוחצים Add project, ונותנים לו שם, למשל `responders-planning`. Google Analytics לא נחוץ.
2. **כניסה עם Google:** Build ← Authentication ← Get started ← Sign-in method ← Google ← Enable ← Save.
3. **דומיין מורשה:** באותו מסך, Settings ← Authorized domains ← Add domain ← `dannybd20-hue.github.io`.
4. **בסיס נתונים:** Build ← Firestore Database ← Create database. בוחרים מיקום (למשל `europe-west1`) ו-Production mode.
5. **כללי גישה:** בלשונית Rules מדביקים את התוכן של `firestore.rules`, מחליפים את `name@example.com` בכתובות ה-Gmail המורשות, ולוחצים Publish. רק מי שברשימה יוכל לראות ולערוך.
6. **פרטי האתר:** בדף הפרויקט לוחצים על `</>` (Web app) ← Register app ← מעתיקים את האובייקט שבתוך `firebaseConfig = { ... }`.
7. **מכניסים לקובץ:** ב-`config.js` מחליפים את `null` באובייקט שהעתקתם. הפרטים האלה לא סודיים; ההגנה היא בכללי הגישה משלב 5.

## מפת Google

בלי מפתח האתר מציג OpenStreetMap. עם מפתח הוא מציג Google Maps, עם מעבר למפת לוויין או ל-OpenStreetMap בכפתור השכבות שבפינת המפה.

1. **נכנסים ל-Google Cloud:** ב-https://console.cloud.google.com בוחרים את פרויקט ה-Firebase. כל פרויקט Firebase הוא גם פרויקט Google Cloud.
2. **חיוב:** Billing ← מחברים חשבון חיוב. Google דורשת אותו גם כשהשימוש בתוך המכסה החינמית.
3. **מפעילים את ה-API:** APIs & Services ← Library ← **Maps JavaScript API** ← Enable.
4. **יוצרים מפתח:** APIs & Services ← Credentials ← Create credentials ← API key.
5. **מגבילים את המפתח:** פותחים את המפתח:
   - Application restrictions ← Websites ← מוסיפים `https://dannybd20-hue.github.io/*`
   - API restrictions ← Restrict key ← Maps JavaScript API ← Save
6. **מכניסים לקובץ:** ב-`config.js` מדביקים את המפתח בין המירכאות של `GOOGLE_MAPS_KEY`.

מומלץ להגדיר ב-Billing התראת תקציב (Budget alert), כדי לקבל הודעה אם השימוש חורג מהמכסה החינמית.

## טעינת הנתונים

נכנסים לאתר עם חשבון מורשה ← לשונית **ניהול נתונים** ← בוחרים את קובץ הנתונים ← **ייבוא**.
קובץ הנתונים לא נמצא במאגר, כי הוא מכיל מיקומים של כוננים ואירועים. לא מעלים אותו ל-GitHub.

## פרטיות

- המאגר ציבורי, ולכן הוא מכיל רק את קוד האתר ונתונים ציבוריים: רשימת יישובים וקו מתאר.
- כל הנתונים המבצעיים נשמרים ב-Firestore, ונגישים רק לחשבונות שברשימה.
- המפה: © תורמי OpenStreetMap.
