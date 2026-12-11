// עיצוב הברכות. האתר משתמש בזה לתצוגה מקדימה, והסוכן מצלם את אותו HTML לתמונה (1080x1080).
(function (root) {
  const STYLES = {
    birthday: { label: 'יום הולדת', title: 'יום הולדת שמח', emoji: '🎂', deco: '🎈 🎉 🎁 🎊 🎈',
      bg: 'linear-gradient(135deg,#7c5cff 0%,#ff5ca8 60%,#ffb36b 100%)', color: '#fff' },
    flowers: { label: 'פרחים', title: 'מזל טוב', emoji: '💐', deco: '🌸 🌷 🌺 🌼 🌸',
      bg: 'linear-gradient(135deg,#ffe0e8 0%,#ffa6c2 50%,#d0a2ff 100%)', color: '#4a1450' },
    stars: { label: 'כוכבים', title: 'מזל טוב', emoji: '✨', deco: '⭐ 🌟 ✨ 🌟 ⭐',
      bg: 'radial-gradient(circle at 30% 20%,#4a37b5 0%,#1c1350 55%,#0a0720 100%)', color: '#fff' },
    party: { label: 'חגיגה', title: 'לחיים', emoji: '🥂', deco: '🎉 🍾 🥂 🍾 🎉',
      bg: 'linear-gradient(135deg,#2fe0c8 0%,#3ea8ff 55%,#4b3cff 100%)', color: '#fff' }
  };

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function greetingHtml(o) {
    o = o || {};
    const st = STYLES[o.style] || STYLES.birthday;
    const name = String(o.name || '');
    const nameSize = name.length > 22 ? 64 : name.length > 14 ? 86 : 120;
    return `<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8"><style>
html,body{margin:0;width:1080px;height:1080px}
body{background:${st.bg};color:${st.color};font-family:"Segoe UI","Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",Rubik,Heebo,Arial,sans-serif;
  display:flex;align-items:center;justify-content:center;overflow:hidden;position:relative}
.ring{position:absolute;border-radius:50%;background:rgba(255,255,255,.14)}
.card{position:relative;width:860px;height:860px;border-radius:64px;background:rgba(255,255,255,.16);border:3px solid rgba(255,255,255,.4);
  display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;box-shadow:0 30px 80px rgba(0,0,0,.25)}
.deco{font-size:58px;letter-spacing:6px}
.emoji{font-size:190px;line-height:1.1;margin:6px 0}
.title{font-size:80px;font-weight:800;margin:6px 40px 0}
.name{font-size:${nameSize}px;font-weight:900;margin:0 40px;line-height:1.15;text-shadow:0 6px 24px rgba(0,0,0,.18)}
.sub{font-size:42px;margin:22px 60px 0;opacity:.95}
</style></head><body>
<div class="ring" style="width:520px;height:520px;top:-160px;right:-140px"></div>
<div class="ring" style="width:380px;height:380px;bottom:-120px;left:-100px"></div>
<div class="card">
  <div class="deco">${st.deco}</div>
  <div class="emoji">${st.emoji}</div>
  <div class="title">${esc(o.title || st.title)}</div>
  <div class="name">${esc(name)}</div>
  ${o.sub ? `<div class="sub">${esc(o.sub)}</div>` : ''}
  <div class="deco" style="margin-top:28px">${st.deco}</div>
</div></body></html>`;
  }

  const api = { greetingHtml, STYLES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SBCard = api;
})(this);
