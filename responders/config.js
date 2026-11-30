// הגדרות האתר. הפרטים האלה לא סודיים: ההגנה על הנתונים היא בכללי הגישה של Firebase,
// וההגנה על מפתח המפה היא בהגבלה לכתובת האתר ב-Google Cloud.

// פרטי פרויקט ה-Firebase של פריסת הכוננים.
// מעתיקים מ-Firebase Console: הגדרות הפרויקט ← Your apps ← Web app ← firebaseConfig
// ומחליפים את null באובייקט. כל עוד זה null, האתר עובד במצב הדגמה (נשמר רק בדפדפן).
window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyCGivcQZVbRMkG9NPxM5PeZeHexsSvb0IA",
  authDomain: "responders-planning.firebaseapp.com",
  projectId: "responders-planning",
  storageBucket: "responders-planning.firebasestorage.app",
  messagingSenderId: "1030933233635",
  appId: "1:1030933233635:web:90840c0bd5c92c6f70aad6"
};

// מפתח Google Maps JavaScript API. ריק = מפת OpenStreetMap.
window.GOOGLE_MAPS_KEY = "AIzaSyCRfXSbvsgjRq8Rn74PuZS35QOlElbVv7E";
