/* Borçsuz — borç takip ve hesaplama uygulaması. Veriler yalnızca bu cihazda (localStorage) saklanır. */
{
const $ = id => document.getElementById(id);
const KEY_STORE = 'borcsuz';
const MONTHS = ['Ocak','Şubat','Mart','Nisan','Mayıs','Haziran','Temmuz','Ağustos','Eylül','Ekim','Kasım','Aralık'];
const SYM = {TRY:'₺', USD:'$', EUR:'€', XAU:''};
const CURS = {TRY:'TL', USD:'Dolar', EUR:'Euro', XAU:'Gram altın'};
const TYPES = {kart:'Kredi kartı', kredi:'Kredi', avans:'Nakit avans', kmh:'Ek hesap (KMH)', kisi:'Kişisel borç', diger:'Diğer', alacak:'Alacak (bana borçlu)'};
const TAXED = ['kart','kredi','avans','kmh'];
// Aralık 2026 itibarıyla: BDDK asgari ödeme dilimleri, TCMB azami kart faizleri
const DEF_O = {min1:20, min2:30, min3:40, kf1:3.08, kf2:3.58, kf3:4.08, av:4.08, gec:0.30, kkdf:15, bsmv:15};
const IN_FRAME = window.self !== window.top;

const fresh = () => ({v:2, debts:[], pays:[], subs:[], tx:[], bud:{income:0, cats:{}}, badges:{}, stats:{cancelled:0, cancelSave:0},
  sav:{name:'Acil durum fonu', cur:'TRY', target:50000, monthly:3000, log:[]},
  set:{budget:0, strat:'av', rates:{USD:null, EUR:null, XAU:null, at:null, src:''}, o:{...DEF_O}, notif:{on:false, days:3, last:''}, calc:'kredi', welcomed:false}});
let D = null;        // uygulama verisi
let KEY = null;      // PIN ile türetilmiş şifreleme anahtarı
let SALT = null;

// ---------- yardımcılar ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => Math.random().toString(36).slice(2, 10);
const num = v => { const n = parseFloat(String(v).replace(',', '.')); return isFinite(n) ? n : 0; };
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const today = () => iso(new Date());
const parseD = s => { const [y,m,d] = s.split('-').map(Number); return new Date(y, m-1, d); };
const fdate = s => s ? s.split('-').reverse().join('.') : '';
const ym = s => s.slice(0, 7);
const monthName = k => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + k); return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
const money = (n, cur = 'TRY') => {
  const v = Math.abs(n) < 0.005 ? 0 : n;
  if (cur === 'XAU') return (v < 0 ? '−' : '') + Math.abs(v).toLocaleString('tr-TR', {maximumFractionDigits:2}) + ' gr';
  return (v < 0 ? '−' : '') + SYM[cur] + Math.abs(v).toLocaleString('tr-TR', {maximumFractionDigits: cur === 'TRY' ? 0 : 2});
};
const pct = n => '%' + (Math.round(n * 100) / 100).toLocaleString('tr-TR');
const rate = cur => cur === 'TRY' ? 1 : D.set.rates[cur];
const toTL = (amt, cur) => { const r = rate(cur); return r ? amt * r : null; };
const O = () => D.set.o;
const DB = () => D.debts.filter(d => d.type !== 'alacak');
const taxMult = () => 1 + (num(O().kkdf) + num(O().bsmv)) / 100;
function toast(t) { const el = $('toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), 2600); }

// ---------- kural hesapları ----------
function cardMinPct(limit) { const o = O(); return limit <= 100000 ? o.min1 : limit <= 200000 ? o.min2 : o.min3; }
// TCMB dilimleri: 1 Ocak 2027'den itibaren 40 bin ve 200 bin TL (öncesinde 30 bin ve 180 bin)
const cardTiers = () => today() >= '2027-01-01' ? [40000, 200000] : [30000, 180000];
function cardRateFor(borc) { const o = O(), [t1, t2] = cardTiers(); return borc < t1 ? o.kf1 : borc <= t2 ? o.kf2 : o.kf3; }
// Ek hesap: banka her ay işleyen faizi (KKDF ve BSMV dahil) son ödeme gününe kadar ister
const kmhInt = d => d.bal * effRate(d);
const kmhAuto = d => d.type === 'kmh' && !num(d.min);
function payLabel(d) { return d.type === 'kart' ? 'Asgari' : kmhAuto(d) ? 'Faiz' : 'Ödeme'; }
function minOf(d) {
  if (d.type === 'kart') return d.bal * cardMinPct(toTL(num(d.limit), 'TRY') || 0) / 100;
  if (kmhAuto(d)) return Math.min(kmhInt(d), d.bal);
  return Math.min(num(d.min), d.bal);
}
function effRate(d) { const r = num(d.rate) / 100; return TAXED.includes(d.type) && d.cur === 'TRY' ? r * taxMult() : r; }

// ---------- kayıt / şifreleme ----------
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function deriveKey(pin, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2', salt, iterations:200000, hash:'SHA-256'}, base, {name:'AES-GCM', length:256}, false, ['encrypt','decrypt']);
}
let saving = Promise.resolve();
function save() {
  if (!D) return;
  const snap = JSON.stringify(D);
  saving = saving.then(async () => {
    try {
      if (KEY) {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = await crypto.subtle.encrypt({name:'AES-GCM', iv}, KEY, enc.encode(snap));
        localStorage.setItem(KEY_STORE, JSON.stringify({enc:1, salt:b64(SALT), iv:b64(iv), ct:b64(ct)}));
      } else localStorage.setItem(KEY_STORE, JSON.stringify({enc:0, data:JSON.parse(snap)}));
    } catch (e) { toast('Kaydedilemedi: tarayıcı depolaması kapalı olabilir.'); }
  });
}
function readStore() { try { return JSON.parse(localStorage.getItem(KEY_STORE)); } catch (e) { return null; } }
function normalize(x) {
  const f = fresh();
  const d = Object.assign(f, x);
  d.set = Object.assign(fresh().set, x.set || {});
  d.set.o = Object.assign({...DEF_O}, d.set.o || {});
  d.set.rates = Object.assign(fresh().set.rates, d.set.rates || {});
  d.set.notif = Object.assign(fresh().set.notif, d.set.notif || {});
  d.sav = Object.assign(fresh().sav, x.sav || {});
  d.debts = Array.isArray(d.debts) ? d.debts : []; d.pays = Array.isArray(d.pays) ? d.pays : [];
  for (const k of ['subs','tx']) if (!Array.isArray(d[k])) d[k] = [];
  d.bud = Object.assign({income:0, cats:{}}, x.bud || {}); if (!d.bud.cats || typeof d.bud.cats !== 'object') d.bud.cats = {};
  d.badges = x.badges && typeof x.badges === 'object' ? x.badges : {};
  d.stats = Object.assign({cancelled:0, cancelSave:0}, x.stats || {});
  if (d.set.calc === 'kapat') d.set.calc = 'kredi';
  if (!Array.isArray(d.sav.log)) d.sav.log = [];
  return d;
}

// ---------- kilit ----------
async function unlock(pin) {
  const st = readStore();
  try {
    const salt = unb64(st.salt), key = await deriveKey(pin, salt);
    const pt = await crypto.subtle.decrypt({name:'AES-GCM', iv:unb64(st.iv)}, key, unb64(st.ct));
    KEY = key; SALT = salt; D = normalize(JSON.parse(dec.decode(pt)));
    $('lock').hidden = true; $('app').hidden = false; afterOpen();
  } catch (e) { $('lockMsg').textContent = 'PIN yanlış. Tekrar dene.'; $('lockPin').value = ''; $('lockPin').focus(); }
}
function lockNow() { if (!KEY) return; D = null; KEY = null; $('app').hidden = true; $('lock').hidden = false; $('lockMsg').textContent = 'Uygulama kilitli. PIN kodunu gir.'; $('lockPin').value = ''; }
$('lockForm').addEventListener('submit', e => { e.preventDefault(); unlock($('lockPin').value); });
$('forgot').onclick = () => dialog('PIN unutuldu', '<p>PIN olmadan şifreli veriler açılamaz. Bu yüzden tek yol her şeyi silip baştan başlamaktır. Yedek dosyan varsa sonra geri yükleyebilirsin.</p>',
  [{label:'Vazgeç', cls:'ghost'}, {label:'Her şeyi sil', cls:'red', v:'wipe'}], v => { if (v === 'wipe') { localStorage.removeItem(KEY_STORE); location.reload(); } });
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (KEY && Date.now() - hiddenAt > 60000) lockNow();
});

// ---------- diyalog ----------
let dlgCb = null;
function dialog(title, body, btns, cb) {
  $('dlgT').textContent = title; $('dlgB').innerHTML = body;
  $('dlgBtns').innerHTML = btns.map((b, i) => `<button type="${b.v !== undefined && !b.cls?.includes('ghost') ? 'submit' : 'button'}" class="${b.cls || ''}" data-i="${i}">${esc(b.label)}</button>`).join('');
  dlgCb = {btns, cb}; $('dlg').hidden = false;
  setTimeout(() => ($('dlgB').querySelector('input,select') || $('dlgBtns').querySelector('button')).focus(), 30);
}
function closeDlg() { $('dlg').hidden = true; dlgCb = null; }
$('dlgBtns').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || b.type === 'submit') return;
  const bt = dlgCb.btns[b.dataset.i]; const cb = dlgCb.cb; closeDlg(); if (bt.v !== undefined) cb && cb(bt.v);
});
$('dlgForm').addEventListener('submit', e => {
  e.preventDefault(); const sub = e.submitter || $('dlgBtns').querySelector('[type=submit]');
  const bt = dlgCb.btns[sub.dataset.i]; const cb = dlgCb.cb;
  if (cb && cb(bt.v, $('dlgForm')) === false) return; closeDlg();
});
$('dlg').addEventListener('click', e => { if (e.target.id === 'dlg') closeDlg(); });
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('dlg').hidden) closeDlg(); });

// ---------- simülasyon ----------
function simulate(debts, budget, strat) {
  const ds = debts.filter(d => d.bal > 0.5 && d.type !== 'alacak').map(d => ({id:d.id, b:toTL(d.bal, d.cur), r:effRate(d), min:minOf(d) * (rate(d.cur) || 0), type:d.type, raw:d})).filter(d => d.b !== null);
  const r = {months:0, interest:0, paid:0, off:{}, ok:true, mins:ds.reduce((a, d) => a + Math.min(d.min, d.b), 0)};
  if (!ds.length) return r;
  if (budget < r.mins - 0.5) { r.ok = false; r.why = 'min'; return r; }
  const order = strat === 'av' ? (a, b) => (b.r - a.r) || (a.b - b.b) : (a, b) => (a.b - b.b) || (b.r - a.r);
  for (let m = 1; m <= 600; m++) {
    const live = ds.filter(d => d.b > 0.5); if (!live.length) break;
    let avail = budget;
    for (const d of live) { const i = d.b * d.r; d.b += i; r.interest += i; }
    for (const d of live) {
      const mn = d.type === 'kart' ? d.b * cardMinPct(num(d.raw.limit)) / 100 : d.min;
      const p = Math.min(mn, d.b, avail); d.b -= p; avail -= p;
    }
    for (const d of [...live].sort(order)) { if (avail <= 0) break; const p = Math.min(avail, d.b); d.b -= p; avail -= p; }
    r.paid += budget - avail; r.months = m;
    for (const d of live) if (d.b <= 0.5 && !r.off[d.id]) r.off[d.id] = m;
    if (m === 600 && ds.some(d => d.b > 0.5)) { r.ok = false; r.why = 'never'; }
  }
  return r;
}

// ---------- ödeme günü ve erteleme ----------
function dueInfo(d) {
  if (!d.due || d.bal <= 0.5) return null;
  const now = new Date(); now.setHours(0,0,0,0);
  const mk = (y, m) => new Date(y, m, Math.min(d.due, new Date(y, m + 1, 0).getDate()));
  const cur = ym(today());
  const mine = D.pays.filter(p => p.debt === d.id && ym(p.date) === cur);
  const handled = mine.length > 0, skipped = handled && mine.every(p => p.kind === 'skip');
  let date = mk(now.getFullYear(), now.getMonth()), st;
  if (handled) { date = mk(now.getFullYear(), now.getMonth() + 1); st = 'ok'; }
  const days = Math.round((date - now) / 864e5);
  if (!handled) st = days < 0 ? 'late' : days <= num(D.set.notif.days) ? 'soon' : 'wait';
  return {date, days, st, handled, skipped};
}
function skipStats(d) {
  const sk = D.pays.filter(p => p.debt === d.id && p.kind === 'skip');
  const yearAgo = new Date(); yearAgo.setFullYear(yearAgo.getFullYear() - 1);
  const inYear = sk.filter(p => parseD(p.date) >= yearAgo).length;
  let consec = 0; const dt = new Date(); dt.setDate(1);
  for (let i = 0; i < 24; i++) {
    const k = `${dt.getFullYear()}-${pad(dt.getMonth()+1)}`;
    const ps = D.pays.filter(p => p.debt === d.id && ym(p.date) === k);
    if (ps.some(p => p.kind === 'skip') && !ps.some(p => p.kind !== 'skip')) consec++;
    else if (i > 0 || ps.length) break;
    dt.setMonth(dt.getMonth() - 1);
  }
  return {total:sk.length, inYear, consec};
}
function consequences(d, s) {
  const o = O(); const g = `${pct(num(d.rate) + num(o.gec))}`;
  if (['kart','avans','kmh'].includes(d.type)) {
    let t = [`Ödenmeyen tutara gecikme faizi işler (aylık yaklaşık ${g}, üstüne KKDF ve BSMV).`,
      'Gecikme kredi notunu (Findeks) düşürür; yeni kredi ve kart başvuruları zorlaşır.'];
    if (d.type === 'kart') t.push(s.inYear >= 3 ? 'Bu yıl 3 ya da daha fazla kez asgari ödenmedi: kart nakit avansa ve limit artışına kapatılmış olabilir, borç tamamen ödenene kadar açılmaz.'
      : `Bir yıl içinde 3 kez asgari ödenmezse kart nakit avansa ve limit artışına kapanır. Bu yıl: ${s.inYear} kez.`);
    t.push('90 günü geçen gecikmede banka yasal takip başlatabilir.');
    return t;
  }
  if (d.type === 'kredi') return [`Geciken taksite gecikme faizi işler.`, 'Gecikme kredi notunu (Findeks) düşürür.',
    s.consec >= 2 ? 'Art arda 2 taksit ödenmedi: banka 30 gün süre vererek borcun tamamını birden isteyebilir (muacceliyet).' : 'Art arda 2 taksit ödenmezse banka borcun tamamını birden isteyebilir.'];
  return ['Ödemeyi geciktirdiğini karşı tarafa önceden haber vermek güveni korur. Yeni bir ödeme tarihi belirle.'];
}

// ---------- ÖZET ----------
function setRing(id, p) {
  const c = 2 * Math.PI * 52, v = Math.max(0, Math.min(100, p || 0));
  const a = $(id + 'Arc'); a.style.strokeDasharray = c; a.style.strokeDashoffset = c * (1 - v / 100);
  $(id + 'Pct').textContent = '%' + Math.round(v);
}
let LST = 'all', OVCUR = 'TRY';
const TYPE_SHORT = {kart:'Kart', kredi:'Kredi', avans:'Avans', kmh:'KMH', kisi:'Kişi', diger:'Diğer'};
function mm(v, cur = 'TRY') { return D.set.hide ? '••••' : money(v, cur); }
function debtTL(d) { return toTL(d.bal, d.cur); }
function renderOzet() {
  const live = DB().filter(d => d.bal > 0.5);
  let total = 0, missing = false;
  for (const d of live) { const v = debtTL(d); if (v === null) missing = true; else total += v; }
  // para birimi seçimi: kuru girilmiş olanlar arasında döner
  if (OVCUR !== 'TRY' && !rate(OVCUR)) OVCUR = 'TRY';
  $('curb').textContent = OVCUR === 'XAU' ? 'gr altın' : OVCUR;
  $('hTotal').textContent = mm(OVCUR === 'TRY' ? total : total / rate(OVCUR), OVCUR);
  // bu ay ödenen (borsa ekranlarındaki günlük kâr/zarar satırının karşılığı)
  const k = mkey();
  const paid = D.pays.filter(p => p.kind !== 'skip' && ym(p.date) === k).reduce((a, p) => { const d = D.debts.find(x => x.id === p.debt); return a + (d && d.type !== 'alacak' ? tl0(p.amt, d.cur) : 0); }, 0);
  const pct0 = total + paid > 0 ? paid / (total + paid) * 100 : 0;
  $('pnl').innerHTML = DB().length ? `<span class="u">Bu ay ödenen</span> <b class="${paid ? 'g' : ''}">${paid ? '−' : ''}${mm(paid)} (${'%' + pct0.toLocaleString('tr-TR', {maximumFractionDigits:2})})</b> <i>›</i>` : '';
  // küçük grafik: son 6 ay sonundaki toplam borç (sonradan yapılan ödemeler geri eklenerek)
  const pts = [], first = DB().reduce((a, d) => (d.created || today()) < a ? d.created : a, today()).slice(0, 7);
  for (let m = -5; m <= 0; m++) {
    if (m < 0 && mkey(m) < first) continue;
    const end = m === 0 ? today() : (() => { const x = new Date(); x.setDate(1); x.setMonth(x.getMonth() + m + 1); x.setDate(0); return iso(x); })();
    let v = 0;
    for (const d of DB()) { if ((d.created || '0') > end) continue; const after = D.pays.filter(p => p.debt === d.id && p.kind !== 'skip' && p.date > end).reduce((a, p) => a + p.amt, 0); v += tl0(d.bal + after, d.cur); }
    pts.push(v);
  }
  const mx = Math.max(...pts), mn = Math.min(...pts), rg = mx - mn || 1;
  const path = pts.map((v, i) => `${i ? 'L' : 'M'}${(i * 114 / (pts.length - 1) + 3).toFixed(1)} ${(mx === mn ? 25 : 6 + (mx - v) / rg * 38).toFixed(1)}`).join('');
  $('spark').innerHTML = DB().length && pts.length > 1 ? `<path d="${path}" class="${pts.at(-1) <= pts[0] ? 'down' : 'up'}"/>` : '';
  const sim = simulate(D.debts, num(D.set.budget), D.set.strat);
  const fin = $('hFinish');
  if (!DB().length) fin.innerHTML = '<a class="cta" href="#borc">Borçlarını ekleyerek başla →</a>';
  else if (!live.length) fin.textContent = 'Tebrikler, borçsuzsun!';
  else if (!num(D.set.budget)) fin.innerHTML = '<a href="#plan">Ne zaman biteceğini gör ›</a>';
  else if (!sim.ok) fin.innerHTML = '<a href="#plan" class="r">Aylık tutar yetmiyor, planı düzelt ›</a>';
  else fin.innerHTML = `<a href="#plan"><b>${esc(monthName(sim.months - 1))}</b> sonunda borçsuzsun ›</a>`;
  $('eye').classList.toggle('off', !!D.set.hide);

  // ilk açılış rehberi
  const fresh0 = !D.set.welcomed && !D.debts.length && !D.subs.length && !D.tx.length;
  $('welcome').innerHTML = fresh0 ? `<div class="card welcome"><h2>Borçsuz'a hoş geldin</h2>
    <p class="note">Üç adımda başla. Her şey yalnızca bu telefonda kalır.</p>
    <ol class="steps"><li><a href="#borc"><b>Borçlarını ekle</b><span>Kart, kredi, nakit avans, kişiler</span></a></li>
    <li><a href="#ayar"><b>Aylık gelirini yaz</b><span>Ay sonuna ne kalacağı hesaplansın</span></a></li>
    <li><a href="#abone"><b>Aboneliklerini ekle</b><span>Unutulan ödemeler görünür olsun</span></a></li></ol>
    <div class="row2" style="margin:12px 0 4px"><button data-act="sample">Örnekle keşfet</button><button class="ghost" data-act="skipwelcome">Kendim başlayacağım</button></div></div>` : '';
  $('ov').hidden = fresh0;

  // bu ayın hesabı: aşağı ok ile açılır
  $('safeCard').innerHTML = safeHTML(false);

  // uyarılar: en acil olan görünür, gerisi tek satırda
  const al = [];
  if (missing) al.push(['Kur eksik', 'Döviz ya da altın borçların toplama katılmadı. Daha fazla › Ayarlar\'dan kuru gir.']);
  for (const d of live) {
    const di = dueInfo(d), s = skipStats(d), nm = d.bank || d.name;
    if (di && di.st === 'late') al.push([`${nm} ödemesi gecikti`, `Son ödeme günü ${-di.days} gün önceydi.`]);
    if (d.type === 'kart' && s.inYear >= 2) al.push([`${nm} kartında ${s.inYear}. erteleme`, s.inYear >= 3 ? 'Kart nakit avansa ve limit artışına kapanmış olabilir.' : 'Bir kez daha asgari ödenmezse kart nakit avansa ve limit artışına kapanır.']);
    else if (d.type === 'kredi' && s.consec >= 1) al.push([`${nm} kredisinde art arda ${s.consec} taksit ertelendi`, s.consec >= 2 ? 'Banka borcun tamamını birden isteyebilir.' : 'Bir sonrakini de ödemezsen banka borcun tamamını isteyebilir.']);
    else if (s.consec >= 2) al.push([`${nm}: art arda ${s.consec} ay ertelendi`, consequences(d, s)[0]]);
  }
  for (const b of D.subs.filter(x => x.kind === 'fatura' && x.active)) { const n = subNext(b); if (n.late) al.push([`${b.name} faturası gecikti`, `Son ödeme günü ${-n.days} gün önceydi.`]); }
  const over = catOver(); if (over.length) al.push([`${over[0].n} bütçesi aşıldı`, `Bu ay ${money(over[0].spent)} harcadın, sınır ${money(over[0].lim)}.`]);
  if (D.set.rates.at && Date.now() - D.set.rates.at > 3 * 864e5 && live.some(d => d.cur !== 'TRY')) al.push(['Kur bilgisi eski', 'Daha fazla › Ayarlar\'dan güncelle.']);
  const one = ([t, b]) => `<div class="alert"><b>${esc(t)}</b>${esc(b)}</div>`;
  $('alerts').innerHTML = !al.length ? '' : one(al[0]) + (al.length > 1 ? `<details class="alerts-more"><summary>${al.length - 1} uyarı daha</summary>${al.slice(1).map(one).join('')}</details>` : '');

  // dağılım çubuğu: borçlar bankaya göre
  const by = {};
  for (const d of live) { const v = debtTL(d); if (v) by[d.bank || TYPES[d.type]] = (by[d.bank || TYPES[d.type]] || 0) + v; }
  const parts = Object.entries(by).sort((a, b) => b[1] - a[1]);
  $('alloc').hidden = !parts.length;
  $('abar').innerHTML = parts.map(([n, v]) => `<i style="flex:${v};background:${avColor(n)}"></i>`).join('');
  $('aleg').innerHTML = parts.map(([n, v]) => `<div class="aleg"><span><i style="background:${avColor(n)}"></i>${esc(n)}</span><b>${mm(v)}</b><small>%${Math.round(v / total * 100)}</small></div>`).join('');

  // liste
  $('lstTabs').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.l === LST));
  const rows = [];
  if (LST === 'all' || LST === 'borc') for (const d of live) { const di = dueInfo(d); rows.push({kind:'borc', d, date:di ? di.date : null, late:di && di.st === 'late', days:di ? di.days : null, handled:di && di.handled}); }
  for (const s of D.subs.filter(x => x.active)) {
    if (LST === 'borc' || (LST === 'fatura' && s.kind !== 'fatura') || (LST === 'abone' && s.kind !== 'abonelik')) continue;
    const n = subNext(s); rows.push({kind:s.kind, s, date:n.date, late:n.late, days:n.days});
  }
  rows.sort((a, b) => (a.date ? a.date - b.date : 1e15) - (b.date ? 0 : 1e15));
  $('upcoming').innerHTML = rows.length ? rows.map(lstRow).join('') : `<p class="empty">${LST === 'all' ? 'Borç, fatura ve aboneliklerini ekleyince burada ödeme sırasına göre görünür.' : 'Bu grupta kayıt yok.'}</p>
    ${LST === 'all' || LST === 'borc' ? '<button class="sm" data-act="add">+ Borç ekle</button>' : '<button class="sm" data-qa="abone">+ Ekle</button>'}`;
}
function whenTxt(r) {
  if (r.days === null) return 'Ödeme günü yok';
  if (r.kind === 'borc' && r.handled) return `Bu ay ödendi · sonraki ${r.date.getDate()} ${MONTHS[r.date.getMonth()]}`;
  if (r.late) return `<span class="r">${-r.days} gün gecikti</span>`;
  return `${r.date.getDate()} ${MONTHS[r.date.getMonth()]} · ${r.days === 0 ? 'bugün' : r.days + ' gün kaldı'}`;
}
function lstRow(r) {
  if (r.kind === 'borc') {
    const d = r.d, tl = kmhAuto(d) && !r.handled ? `<small>faiz ${mm(minOf(d), d.cur)}</small>` : d.cur !== 'TRY' && debtTL(d) !== null ? `<small>${mm(debtTL(d))}</small>` : '';
    return `<div class="lrow">${avatar(d.bank || d.name)}<button class="lt" data-edit="${d.id}"><b>${esc(d.bank || d.name)} <span class="tag">${TYPE_SHORT[d.type] || ''}</span></b><span>${whenTxt(r)}</span></button>
      <div class="la"><b>${mm(d.bal, d.cur)}</b>${tl}</div>
      <div class="lb">${r.handled ? '' : `<button class="sm ghost" data-skip="${d.id}">Ertele</button>`}<button class="sm ghost" data-pay="${d.id}">Öde</button></div></div>`;
  }
  const s = r.s;
  return `<div class="lrow ${s.kind === 'abonelik' ? 'nob' : ''}">${avatar(s.name)}<button class="lt" data-subedit="${s.id}"><b>${esc(s.name)} <span class="tag ${s.kind === 'fatura' ? 'f' : 'a'}">${s.kind === 'fatura' ? 'Fatura' : 'Abonelik'}</span></b><span>${whenTxt(r)}</span></button>
    <div class="la"><b>${mm(num(s.amt), s.cur)}</b><small>${s.per === 'yil' ? 'yıllık' : 'aylık'}</small></div>
    <div class="lb">${s.kind === 'fatura' && s.per !== 'yil' ? `<button class="sm ghost" data-billpay="${s.id}">Ödedim</button>` : ''}</div></div>`;
}
function upHTML(u) {
  const cls = u.late || u.days <= num(D.set.notif.days) ? 'soon' : '';
  const when = u.late ? `${-u.days}<small>gün gecikti</small>` : u.days === 0 ? `Bugün<small>son gün</small>` : `${u.days}<small>gün kaldı</small>`;
  const acts = u.kind === 'borc' ? `<button class="sm" data-pay="${u.id}">Ödedim</button><button class="sm ghost" data-skip="${u.id}">Erteledim</button>`
    : u.kind === 'fatura' ? `<button class="sm" data-billpay="${u.id}">Ödedim</button>` : `<span class="note auto">Otomatik yenilenir</span>`;
  return `<div class="up ${cls}"><div class="d">${when}</div><div class="t"><b>${esc(u.name)} <span class="tag ${u.kind === 'borc' ? '' : u.kind === 'fatura' ? 'f' : 'a'}">${u.kind === 'borc' ? 'Borç' : u.kind === 'fatura' ? 'Fatura' : 'Abonelik'}</span></b><span>${esc(u.what)} · ${u.date.getDate()} ${MONTHS[u.date.getMonth()]}</span></div><div class="acts">${acts}</div></div>`;
}

// ---------- PLAN ----------
const STRAT = {av:['Önce yüksek faiz', 'Artan para önce faizi en yüksek borca gider. Toplamda en az faizi bu yöntem ödetir.'], sn:['Önce küçük borç', 'Artan para önce en küçük borca gider. İlk borcu çabuk kapatırsın, motivasyon verir.']};
function renderPlan() {
  const live = DB().filter(d => d.bal > 0.5);
  const sim = simulate(D.debts, num(D.set.budget), D.set.strat);
  if (document.activeElement !== $('budget')) $('budget').value = D.set.budget || '';
  $('strat').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === D.set.strat));
  $('stratName').textContent = STRAT[D.set.strat][0]; $('stratNote').textContent = STRAT[D.set.strat][1];
  const res = $('pRes');
  if (!live.length) res.innerHTML = `<div class="sub">${D.debts.length ? 'Bütün borçların bitti.' : 'Önce Borçlar sekmesinden borçlarını ekle.'}</div>`;
  else if (!num(D.set.budget)) res.innerHTML = `<div class="sub">Tutarı yazınca borçlarının hangi ay biteceğini göstereceğim. Asgari ödemelerin toplamı ${money(sim.mins)}.</div>`;
  else if (!sim.ok) res.innerHTML = `<div class="big">–</div><div class="warn">${sim.why === 'min' ? `Bu tutar asgari ödemelere yetmiyor. En az ${money(sim.mins)} ayırmalısın.` : 'Bu tutarla borç faizden hızlı kapanmıyor. Tutarı artır.'}</div>`;
  else res.innerHTML = `<div class="sub">Borçların biter</div><div class="big">${sim.months} ayda</div>` + lines([['Bitiş', monthName(sim.months - 1)], ['Ödenecek faiz', money(sim.interest)], ['Toplam ödeme', money(sim.paid)]]);
  let tip = '';
  if (sim.ok && sim.months > 1 && num(D.set.budget)) {
    const step = Math.max(500, Math.round(num(D.set.budget) * 0.15 / 500) * 500);
    const more = simulate(D.debts, num(D.set.budget) + step, D.set.strat);
    if (more.ok && more.months < sim.months) tip = `Ayda ${money(step)} daha ödersen ${sim.months - more.months} ay erken biter, ${money(sim.interest - more.interest)} faizden kurtulursun.`;
    if (D.set.strat === 'sn') { const o = simulate(D.debts, num(D.set.budget), 'av'); if (o.ok && sim.interest - o.interest > 100) tip += ` “Önce yüksek faiz” sırasıyla ${money(sim.interest - o.interest)} daha az faiz ödersin.`; }
  }
  $('tip').textContent = tip.trim();
  const max = Math.max(1, sim.months);
  const items = live.map(d => ({d, m:sim.ok ? sim.off[d.id] : null})).sort((a, b) => (a.m || 999) - (b.m || 999));
  $('tl').innerHTML = sim.ok && num(D.set.budget) ? items.map(({d, m}, i) => {
    const w = m ? m / max * 100 : 100, lbl = m ? `${monthName(m - 1)}` : 'kur eksik';
    return `<div class="row"><span>${esc(d.bank || d.name || TYPES[d.type])}</span><div class="track">${w > 50 ? `<div class="fill ${i === 0 ? 'first' : ''}" style="width:${w}%">${lbl}</div>` : `<div class="fill ${i === 0 ? 'first' : ''}" style="width:${w}%"></div><span class="out" style="left:${w}%">${lbl}</span>`}</div></div>`;
  }).join('') : '';
  calcKapat();
}

// ---------- BORÇLAR ----------
const OPEN = new Set();
let BL = 'all';
function allocParts(parts, total, bar, leg) {
  $(bar).innerHTML = parts.map(([n, v, c]) => `<i style="flex:${v};background:${c}"></i>`).join('');
  $(leg).innerHTML = parts.map(([n, v, c]) => `<div class="aleg"><span><i style="background:${c}"></i>${esc(n)}</span><b>${mm(v)}</b><small>%${Math.round(v / (total || 1) * 100)}</small></div>`).join('');
}
const TYPE_COL = {kart:'#5b8cff', kredi:'#f5c451', avans:'#ff9f43', kmh:'#c084fc', kisi:'#2ee59d', diger:'#94a3b8', alacak:'#22d3ee'};
function renderBorc() {
  const live = DB().filter(d => d.bal > 0.5);
  let total = 0, st = 0, bl = 0;
  for (const d of live) total += debtTL(d) ?? 0;
  for (const d of DB()) { const a = toTL(d.start || d.bal, d.cur), b = debtTL(d); if (a !== null && b !== null) { st += a; bl += b; } }
  const paidAll = Math.max(0, st - bl), pct = st > 0 ? paidAll / st * 100 : 0;
  $('bTotal').textContent = mm(total);
  $('bPnl').innerHTML = DB().length ? `<span class="u">Şimdiye kadar ödenen</span> <b class="${paidAll ? 'g' : ''}">${mm(paidAll)} (%${Math.round(pct)})</b>` : '<span class="u">Henüz borç eklemedin</span>';
  $('bBar').style.width = pct + '%';
  const by = {}; for (const d of live) by[d.type] = (by[d.type] || 0) + (debtTL(d) ?? 0);
  const parts = Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, v]) => [TYPES[k], v, TYPE_COL[k]]);
  $('bAlloc').hidden = !parts.length; allocParts(parts, total, 'bAbar', 'bAleg');
  $('bTabs').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.l === BL));
  const pick = d => BL === 'all' ? d.type !== 'alacak' && d.bal > 0.5 : BL === 'bitti' ? d.bal <= 0.5 : BL === 'diger' ? !['kart','kredi','alacak'].includes(d.type) && d.bal > 0.5 : d.type === BL && (BL === 'alacak' || d.bal > 0.5);
  const list = D.debts.filter(pick).sort((a, b) => { const x = dueInfo(a), y = dueInfo(b); return (x ? x.date : 9e15) - (y ? y.date : 9e15); });
  $('debtList').innerHTML = list.length ? list.map(debtHTML).join('')
    : !D.debts.length ? `<p class="empty">Kredi kartı, kredi, nakit avans ya da birine olan borcunu ekle. Ne zaman biteceğini ve ödeme günlerini ben takip ederim.</p><div class="row2" style="margin:0 0 12px"><button data-act="add">İlk borcumu ekle</button><button class="ghost" data-act="sample">Örnekle göster</button></div>`
    : `<p class="empty">${BL === 'alacak' ? 'Birinden alacağın varsa buraya ekle.' : BL === 'bitti' ? 'Henüz kapanan borç yok. İlki yakında!' : 'Bu grupta borç yok.'}</p>${BL === 'alacak' ? '<button class="sm" data-qa="alacak" style="margin-bottom:12px">+ Alacak ekle</button>' : ''}`;
}
function renderOwed() {}
function debtHTML(d) {
  const di = dueInfo(d), s = skipStats(d), done = d.bal <= 0.5, open = OPEN.has(d.id), own = d.type === 'alacak';
  const prog = d.start > 0 ? Math.max(0, Math.min(100, (1 - d.bal / d.start) * 100)) : 0;
  const when = done ? 'Kapandı' : !di ? (own ? 'Alacak' : 'Ödeme günü yok') : di.st === 'late' ? `<span class="r">${-di.days} gün gecikti</span>` : di.skipped ? '<span class="r">Bu ay ertelendi</span>' : di.handled ? `Bu ay ödendi · sonraki ${di.date.getDate()} ${MONTHS[di.date.getMonth()]}` : `${di.date.getDate()} ${MONTHS[di.date.getMonth()]} · ${di.days === 0 ? 'bugün' : di.days + ' gün kaldı'}`;
  const tl = d.cur !== 'TRY' && debtTL(d) !== null ? mm(debtTL(d)) : `%${Math.round(prog)} ${own ? 'alındı' : 'ödendi'}`;
  let more = '';
  if (open) {
    const meta = [TYPES[d.type], d.rate ? `aylık ${pct(num(d.rate))} faiz${TAXED.includes(d.type) && d.cur === 'TRY' ? ' + vergi' : ''}` : 'faizsiz',
      d.type === 'kart' ? `asgari ${money(minOf(d), d.cur)} (${pct(cardMinPct(num(d.limit)))})` : d.type === 'kmh' ? `aylık faiz ≈ ${money(kmhInt(d), d.cur)}${d.cur === 'TRY' ? ' (vergi dahil)' : ''}` : num(d.min) ? `aylık ${money(num(d.min), d.cur)}` : '',
      `başlangıç ${money(d.start, d.cur)}`, s.total ? `${s.total} kez ertelendi` : ''].filter(Boolean);
    const hist = D.pays.filter(p => p.debt === d.id).sort((a, b) => b.date.localeCompare(a.date));
    more = `<div class="more-box"><div class="meta">${meta.map(m => `<span>${esc(m)}</span>`).join('')}</div>
      <div class="acts"><button class="sm ghost" data-edit="${d.id}">Düzenle</button></div>
      ${hist.length ? `<ul class="log">${hist.map(p => `<li><span>${fdate(p.date)}${p.note ? ' · ' + esc(p.note) : ''}</span><b class="${p.kind === 'skip' ? 'r' : ''}">${p.kind === 'skip' ? 'Ertelendi' : money(p.amt, d.cur)}</b><button data-undo="${p.id}" aria-label="Kaydı sil">×</button></li>`).join('')}</ul>` : '<p class="note">Henüz ödeme kaydı yok.</p>'}</div>`;
  }
  return `<div class="lrow ${done ? 'nob' : ''}">${avatar(d.bank || d.name)}<button class="lt" data-toggle="${d.id}" aria-expanded="${open}"><b>${esc(d.bank || d.name)} <span class="tag" style="color:${TYPE_COL[d.type]}">${TYPE_SHORT[d.type] || 'Alacak'}</span></b><span>${esc(d.name && d.bank ? d.name + ' · ' : '')}${when}</span></button>
    <div class="la"><b>${mm(d.bal, d.cur)}</b><small>${tl}</small></div>
    <div class="lpb"><i style="width:${prog}%"></i></div>
    <div class="lb">${done ? '' : `${own || (di && di.handled) ? '' : `<button class="sm ghost" data-skip="${d.id}">Ertele</button>`}<button class="sm ghost" data-pay="${d.id}">${own ? 'Tahsil et' : 'Öde'}</button>`}</div>${more}</div>`;
}
function debtForm(d) {
  const t = d ? d.type : 'kart';
  const opt = (o, v) => Object.entries(o).map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${esc(l)}</option>`).join('');
  return `<div class="grid2">
    <div><label for="fType">Borç türü</label><select id="fType" name="type">${opt(TYPES, t)}</select></div>
    <div><label for="fBank">Banka ya da kişi</label><input id="fBank" name="bank" maxlength="40" value="${esc(d?.bank || '')}" placeholder="ör. Ziraat" required></div>
    <div class="full"><label for="fName">Açıklama (isteğe bağlı)</label><input id="fName" name="name" maxlength="40" value="${esc(d?.name || '')}" placeholder="ör. Bonus kart"></div>
    <div><label for="fCur">Para birimi</label><select id="fCur" name="cur">${opt(CURS, d?.cur || 'TRY')}</select></div>
    <div><label for="fBal">Kalan borç</label><input id="fBal" name="bal" type="number" inputmode="decimal" step="any" min="0" value="${d ? Math.round(d.bal * 100) / 100 : ''}" required></div>
    <div><label for="fRate">Aylık faiz %</label><input id="fRate" name="rate" type="number" inputmode="decimal" step="0.01" min="0" value="${d ? d.rate : ''}"></div>
    <div id="wLimit"><label for="fLimit">Kart limiti (₺)</label><input id="fLimit" name="limit" type="number" inputmode="decimal" min="0" value="${d?.limit || ''}"></div>
    <div id="wMin"><label for="fMin">Aylık taksit / ödeme</label><input id="fMin" name="min" type="number" inputmode="decimal" min="0" step="any" value="${d?.min || ''}"></div>
    <div><label for="fDue">Son ödeme günü (ayın kaçı)</label><input id="fDue" name="due" type="number" inputmode="numeric" min="1" max="31" value="${d?.due || ''}"></div>
  </div><p class="note" id="fHint"></p>`;
}
function wireDebtForm(isNew) {
  const upd = (setRate) => {
    const t = $('fType').value, kart = t === 'kart';
    $('wLimit').hidden = !kart; $('wMin').hidden = kart;
    if (setRate || !$('fRate').value) {
      const bal = num($('fBal').value);
      const fx = $('fCur').value !== 'TRY';
      if (t === 'alacak') { $('fRate').value = 0; }
      if (t !== 'alacak') $('fRate').value = t === 'kart' ? (fx ? 2.86 : cardRateFor(bal)) : (t === 'avans' || t === 'kmh') ? O().av : t === 'kisi' ? 0 : t === 'kredi' ? '' : $('fRate').value;
    }
    $('fHint').textContent = kart ? 'Faiz yazılmazsa borç tutarına göre Merkez Bankası üst sınırı kullanılır. Asgari ödeme limite göre otomatik hesaplanır.'
      : t === 'kredi' ? 'Kalan anaparayı ve sözleşmedeki aylık faizi yaz. Taksit tutarı ödeme planında yazar.'
      : t === 'kmh' ? 'Kullandığın ek hesap tutarını yaz. Ödeme tutarını boş bırakırsan her ay işleyen faiz (KKDF ve BSMV dahil) hesaplanır ve son ödeme gününde hatırlatılır. Faiz oranını ve son ödeme gününü bankanın mesajından bakabilirsin.'
      : t === 'kisi' ? 'Faiz yoksa 0 bırak.' : '';
    $('fMin').previousElementSibling.textContent = t === 'kmh' ? 'Aylık ödeme (boşsa faiz kadar)' : 'Aylık taksit / ödeme';
  };
  $('fType').onchange = () => upd(true);
  $('fCur').onchange = () => upd(true);
  $('fBal').onchange = () => { if ($('fType').value === 'kart' && isNew) upd(true); };
  upd(isNew);
}
function editDebt(id) {
  const d = D.debts.find(x => x.id === id);
  const btns = d ? [{label:'Sil', cls:'ghost', v:'del'}, {label:'Kaydet', v:'save'}] : [{label:'Vazgeç', cls:'ghost'}, {label:'Ekle', v:'save'}];
  dialog(d ? 'Borcu düzenle' : 'Yeni borç', debtForm(d), btns, (v, f) => {
    if (v === 'del') { confirmDel(d); return; }
    const g = n => f.elements[n].value;
    const o = d || {id:uid(), created:today()};
    o.type = g('type'); o.bank = g('bank').trim(); o.name = g('name').trim(); o.cur = g('cur');
    const bal = num(g('bal'));
    o.rate = g('rate') === '' ? (o.type === 'kart' ? cardRateFor(bal) : 0) : num(g('rate'));
    o.limit = num(g('limit')); o.min = num(g('min')); o.due = Math.min(31, Math.max(0, Math.round(num(g('due'))))) || null;
    if (!d) { o.bal = bal; o.start = bal; D.debts.push(o); }
    else { if (bal > o.start || !D.pays.some(p => p.debt === o.id && p.kind !== 'skip')) o.start = Math.max(bal, o.start || 0); o.bal = bal; }
    D.set.welcomed = true; commit(); toast(d ? 'Borç güncellendi' : 'Borç eklendi');
  });
  wireDebtForm(!d);
}
function confirmDel(d) {
  dialog('Borç silinsin mi?', `<p>${esc(d.bank)} ${esc(d.name)} ve geçmişindeki ${D.pays.filter(p => p.debt === d.id).length} kayıt silinecek.</p>`,
    [{label:'Vazgeç', cls:'ghost'}, {label:'Sil', cls:'red', v:'yes'}], v => { if (v === 'yes') { D.debts = D.debts.filter(x => x.id !== d.id); D.pays = D.pays.filter(p => p.debt !== d.id); commit(); toast('Silindi'); } });
}
function payDebt(id) {
  const d = D.debts.find(x => x.id === id); const mn = minOf(d);
  dialog(`${d.bank} ${d.name || TYPES[d.type]}: ödeme`, `<p class="note">Kalan borç ${money(d.bal, d.cur)}</p>
    <div class="grid2"><div><label for="pAmt">${d.type === 'alacak' ? 'Tahsil edilen' : 'Ödenen'} tutar (${d.cur === 'XAU' ? 'gram' : SYM[d.cur]})</label><input id="pAmt" name="amt" type="number" inputmode="decimal" step="any" min="0" required></div>
    <div><label for="pDate">Tarih</label><input id="pDate" name="date" type="date" value="${today()}" required></div>
    <div class="full"><label for="pNote">Not (isteğe bağlı)</label><input id="pNote" name="note" maxlength="60"></div></div>
    <div class="row2" style="margin:0"><button type="button" class="ghost sm" id="qMin">${d.type === 'kart' ? 'Asgari' : kmhAuto(d) ? 'Faiz' : 'Taksit'} kadar (${money(mn, d.cur)})</button><button type="button" class="ghost sm" id="qAll">Tamamı</button></div>`,
    [{label:'Vazgeç', cls:'ghost'}, {label:'Kaydet', v:'ok'}], (v, f) => {
      const amt = num(f.elements.amt.value); if (!(amt > 0)) return false;
      D.pays.push({id:uid(), debt:d.id, kind:'pay', amt, date:f.elements.date.value || today(), note:f.elements.note.value.trim()});
      d.bal = Math.max(0, d.bal - amt); commit();
      toast(d.bal <= 0.5 ? 'Tebrikler, bu borç bitti!' : `Kaydedildi. Kalan ${money(d.bal, d.cur)}`);
    });
  $('qMin').onclick = () => $('pAmt').value = Math.round(mn * 100) / 100;
  $('qAll').onclick = () => $('pAmt').value = Math.round(d.bal * 100) / 100;
}
function skipDebt(id) {
  const d = D.debts.find(x => x.id === id); const s = skipStats(d);
  if (D.pays.some(p => p.debt === d.id && p.kind === 'skip' && ym(p.date) === ym(today()))) { toast('Bu borç bu ay zaten ertelendi olarak kayıtlı.'); return; }
  const next = {...s, inYear:s.inYear + 1, consec:s.consec + 1, total:s.total + 1};
  dialog('Bu ayın ödemesini ertele', `<p><b>${esc(d.bank)} ${esc(d.name || TYPES[d.type])}</b>. Bu ${next.total}. erteleme olacak${next.consec > 1 ? `, art arda ${next.consec}. ay` : ''}.</p>
    <p><b>Sonuçları:</b></p><ul>${consequences(d, next).map(t => `<li>${esc(t)}</li>`).join('')}</ul>
    <div class="grid2"><div><label for="sDate">Tarih</label><input id="sDate" name="date" type="date" value="${today()}"></div><div><label for="sNote">Not</label><input id="sNote" name="note" maxlength="60" placeholder="ör. maaş gecikti"></div></div>`,
    [{label:'Vazgeç', cls:'ghost'}, {label:'Ertelendi olarak kaydet', cls:'red', v:'ok'}], (v, f) => {
      D.pays.push({id:uid(), debt:d.id, kind:'skip', amt:0, date:f.elements.date.value || today(), note:f.elements.note.value.trim()});
      commit(); toast('Erteleme kaydedildi');
    });
}
function undoPay(pid) {
  const p = D.pays.find(x => x.id === pid); if (!p) return;
  const d = D.debts.find(x => x.id === p.debt);
  dialog('Kayıt silinsin mi?', `<p>${fdate(p.date)} tarihli ${p.kind === 'skip' ? 'erteleme' : 'ödeme (' + money(p.amt, d?.cur) + ')'} silinecek${p.kind === 'skip' ? '' : ' ve tutar borca geri eklenecek'}.</p>`,
    [{label:'Vazgeç', cls:'ghost'}, {label:'Sil', cls:'red', v:'y'}], v => { if (v !== 'y') return; if (d && p.kind !== 'skip') d.bal += p.amt; D.pays = D.pays.filter(x => x.id !== pid); commit(); });
}
function loadSample() {
  const sday = n => new Date(Date.now() + n * 864e5).getDate();
  D.pays = [];
  const mk = (o) => ({id:uid(), created:today(), start:o.bal, ...o});
  D.debts = [
    mk({type:'kart', bank:'Garanti BBVA', name:'Bonus kart', cur:'TRY', bal:45000, rate:3.58, limit:80000, min:0, due:sday(4)}),
    mk({type:'kredi', bank:'Akbank', name:'İhtiyaç kredisi', cur:'TRY', bal:60000, rate:3.29, limit:0, min:4200, due:sday(11)}),
    mk({type:'kart', bank:'Yapı Kredi', name:'Dolar harcama', cur:'USD', bal:600, rate:2.86, limit:120000, min:0, due:sday(18)}),
    mk({type:'kisi', bank:'Kardeşim', name:'Borç para', cur:'TRY', bal:8000, rate:0, limit:0, min:1000, due:sday(25)})];
  // ödeme günü bu ayın geçmiş bir gününe düşen örneklerin bu ayki ödemesi yapılmış sayılır
  const pd = dd => iso(new Date(new Date().getFullYear(), new Date().getMonth(), Math.min(dd, new Date().getDate())));
  for (const d of D.debts) if (d.due < new Date().getDate()) { const a = Math.round(minOf(d)); D.pays.push({id:uid(), debt:d.id, kind:'pay', amt:a, date:pd(d.due), note:''}); d.bal -= a; }
  D.debts.push(mk({type:'alacak', bank:'Ahmet', name:'Tatil payı', cur:'TRY', bal:3500, rate:0, limit:0, min:0, due:null}));
  const dd = n => { const x = new Date(); x.setDate(x.getDate() - n); return iso(x); }, day = n => new Date(Date.now() + n * 864e5).getDate();
  const sb = (o) => ({id:uid(), active:true, history:[], posted:today(), start:today(), per:'ay', cur:'TRY', payWith:'', unused:false, ...o});
  D.subs = [sb({kind:'abonelik', name:'Netflix', amt:250, day:day(3), payWith:'Bonus kart'}), sb({kind:'abonelik', name:'Spotify', amt:100, day:day(9)}),
    sb({kind:'abonelik', name:'Spor salonu', amt:1500, day:day(12), unused:true}), sb({kind:'abonelik', name:'iCloud+', amt:40, day:day(20)}),
    sb({kind:'fatura', name:'Elektrik', amt:900, day:day(5)}), sb({kind:'fatura', name:'İnternet', amt:600, day:day(14)}), sb({kind:'fatura', name:'Kira', amt:18000, day:day(2)})];
  for (const s of D.subs) if (s.kind === 'fatura' && s.day < new Date().getDate()) s.history.push({date:pd(s.day), amt:s.amt});
  const t = (n, cat, amt, note, type = 'gider') => ({id:uid(), type, amt, cat, date:dd(n), note});
  D.tx = [t(0, 'market', 420, 'Market'), t(0, 'ulasim', 60, 'Otobüs'), t(1, 'yemek', 280, 'Öğle yemeği'), t(2, 'market', 1150, 'Haftalık market'),
    t(3, 'eglence', 350, 'Sinema'), t(4, 'ulasim', 900, 'Benzin'), t(5, 'giyim', 1200, 'Mont'), t(6, 'yemek', 190, 'Kahve'), t(8, 'saglik', 450, 'Eczane')];
  D.bud.income = 75000; D.bud.cats = {market:8000, yemek:3000, eglence:2000};
  D.set.budget = 26000; D.set.welcomed = true; commit(); toast('Örnek veriler eklendi. Daha fazla › Ayarlar\'dan silebilirsin.');
}

// ---------- BİRİKİM ----------
const savBal = () => D.sav.log.reduce((a, e) => a + (e.type === 'in' ? e.amt : -e.amt), 0);
function renderBirikim() {
  const s = D.sav, bal = savBal(), c = s.cur;
  $('sGoalName').textContent = s.name || 'Birikim';
  $('sBal').textContent = money(bal, c);
  const p = s.target > 0 ? Math.max(0, Math.min(100, bal / s.target * 100)) : 0;
  setRing('s', p);
  const left = s.target - bal;
  $('sFinish').className = 'finish';
  $('sFinish').textContent = !s.target ? 'Bir hedef tutar yaz.' : left <= 0 ? 'Hedefe ulaştın!' : s.monthly > 0 ? `%${Math.round(p)} tamam. Ayda ${money(s.monthly, c)} ile ${Math.ceil(left / s.monthly)} ayda, ${monthName(Math.ceil(left / s.monthly) - 1)} sonunda hedefe ulaşırsın.` : `%${Math.round(p)} tamam. Hedefe ${money(left, c)} kaldı.`;
  for (const [id, k] of [['gName','name'],['gCur','cur'],['gTarget','target'],['gMonthly','monthly']]) if (document.activeElement !== $(id)) $(id).value = s[k] || (k === 'cur' ? 'TRY' : '');
  const outs = s.log.filter(e => e.type === 'out');
  const outTot = outs.reduce((a, e) => a + e.amt, 0);
  $('sLog').innerHTML = s.log.length ? [...s.log].sort((a, b) => b.date.localeCompare(a.date)).map(e => `<li><span>${fdate(e.date)}${e.note ? ' · ' + esc(e.note) : ''}</span><b class="${e.type === 'out' ? 'r' : ''}">${e.type === 'out' ? '−' : '+'}${money(e.amt, c)}</b><button data-sundo="${e.id}" aria-label="Hareketi sil">×</button></li>`).join('')
    + (outs.length ? `<li><span>Toplam çekilen</span><b class="r">${money(outTot, c)}</b><span style="flex:0 0 40px"></span></li>` : '') : '<li class="empty">Henüz hareket yok.</li>';
}
function savMove(type) {
  const c = D.sav.cur;
  dialog(type === 'in' ? 'Birikime para ekle' : 'Birikimden çektim', `<div class="grid2"><div><label for="mAmt">Tutar (${SYM[c]})</label><input id="mAmt" name="amt" type="number" inputmode="decimal" step="any" min="0" required></div>
    <div><label for="mDate">Tarih</label><input id="mDate" name="date" type="date" value="${today()}"></div>
    <div class="full"><label for="mNote">${type === 'in' ? 'Not' : 'Neden çektin?'}</label><input id="mNote" name="note" maxlength="60" placeholder="${type === 'in' ? 'ör. maaştan' : 'ör. araba tamiri'}"></div></div>`,
    [{label:'Vazgeç', cls:'ghost'}, {label:'Kaydet', cls:type === 'out' ? 'red' : '', v:'ok'}], (v, f) => {
      const amt = num(f.elements.amt.value); if (!(amt > 0)) return false;
      D.sav.log.push({id:uid(), type, amt, date:f.elements.date.value || today(), note:f.elements.note.value.trim()}); commit();
      toast(type === 'in' ? 'Eklendi' : `Düşüldü. Birikim: ${money(savBal(), c)}`);
    });
}

// ---------- HESAPLA ----------
function annuity(P, r, n) { return r > 0 ? P * r / (1 - Math.pow(1 + r, -n)) : P / n; }
function payoff(P, r, A) {
  let b = P, i = 0, m = 0;
  while (b > 0.01 && m < 600) { const x = b * r; i += x; b += x; b -= Math.min(A, b); m++; if (A <= P * r && m > 1) return null; }
  return m >= 600 ? null : {m, i};
}
const lines = arr => `<div class="lines">${arr.map(([a, b]) => `<span>${esc(a)}</span><b>${esc(b)}</b>`).join('')}</div>`;
function renderHesap() {
  const t = ['kredi','avans','asgari'].includes(D.set.calc) ? D.set.calc : 'kredi';
  ['kredi','avans','asgari'].forEach(k => $('c-' + k).hidden = k !== t);
  if (!$('avFaiz').value) $('avFaiz').placeholder = String(O().av);
  ({kredi:calcKredi, avans:calcAvans, asgari:calcAsgari})[t]();
}
function calcKapat() {
  const P = num($('kTut').value), cur = $('kCur').value, base = num($('kFaiz').value) / 100;
  const r = $('kVergi').value === '1' && cur === 'TRY' ? base * taxMult() : base;
  const n = Math.round(num($('kHedef').value));
  let A = num($('kAylik').value), out = '';
  const tlNote = cur !== 'TRY' ? (rate(cur) ? ` (≈ ${money(P * rate(cur))})` : '') : '';
  if (n > 0) {
    A = annuity(P, r, n);
    out = `<div class="sub" style="color:inherit">${n} ayda kapatmak için her ay</div><div class="big">${money(A, cur)}</div>` +
      lines([['Toplam ödeme', money(A * n, cur)], ['Toplam faiz' + (r !== base ? ' ve vergi' : ''), money(A * n - P, cur)], ['Bitiş', monthName(n - 1)]]);
  } else {
    const res = P > 0 && A > 0 ? payoff(P, r, A) : null;
    out = !res ? `<div class="big">–</div><div class="warn">${A <= P * r ? `Bu ödeme faizi bile karşılamıyor. Aylık en az ${money(P * r + 1, cur)} ödemelisin.` : 'Tutar ve aylık ödeme gir.'}</div>`
      : `<div class="sub" style="color:inherit">Ayda ${money(A, cur)} ödersen</div><div class="big">${res.m} ayda biter</div>` +
        lines([['Bitiş', monthName(res.m - 1)], ['Toplam ödeme', money(P + res.i, cur)], ['Toplam faiz' + (r !== base ? ' ve vergi' : ''), money(res.i, cur)], ['Borç' + tlNote, money(P, cur)]]);
  }
  $('kRes').innerHTML = out;
  const opts = [0.5, 0.75, 1, 1.5, 2, 3].map(k => Math.max(100, Math.round(A * k / 100) * 100)).filter((v, i, a) => a.indexOf(v) === i);
  const rs = opts.map(a => ({a, r:payoff(P, r, a)})).filter(x => x.r);
  const max = Math.max(1, ...rs.map(x => x.r.m));
  $('kTable').innerHTML = rs.length ? rs.map(({a, r: x}) => `<div class="row"><span>Ayda ${money(a, cur)}</span><div class="track"><div class="fill ${Math.abs(a - A) < 1 ? 'first' : ''}" style="width:${x.m / max * 100}%">${x.m / max > .45 ? `${x.m} ay · faiz ${money(x.i, cur)}` : ''}</div>${x.m / max <= .45 ? `<span class="out" style="left:${x.m / max * 100}%">${x.m} ay · faiz ${money(x.i, cur)}</span>` : ''}</div></div>`).join('') : '<p class="empty">Hesaplanacak seçenek yok.</p>';
}
function calcKredi() {
  const P = num($('crTut').value), n = Math.round(num($('crVade').value)), base = num($('crFaiz').value) / 100, tur = $('crTur').value;
  const tax = tur === 'konut' ? 0 : tur === 'ticari' ? 0.05 : (num(O().kkdf) + num(O().bsmv)) / 100;
  const r = base * (1 + tax);
  if (!(P > 0 && n > 0)) { $('crRes').innerHTML = '<div class="big">–</div>'; $('crTable').innerHTML = ''; return; }
  const A = annuity(P, r, n), tot = A * n;
  let b = P, rows = '', fi = 0, vi = 0;
  for (let m = 1; m <= n; m++) {
    const f = b * base, v = f * tax, ana = A - f - v; b -= ana; fi += f; vi += v;
    rows += `<tr><td>${m}. ${monthName(m - 1)}</td><td>${money(A)}</td><td>${money(f)}</td><td>${money(v)}</td><td>${money(ana)}</td><td>${money(Math.max(0, b))}</td></tr>`;
  }
  $('crRes').innerHTML = `<div class="sub" style="color:inherit">Aylık taksit</div><div class="big">${money(A)}</div>` +
    lines([['Toplam geri ödeme', money(tot)], ['Faiz', money(fi)], ['Vergiler (KKDF + BSMV)', money(vi)], ['Yıllık maliyet (yaklaşık)', pct((Math.pow(1 + r, 12) - 1) * 100)]]) +
    `<p class="note" style="color:inherit;opacity:.8;margin-bottom:0">Dosya masrafı ve sigorta dahil değildir. Bankanın teklif ettiği oranı yaz.</p>`;
  $('crTable').innerHTML = `<thead><tr><th>Ay</th><th>Taksit</th><th>Faiz</th><th>Vergi</th><th>Anapara</th><th>Kalan</th></tr></thead><tbody>${rows}</tbody>`;
}
function calcAvans() {
  const P = num($('avTut').value), n = Math.max(1, Math.round(num($('avVade').value))), base = num($('avFaiz').value || O().av) / 100;
  const r = base * taxMult();
  if (!(P > 0)) { $('avRes').innerHTML = '<div class="big">–</div>'; return; }
  const A = annuity(P, r, n), tot = A * n;
  $('avRes').innerHTML = `<div class="sub" style="color:inherit">${n === 1 ? 'Bir ay sonra ödeyeceğin' : n + ' taksit, aylık'}</div><div class="big">${money(n === 1 ? P * (1 + r) : A)}</div>` +
    lines([['Çektiğin', money(P)], ['Toplam geri ödeme', money(tot)], ['Faiz ve vergi', money(tot - P)], ['Maliyet oranı', pct((tot / P - 1) * 100)], ['Yıllık maliyet (yaklaşık)', pct((Math.pow(1 + r, 12) - 1) * 100)]]) +
    `<div class="warn">Nakit avans en pahalı borç türlerinden biridir. Mümkünse ihtiyaç kredisi ya da taksitli alışverişle karşılaştır.</div>`;
}
function calcAsgari() {
  const L = num($('asLimit').value), B = num($('asBorc').value);
  const base = ($('asFaiz').value ? num($('asFaiz').value) : cardRateFor(B)) / 100, r = base * taxMult();
  $('asFaiz').placeholder = String(cardRateFor(B));
  if (!(L > 0 && B > 0)) { $('asRes').innerHTML = '<div class="big">–</div>'; return; }
  const p = cardMinPct(L), mn = B * p / 100, nextInt = (B - mn) * r;
  // yalnız asgari ödenirse, yeni harcama yokken
  let b = B, m = 0, ti = 0, tp = 0;
  while (b > 100 && m < 600) { const pay = Math.min(b, Math.max(b * p / 100, 100)); b -= pay; tp += pay; const i = b * r; b += i; ti += i; m++; }
  $('asRes').innerHTML = `<div class="sub" style="color:inherit">Asgari ödeme (%${p})</div><div class="big">${money(mn)}</div>` +
    lines([['Asgari ödersen gelecek ay eklenecek faiz ve vergi', money(nextInt)], ['Hep asgari ödersen bitme süresi', m >= 600 ? 'bitmiyor' : `${m} ay`], ['Bu sürede ödenecek faiz ve vergi', money(ti)], ['Kullanılan faiz', pct(base * 100) + ' + KKDF ve BSMV']]) +
    `<div class="warn">Asgarinin altında ödersen gecikme faizi işler; yılda 3 kez asgari ödenmezse kart nakit avansa ve limit artışına kapanır.</div>`;
}

// ---------- AYARLAR ----------
function renderAyar() {
  for (const c of ['USD','EUR','XAU']) if (document.activeElement !== $('r' + c)) $('r' + c).value = D.set.rates[c] || '';
  const r = D.set.rates;
  $('rNote').textContent = r.at ? `Son güncelleme: ${new Date(r.at).toLocaleString('tr-TR', {dateStyle:'medium', timeStyle:'short'})}${r.src ? ' · ' + r.src : ''}` : 'Kur henüz girilmedi. “İnternetten güncelle”ye bas ya da kendin yaz.';
  $('pinNote').textContent = KEY ? 'PIN açık. Veriler bu PIN ile şifreli saklanıyor. Uygulamadan 1 dakika çıkınca kilitlenir.' : 'PIN kapalı. PIN koyarsan uygulama açılışta şifre sorar ve veriler şifrelenir. PIN unutulursa veriler açılamaz.';
  $('pinOff').hidden = !KEY; $('pinSet').textContent = KEY ? "PIN'i değiştir" : 'PIN koy';
  if (document.activeElement !== $('income')) $('income').value = D.bud.income || '';
  $('nOn').checked = D.set.notif.on; if (document.activeElement !== $('nDays')) $('nDays').value = D.set.notif.days;
  document.querySelectorAll('[data-o]').forEach(i => { if (document.activeElement !== i) i.value = O()[i.dataset.o]; });
  const [t1, t2] = cardTiers(), k = n => n / 1000;
  $('lo4').textContent = `Kart faizi, borç < ₺${k(t1)} bin`; $('lo5').textContent = `Kart faizi, ₺${k(t1)}–${k(t2)} bin`; $('lo6').textContent = `Kart faizi, > ₺${k(t2)} bin`;
}
function rateLine() {
  const r = D.set.rates;
  $('rateLine').textContent = r.USD ? `$ ${r.USD.toLocaleString('tr-TR', {maximumFractionDigits:2})} · € ${(r.EUR || 0).toLocaleString('tr-TR', {maximumFractionDigits:2})}${r.XAU ? ` · gr altın ₺${Math.round(r.XAU).toLocaleString('tr-TR')}` : ''}` : '';
}
async function goldFallback() {
  try { const j = await (await fetch('https://open.er-api.com/v6/latest/USD')).json(); if (j.rates?.XAU) D.set.rates.XAU = Math.round(j.rates.TRY / j.rates.XAU / 31.1035 * 100) / 100; } catch (e) {}
}
async function fetchRates(quiet) {
  const tries = [
    async () => { const j = await (await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=TRY,EUR')).json(); return {USD:j.rates.TRY, EUR:j.rates.TRY / j.rates.EUR, src:'Avrupa Merkez Bankası'}; },
    async () => { const j = await (await fetch('https://open.er-api.com/v6/latest/USD')).json(); return {USD:j.rates.TRY, EUR:j.rates.TRY / j.rates.EUR, XAU:j.rates.XAU ? j.rates.TRY / j.rates.XAU / 31.1035 : null, src:'ExchangeRate-API'}; }];
  for (const t of tries) {
    try { const x = await t(); if (x.USD > 0 && x.EUR > 0) { Object.assign(D.set.rates, {USD:Math.round(x.USD * 10000) / 10000, EUR:Math.round(x.EUR * 10000) / 10000, at:Date.now(), src:x.src}); if (x.XAU > 0) D.set.rates.XAU = Math.round(x.XAU * 100) / 100; else if (!D.set.rates.XAU) await goldFallback(); commit(); if (!quiet) toast('Kurlar güncellendi'); return true; } } catch (e) {}
  }
  if (!quiet) toast(IN_FRAME ? 'Önizlemede internet kapalı. Yüklenen uygulamada çalışır; şimdilik kuru elle yaz.' : 'Kur alınamadı. İnternet bağlantını kontrol et ya da elle yaz.');
  return false;
}
function download(name, text, type) {
  try {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], {type})); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    if (IN_FRAME) toast('Önizlemede dosya indirme kapalı olabilir. Yüklenen uygulamada çalışır.');
  } catch (e) { toast('Dosya indirilemedi.'); }
}
function makeICS() {
  const ds = [...DB().filter(d => d.due && d.bal > 0.5).map(d => ({id:d.id, due:d.due, what:`${d.bank} ${d.name || TYPES[d.type]} son ödeme günü`, desc:`${d.type === 'kart' ? 'Asgari ödeme' : kmhAuto(d) ? 'Ek hesap faizi' : 'Ödeme'}: yaklaşık ${money(minOf(d), d.cur)}.`})),
    ...D.subs.filter(s => s.active && s.per !== 'yil').map(s => ({id:s.id, due:s.day, what:s.kind === 'fatura' ? `${s.name} faturası son gün` : `${s.name} yenileniyor`, desc:`Tutar: ${money(num(s.amt), s.cur)}.`}))];
  if (!ds.length) { toast('Ödeme günü girilmiş borç ya da fatura yok.'); return; }
  const now = new Date(), stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const escI = s => String(s).replace(/[\\;,]/g, m => '\\' + m).replace(/\n/g, '\\n');
  let out = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Borcsuz//TR\r\nCALSCALE:GREGORIAN\r\n';
  for (const d of ds) {
    const day = Math.min(d.due, 28) === d.due ? d.due : -1;
    let first = new Date(now.getFullYear(), now.getMonth(), Math.min(d.due, new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()));
    if (first < now) first = new Date(now.getFullYear(), now.getMonth() + 1, Math.min(d.due, new Date(now.getFullYear(), now.getMonth() + 2, 0).getDate()));
    const ds8 = `${first.getFullYear()}${pad(first.getMonth() + 1)}${pad(first.getDate())}`;
    const what = d.what;
    out += `BEGIN:VEVENT\r\nUID:${d.id}@borcsuz\r\nDTSTAMP:${stamp}\r\nDTSTART:${ds8}T100000\r\nDURATION:PT30M\r\nRRULE:FREQ=MONTHLY;BYMONTHDAY=${day}\r\nSUMMARY:${escI(what)}\r\nDESCRIPTION:${escI(`Borçsuz hatırlatması. ${d.desc}`)}\r\n` +
      `BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:${escI(what)} 2 gün sonra\r\nTRIGGER:-P2D\r\nEND:VALARM\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:${escI(what)} bugün\r\nTRIGGER:-PT1H\r\nEND:VALARM\r\nEND:VEVENT\r\n`;
  }
  out += 'END:VCALENDAR\r\n';
  download('borcsuz-odeme-gunleri.ics', out, 'text/calendar');
}
async function notifyDue() {
  const n = D.set.notif; if (!n.on || !('Notification' in window) || Notification.permission !== 'granted' || n.last === today()) return;
  const list = upcomingAll(num(n.days)).filter(u => !u.done);
  if (!list.length) return;
  n.last = today(); save();
  const body = list.slice(0, 6).map(u => `${u.name}: ${u.late ? 'gecikti!' : u.days === 0 ? (u.kind === 'abonelik' ? 'bugün yenileniyor' : 'bugün son gün') : u.days + ' gün kaldı'} (${u.what})`).join('\n');
  try { const reg = await navigator.serviceWorker?.getRegistration(); if (reg) reg.showNotification('Ödeme hatırlatması', {body, icon:'icon-192.png', tag:'due'}); else new Notification('Ödeme hatırlatması', {body}); } catch (e) {}
}
function setPin() {
  dialog(KEY ? "PIN'i değiştir" : 'PIN koy', `<p class="note">4–12 rakam. PIN'i unutursan veriler açılamaz, o yüzden önce yedek alman iyi olur.</p>
    <div class="grid2"><div><label for="np1">Yeni PIN</label><input id="np1" name="p1" type="password" inputmode="numeric" pattern="[0-9]{4,12}" required autocomplete="off"></div>
    <div><label for="np2">Tekrar</label><input id="np2" name="p2" type="password" inputmode="numeric" pattern="[0-9]{4,12}" required autocomplete="off"></div></div><p class="note" id="pinErr"></p>`,
    [{label:'Vazgeç', cls:'ghost'}, {label:'Kaydet', v:'ok'}], (v, f) => {
      const a = f.elements.p1.value, b = f.elements.p2.value;
      if (a !== b) { $('pinErr').textContent = 'İki PIN aynı değil.'; return false; }
      SALT = crypto.getRandomValues(new Uint8Array(16));
      deriveKey(a, SALT).then(k => { KEY = k; save(); renderAyar(); toast('PIN kaydedildi'); });
    });
}

// ---------- KATEGORİLER ----------
const CATS = [
  {k:'market', n:'Market', c:'#2ee59d'}, {k:'yemek', n:'Yeme-içme', c:'#f5c451'}, {k:'ulasim', n:'Ulaşım', c:'#5b8cff'},
  {k:'fatura', n:'Fatura', c:'#ff9f43'}, {k:'kira', n:'Kira ve aidat', c:'#c084fc'}, {k:'abonelik', n:'Abonelik', c:'#22d3ee'},
  {k:'saglik', n:'Sağlık', c:'#ff5a6e'}, {k:'giyim', n:'Giyim', c:'#f472b6'}, {k:'eglence', n:'Eğlence', c:'#a3e635'},
  {k:'egitim', n:'Eğitim', c:'#60a5fa'}, {k:'cocuk', n:'Çocuk', c:'#fbbf24'}, {k:'diger', n:'Diğer', c:'#94a3b8'}];
const INCATS = [{k:'maas', n:'Maaş', c:'#2ee59d'}, {k:'ek', n:'Ek gelir', c:'#f5c451'}, {k:'digerg', n:'Diğer gelir', c:'#94a3b8'}];
const catOf = k => CATS.find(c => c.k === k) || INCATS.find(c => c.k === k) || CATS[CATS.length - 1];
const ABONE_P = ['Netflix','Spotify','YouTube Premium','Disney+','Amazon Prime','HBO Max','Apple Music','iCloud+','Google One','Exxen','TOD','Gain','ChatGPT Plus','Spor salonu','Oyun aboneliği'];
const FATURA_P = ['Elektrik','Su','Doğalgaz','İnternet','Cep telefonu','Kira','Aidat','Sigorta','Okul / kurs'];
const AV_COL = ['#e50914','#1db954','#ff0033','#113ccf','#00a8e1','#7b2ff7','#fa2d48','#3b82f6','#f59e0b','#22c55e','#a855f7','#ef4444'];
const avColor = n => AV_COL[[...String(n)].reduce((a, c) => a + c.charCodeAt(0), 0) % AV_COL.length];
const avatar = n => `<span class="av" style="background:${avColor(n)}">${esc(String(n).trim().slice(0, 1).toLocaleUpperCase('tr-TR'))}</span>`;
const mkey = (off = 0) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + off); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const mlabel = k => { const [y, m] = k.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
const dim = (y, m) => new Date(y, m + 1, 0).getDate();
const occ = (y, m, day) => new Date(y, m, Math.min(day, dim(y, m)));
const tl0 = (amt, cur) => toTL(amt, cur) ?? 0;

// ---------- ABONELİK VE FATURA ----------
const subMonthly = s => tl0(num(s.amt), s.cur) / (s.per === 'yil' ? 12 : 1);
function subNext(s) {
  const now = new Date(); now.setHours(0, 0, 0, 0);
  let date;
  if (s.per === 'yil') {
    const m = Math.max(1, Math.min(12, num(s.mon) || 1)) - 1;
    date = occ(now.getFullYear(), m, s.day || 1); if (date < now) date = occ(now.getFullYear() + 1, m, s.day || 1);
  } else date = occ(now.getFullYear(), now.getMonth(), s.day || 1);
  let late = false, done = false;
  if (s.kind === 'fatura') {
    const paid = (s.history || []).some(h => ym(h.date) === mkey());
    if (s.per !== 'yil') {
      if (paid) { date = occ(now.getFullYear(), now.getMonth() + 1, s.day || 1); done = false; }
      else if (date < now) late = true;
    }
  } else if (s.per !== 'yil' && date < now) date = occ(now.getFullYear(), now.getMonth() + 1, s.day || 1);
  return {date, days:Math.round((date - now) / 864e5), late, done};
}
function postSubs() {
  const now = new Date(); now.setHours(0, 0, 0, 0); let n = 0;
  for (const s of D.subs) {
    if (s.kind !== 'abonelik' || !s.active) continue;
    const from = parseD(s.posted || today());
    for (let y = from.getFullYear(), m = from.getMonth(), g = 0; g < 60; g++, m++) {
      if (m > 11) { m = 0; y++; }
      if (new Date(y, m, 1) > now) break;
      if (s.per === 'yil' && m !== (num(s.mon) || 1) - 1) continue;
      const d = occ(y, m, s.day || 1);
      if (d > from && d <= now) { D.tx.push({id:uid(), type:'gider', amt:Math.round(tl0(num(s.amt), s.cur) * 100) / 100, cat:'abonelik', date:iso(d), note:s.name, sub:s.id, auto:true}); n++; }
    }
    s.posted = today();
  }
  return n;
}
let AL = 'all';
function renderAbone() {
  const act = D.subs.filter(s => s.active), ab = act.filter(s => s.kind === 'abonelik'), fa = act.filter(s => s.kind === 'fatura');
  const mAb = ab.reduce((a, s) => a + subMonthly(s), 0), mFa = fa.reduce((a, s) => a + subMonthly(s), 0), tot = mAb + mFa;
  $('aTotal').textContent = mm(tot);
  $('aPnl').innerHTML = act.length ? `<span class="u">Yılda</span> <b>${mm(tot * 12)}</b> <span class="sub">· ${ab.length} abonelik, ${fa.length} fatura</span>` : '<span class="u">Henüz kayıt yok</span>';
  // içgörü
  const unused = ab.filter(s => s.unused), uM = unused.reduce((a, s) => a + subMonthly(s), 0);
  let ins = '';
  if (unused.length) {
    let extra = '';
    if (num(D.set.budget) && DB().some(d => d.bal > 0.5)) {
      const a = simulate(D.debts, num(D.set.budget), D.set.strat), b = simulate(D.debts, num(D.set.budget) + uM, D.set.strat);
      if (a.ok && b.ok && b.months < a.months) extra = ` Bu parayı borcuna yatırırsan borcun <b>${a.months - b.months} ay erken</b> biter.`;
    }
    ins = `<div class="tip">Kullanmadığın ${unused.length} abonelik yılda <b>${money(uM * 12)}</b> tutuyor.${extra}</div>`;
  }
  if (D.stats.cancelled) ins += `<div class="tip good">${D.stats.cancelled} abonelik iptal ettin. Yılda ${money(D.stats.cancelSave * 12)} cebinde kalıyor.</div>`;
  $('subInsight').innerHTML = ins ? `<div class="pad-x">${ins}</div>` : '';
  const parts = [...act].sort((a, b) => subMonthly(b) - subMonthly(a)).map(s => [s.name, subMonthly(s), avColor(s.name)]);
  $('aAlloc').hidden = !parts.length; allocParts(parts, tot, 'aAbar', 'aAleg');
  $('aTabs').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.l === AL));
  const list = AL === 'iptal' ? D.subs.filter(s => !s.active) : act.filter(s => AL === 'all' || s.kind === AL);
  list.sort((a, b) => subNext(a).date - subNext(b).date);
  const row = s => {
    if (!s.active) return `<div class="lrow nob">${avatar(s.name)}<button class="lt" data-subedit="${s.id}"><b>${esc(s.name)}</b><span>İptal edildi${s.cancelledAt ? ' · ' + fdate(s.cancelledAt) : ''}</span></button><div class="la"><b class="g">+${mm(subMonthly(s) * 12)}</b><small>yılda kâr</small></div></div>`;
    const n = subNext(s), hike = s.prev && num(s.amt) > num(s.prev) ? ` <span class="tag r">+%${Math.round((num(s.amt) / num(s.prev) - 1) * 100)}</span>` : '';
    const tag = s.unused ? '<span class="tag">kullanmıyorum</span>' : `<span class="tag ${s.kind === 'fatura' ? 'f' : 'a'}">${s.kind === 'fatura' ? 'Fatura' : 'Abonelik'}</span>`;
    const bill = s.kind === 'fatura' && s.per !== 'yil';
    return `<div class="lrow ${bill ? '' : 'nob'}">${avatar(s.name)}<button class="lt" data-subedit="${s.id}"><b>${esc(s.name)} ${tag}${hike}</b><span>${whenTxt({kind:s.kind, date:n.date, days:n.days, late:n.late})}${s.payWith ? ' · ' + esc(s.payWith) : ''}</span></button>
      <div class="la"><b>${mm(num(s.amt), s.cur)}</b><small>${s.per === 'yil' ? 'yıllık' : 'aylık'}</small></div>
      ${bill ? `<div class="lb"><button class="sm ghost" data-billpay="${s.id}">Ödedim</button></div>` : ''}</div>`;
  };
  $('subList').innerHTML = list.length ? list.map(row).join('')
    : !D.subs.length ? `<p class="empty">Netflix, Spotify, telefon, internet, kira, elektrik… Her ay giden ne varsa ekle.</p><div class="chips">${[...ABONE_P.slice(0, 6), ...FATURA_P.slice(0, 4)].map(n => `<button class="chip" data-subnew="${esc(n)}">${esc(n)}</button>`).join('')}</div>`
    : `<p class="empty">${AL === 'iptal' ? 'İptal ettiğin abonelik yok. Kullanmadığın bir şeyi iptal edince burada ne kazandırdığını görürsün.' : 'Bu grupta kayıt yok.'}</p>`;
}
function editSub(id, presetName) {
  const s = D.subs.find(x => x.id === id);
  const isF = s ? s.kind === 'fatura' : FATURA_P.includes(presetName);
  const opt = (o, v) => Object.entries(o).map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const body = `<div class="grid2">
    <div><label for="sKind">Tür</label><select id="sKind" name="kind">${opt({abonelik:'Abonelik', fatura:'Fatura / düzenli ödeme'}, s ? s.kind : isF ? 'fatura' : 'abonelik')}</select></div>
    <div><label for="sName">Adı</label><input id="sName" name="name" list="subPresets" maxlength="40" required value="${esc(s ? s.name : presetName || '')}"><datalist id="subPresets">${[...ABONE_P, ...FATURA_P].map(n => `<option value="${esc(n)}">`).join('')}</datalist></div>
    <div><label for="sAmt">Tutar${isF ? ' (tahmini)' : ''}</label><input id="sAmt" name="amt" type="number" inputmode="decimal" step="any" min="0" required value="${s ? s.amt : ''}"></div>
    <div><label for="sCur">Para birimi</label><select id="sCur" name="cur">${opt({TRY:'TL', USD:'Dolar', EUR:'Euro'}, s ? s.cur : 'TRY')}</select></div>
    <div><label for="sPer">Ne sıklıkla</label><select id="sPer" name="per">${opt({ay:'Her ay', yil:'Her yıl'}, s ? s.per : 'ay')}</select></div>
    <div><label for="sDay">Ayın kaçında</label><input id="sDay" name="day" type="number" inputmode="numeric" min="1" max="31" required value="${s ? s.day : new Date().getDate()}"></div>
    <div id="wMon"><label for="sMon">Hangi ay</label><select id="sMon" name="mon">${MONTHS.map((m, i) => `<option value="${i + 1}" ${(s ? num(s.mon) : new Date().getMonth() + 1) === i + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
    <div><label for="sPay">Hangi kart / hesaptan</label><input id="sPay" name="payWith" maxlength="30" placeholder="ör. Garanti kart" value="${esc(s?.payWith || '')}"></div>
    <label class="chk full"><input type="checkbox" name="unused" ${s?.unused ? 'checked' : ''}> Bunu pek kullanmıyorum</label></div>`;
  const btns = s ? (s.active ? [{label:'Sil', cls:'ghost', v:'del'}, ...(s.kind === 'abonelik' ? [{label:'İptal ettim', cls:'ghost', v:'cancel'}] : []), {label:'Kaydet', v:'save'}] : [{label:'Sil', cls:'ghost', v:'del'}, {label:'Yeniden başlat', v:'restart'}]) : [{label:'Vazgeç', cls:'ghost'}, {label:'Ekle', v:'save'}];
  dialog(s ? s.name : 'Abonelik / fatura ekle', body, btns, (v, f) => {
    if (v === 'del') { D.subs = D.subs.filter(x => x.id !== s.id); commit(); toast('Silindi'); return; }
    if (v === 'cancel') { s.active = false; s.cancelledAt = today(); D.stats.cancelled++; D.stats.cancelSave += subMonthly(s); commit(); toast(`Harika! Yılda ${money(subMonthly(s) * 12)} cebinde kalacak.`); return; }
    if (v === 'restart') { s.active = true; s.posted = today(); commit(); return; }
    const g = n => f.elements[n];
    const o = s || {id:uid(), active:true, history:[], posted:today(), start:today()};
    const newAmt = num(g('amt').value);
    if (s && newAmt > num(s.amt)) { o.prev = num(s.amt); o.hikeAt = today(); }
    Object.assign(o, {kind:g('kind').value, name:g('name').value.trim(), amt:newAmt, cur:g('cur').value, per:g('per').value, day:Math.max(1, Math.min(31, Math.round(num(g('day').value)))), mon:num(g('mon').value), payWith:g('payWith').value.trim(), unused:g('unused').checked});
    if (!s) D.subs.push(o);
    D.set.welcomed = true; commit(); toast(s ? 'Güncellendi' : `${o.name} eklendi`);
  });
  const upd = () => { $('wMon').hidden = $('sPer').value !== 'yil'; };
  $('sPer').onchange = upd; upd();
}
function billPay(id) {
  const s = D.subs.find(x => x.id === id);
  dialog(`${s.name} ödemesi`, `<div class="grid2"><div><label for="bAmt">Ödenen tutar (${SYM[s.cur] || '₺'})</label><input id="bAmt" name="amt" type="number" inputmode="decimal" step="any" min="0" required value="${s.amt || ''}"></div>
    <div><label for="bDate">Tarih</label><input id="bDate" name="date" type="date" value="${today()}"></div></div>
    ${(s.history || []).length ? `<p class="note">Son ödemeler: ${s.history.slice(-3).reverse().map(h => `${fdate(h.date)} ${money(h.amt, s.cur)}`).join(' · ')}</p>` : ''}`,
    [{label:'Vazgeç', cls:'ghost'}, {label:'Kaydet', v:'ok'}], (v, f) => {
      const amt = num(f.elements.amt.value); if (!(amt > 0)) return false;
      const date = f.elements.date.value || today();
      (s.history ||= []).push({date, amt}); s.amt = amt;
      D.tx.push({id:uid(), type:'gider', amt:Math.round(tl0(amt, s.cur) * 100) / 100, cat:/kira|aidat/i.test(s.name) ? 'kira' : 'fatura', date, note:s.name, sub:s.id});
      commit(); toast(`${s.name} ödendi olarak kaydedildi`);
    });
}

// ---------- YAKLAŞAN ÖDEMELER (hepsi) ----------
function upcomingAll(days) {
  const out = [];
  for (const d of DB().filter(x => x.bal > 0.5)) {
    const di = dueInfo(d); if (!di) continue;
    out.push({kind:'borc', id:d.id, name:d.bank || d.name, what:`${payLabel(d)} ${money(minOf(d), d.cur)}`, date:di.date, days:di.days, late:di.st === 'late', done:di.handled});
  }
  for (const s of D.subs.filter(x => x.active)) {
    const n = subNext(s);
    out.push({kind:s.kind, id:s.id, name:s.name, what:money(num(s.amt), s.cur), date:n.date, days:n.days, late:n.late, done:n.done});
  }
  return out.filter(u => u.late || u.days <= days).sort((a, b) => a.date - b.date);
}

// ---------- HARCAMA ----------
let TXT = 'gider', TXC = 'market';
const monthTx = k => D.tx.filter(t => ym(t.date) === k);
function fixedMonthly() {
  const subsL = D.subs.filter(s => s.active);
  const bills = subsL.filter(s => s.kind === 'fatura').reduce((a, s) => a + subMonthly(s), 0);
  const subs = subsL.filter(s => s.kind === 'abonelik').reduce((a, s) => a + subMonthly(s), 0);
  const planned = num(D.set.budget) > 0;
  const debt = planned ? num(D.set.budget) : DB().filter(d => d.bal > 0.5).reduce((a, d) => a + tl0(minOf(d), d.cur), 0);
  // birikim sadece kullanıcı birikime gerçekten para koyduysa hesaba girer
  const sav = D.sav.log.some(e => e.type === 'in') && num(D.sav.monthly) > 0 ? tl0(num(D.sav.monthly), D.sav.cur) : 0;
  return {bills, subs, debt, planned, sav, all:bills + subs + debt + sav};
}
function safeCalc() {
  const k = mkey(), now = new Date();
  const txs = monthTx(k), gel = txs.filter(x => x.type === 'gelir');
  // maaş Ayarlar'daki aylık gelirle aynı şey; onun dışındaki gelirler üstüne eklenir
  const income = num(D.bud.income) > 0 ? num(D.bud.income) + gel.filter(x => x.cat !== 'maas').reduce((a, x) => a + x.amt, 0) : gel.reduce((a, x) => a + x.amt, 0);
  const spent = txs.filter(x => x.type === 'gider' && !x.sub).reduce((a, x) => a + x.amt, 0);
  const fx = fixedMonthly(), daysLeft = dim(now.getFullYear(), now.getMonth()) - now.getDate() + 1;
  const left = income - fx.all - spent;
  return {income, fx, spent, daysLeft, left, perDay:left / daysLeft};
}
function safeHTML(withBtn) {
  const c = safeCalc();
  if (!c.income) return `<div class="safe-empty"><h2>Bu ay</h2><span>Aylık gelirini yaz. Borç ödemelerini, faturaları ve harcamalarını düşüp ay sonuna ne kadar kaldığını göstereyim.</span><a class="cta" href="#ayar">Gelirimi yaz →</a></div>`;
  const row = (l, v, sub) => v ? `<li><span>${l}${sub ? `<small>${sub}</small>` : ''}</span><b>${v > 0 ? '+' : '−'}${money(Math.abs(v))}</b></li>` : '';
  const neg = c.left < 0;
  return `<div class="ch"><h2>Bu ay</h2><span class="sub">Ay sonuna ${c.daysLeft} gün</span></div>
    <ul class="mcalc">${row('Gelir', c.income)}${row('Borç ödemeleri', -c.fx.debt, c.fx.planned ? 'planındaki tutar' : 'asgari ve taksitler')}${row('Faturalar', -c.fx.bills)}${row('Abonelikler', -c.fx.subs)}${row('Birikim', -c.fx.sav)}${row('Harcamaların', -c.spent, 'bu ay şu ana kadar')}
    <li class="tot"><span>${neg ? 'Açık' : 'Kalan'}</span><b class="${neg ? 'r' : 'g'}">${money(c.left)}</b></li></ul>
    <p class="safe-line">${neg ? 'Bu ay gelirin giderlerine yetmiyor. Borç planındaki tutarı düşürmeyi ya da kullanmadığın abonelikleri iptal etmeyi düşün.' : `Ay sonuna kadar günde en fazla <b>${money(c.perDay)}</b> harcayabilirsin.`}</p>
    ${withBtn ? '<button class="sm wide" data-act="quick-gider">+ Harcama ekle</button>' : ''}`;
}
function catOver() {
  const sp = {}; for (const t of monthTx(mkey()).filter(x => x.type === 'gider')) sp[t.cat] = (sp[t.cat] || 0) + t.amt;
  return CATS.filter(c => num(D.bud.cats[c.k]) > 0 && sp[c.k] > num(D.bud.cats[c.k])).map(c => ({n:c.n, spent:sp[c.k], lim:num(D.bud.cats[c.k])}));
}
let HL = 'all';
function renderHarcama() {
  $('spendHero').innerHTML = safeHTML(false);
  const txs = monthTx(mkey()), gid = txs.filter(t => t.type === 'gider');
  const spent = gid.reduce((a, t) => a + t.amt, 0);
  const prevSame = (() => { const d = new Date(); const day = pad(d.getDate()); return monthTx(mkey(-1)).filter(t => t.type === 'gider' && t.date.slice(8) <= day).reduce((a, t) => a + t.amt, 0); })();
  $('hSpent').textContent = mm(spent);
  const todaySp = gid.filter(t => t.date === today()).reduce((a, t) => a + t.amt, 0);
  const diff = prevSame ? Math.round((spent / prevSame - 1) * 100) : null;
  $('hPnl').innerHTML = `<span class="u">Bugün</span> <b>${mm(todaySp)}</b>${diff !== null ? ` <span class="sub">·</span> <span class="u">geçen ayın aynı gününe göre</span> <b class="${diff > 0 ? 'r' : 'g'}">${diff > 0 ? '+' : '−'}%${Math.abs(diff)}</b>` : ''}`;
  // günlük birikimli harcama grafiği
  const now = new Date(), days = now.getDate(); let acc = 0; const pts = [];
  for (let i = 1; i <= days; i++) { const k = `${mkey()}-${pad(i)}`; acc += gid.filter(t => t.date === k).reduce((a, t) => a + t.amt, 0); pts.push(acc); }
  const mx = Math.max(1, ...pts);
  $('hSpark').innerHTML = pts.length > 1 && acc ? `<path class="up" d="${pts.map((v, i) => `${i ? 'L' : 'M'}${(i * 114 / (pts.length - 1) + 3).toFixed(1)} ${(44 - v / mx * 38).toFixed(1)}`).join('')}"/>` : '';
  // form
  $('txType').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === TXT));
  const cats = TXT === 'gider' ? CATS : INCATS;
  if (!cats.some(c => c.k === TXC)) TXC = cats[0].k;
  $('txCats').innerHTML = cats.map(c => `<button type="button" class="chip ${c.k === TXC ? 'on' : ''}" data-cat="${c.k}" style="--c:${c.c}"><i></i>${esc(c.n)}</button>`).join('');
  if (!$('txDate').value) $('txDate').value = today();
  // kategoriler: dağılım çubuğu + bütçe çubukları
  const sp = {}; for (const t of gid) sp[t.cat] = (sp[t.cat] || 0) + t.amt;
  const rows = CATS.filter(c => sp[c.k] || num(D.bud.cats[c.k])).sort((a, b) => (sp[b.k] || 0) - (sp[a.k] || 0));
  $('hAlloc').hidden = !rows.length;
  $('hAbar').innerHTML = rows.filter(c => sp[c.k]).map(c => `<i style="flex:${sp[c.k]};background:${c.c}"></i>`).join('');
  $('catBars').innerHTML = rows.map(c => {
    const s2 = sp[c.k] || 0, l = num(D.bud.cats[c.k]), w = l ? Math.min(100, s2 / l * 100) : s2 / (spent || 1) * 100, over = l && s2 > l;
    return `<div class="cbar"><div class="cl"><span><i style="background:${c.c}"></i>${esc(c.n)}</span><b class="${over ? 'r' : ''}">${mm(s2)}${l ? ` <small>/ ${mm(l)}</small>` : ''}</b></div><div class="ctrack"><div style="width:${w}%;background:${over ? 'var(--red)' : c.c}"></div></div></div>`;
  }).join('') + '<p class="note">Kategorilere aylık sınır koymak için <b>Bütçe</b> düğmesine dokun.</p>';
  // hareketler
  $('hTabs').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.l === HL));
  const list = txs.filter(t => HL === 'all' || (HL === 'oto' ? t.auto || t.sub : t.type === HL)).sort((a, b) => b.date.localeCompare(a.date) || (b.id > a.id ? 1 : -1));
  const byDay = {}; for (const t of list) (byDay[t.date] ||= []).push(t);
  $('txList').innerHTML = list.length ? Object.entries(byDay).map(([d, ts]) => `<div class="dayh">${d === today() ? 'Bugün' : fdate(d)}<span>${mm(ts.filter(t => t.type === 'gider').reduce((a, t) => a + t.amt, 0))}</span></div>${ts.map(t => {
    const c = catOf(t.cat);
    return `<div class="lrow nob tx"><span class="av ic" style="background:${c.c}">${esc(c.n.slice(0, 1))}</span><div class="lt"><b>${esc(t.note || c.n)}</b><span>${esc(c.n)}${t.auto ? ' · otomatik' : ''}</span></div><div class="la"><b class="${t.type === 'gider' ? '' : 'g'}">${t.type === 'gider' ? '−' : '+'}${mm(t.amt)}</b><button class="xdel" data-txdel="${t.id}" aria-label="Sil">×</button></div></div>`;
  }).join('')}`).join('') : `<p class="empty">${HL === 'all' ? 'Bu ay henüz hareket yok. Yukarıdaki <b>Gider</b> düğmesiyle ilk harcamanı ekle.' : 'Bu grupta hareket yok.'}</p>`;
}
function openTx(type) { TXT = type; $('txForm').hidden = false; renderHarcama(); $('txForm').scrollIntoView({block:'center'}); setTimeout(() => $('txAmt').focus(), 80); }
function editBudgets() {
  dialog('Kategori bütçeleri', `<p class="note">Her kategori için aylık üst sınır yaz. Boş bırakılan kategoride sınır olmaz. Aşınca Özet'te uyarırım.</p><div class="grid2">${CATS.map(c => `<div><label for="bc-${c.k}">${esc(c.n)}</label><input id="bc-${c.k}" name="${c.k}" type="number" inputmode="decimal" min="0" step="100" value="${num(D.bud.cats[c.k]) || ''}"></div>`).join('')}</div>`,
    [{label:'Vazgeç', cls:'ghost'}, {label:'Kaydet', v:'ok'}], (v, f) => { for (const c of CATS) D.bud.cats[c.k] = num(f.elements[c.k].value); commit(); toast('Bütçeler kaydedildi'); });
}

// ---------- TAKVİM ----------
let CAL = 0, CALDAY = null;
function eventsOn(date) {
  const y = date.getFullYear(), m = date.getMonth(), dd = date.getDate(), out = [];
  for (const d of DB().filter(x => x.bal > 0.5 && x.due)) if (occ(y, m, d.due).getDate() === dd) out.push({k:'d', t:`${d.bank} ${d.name || TYPES[d.type]}`, a:money(minOf(d), d.cur)});
  for (const s of D.subs.filter(x => x.active)) {
    if (s.per === 'yil' && (num(s.mon) || 1) - 1 !== m) continue;
    if (occ(y, m, s.day || 1).getDate() === dd) out.push({k:s.kind === 'fatura' ? 'f' : 'a', t:s.name, a:money(num(s.amt), s.cur)});
  }
  const sp = D.tx.filter(t => t.date === iso(date) && t.type === 'gider' && !t.sub).reduce((a, t) => a + t.amt, 0);
  if (sp) out.push({k:'g', t:'Harcamalar', a:money(sp)});
  return out;
}
function renderTakvim() {
  const base = new Date(); base.setDate(1); base.setMonth(base.getMonth() + CAL);
  const y = base.getFullYear(), m = base.getMonth();
  $('calTitle').textContent = `${MONTHS[m]} ${y}`;
  const first = (new Date(y, m, 1).getDay() + 6) % 7, n = dim(y, m), t = today();
  let h = ['Pt','Sa','Ça','Pe','Cu','Ct','Pz'].map(d => `<span class="wd">${d}</span>`).join('');
  for (let i = 0; i < first; i++) h += '<span></span>';
  for (let d = 1; d <= n; d++) {
    const dt = new Date(y, m, d), ev = eventsOn(dt), k = iso(dt);
    const kinds = [...new Set(ev.map(e => e.k))];
    h += `<button class="cd ${k === t ? 'today' : ''} ${k === CALDAY ? 'sel' : ''}" data-calday="${k}"><span>${d}</span><span class="dots">${kinds.map(x => `<i class="dot ${x}"></i>`).join('')}</span></button>`;
  }
  $('cal').innerHTML = h;
  const sel = CALDAY && ym(CALDAY) === `${y}-${pad(m + 1)}` ? CALDAY : (ym(t) === `${y}-${pad(m + 1)}` ? t : `${y}-${pad(m + 1)}-01`);
  const ev = eventsOn(parseD(sel));
  $('calDayT').textContent = sel === t ? 'Bugün' : fdate(sel);
  $('calDay').innerHTML = ev.length ? `<ul class="log">${ev.map(e => `<li><span><i class="dot ${e.k}"></i> ${esc(e.t)}</span><b>${esc(e.a)}</b></li>`).join('')}</ul>` : '<p class="empty">Bu gün için kayıt yok.</p>';
}

// ---------- RAPOR ----------
let REP = 0;
function monthStats(k) {
  const txs = monthTx(k);
  const gTx = txs.filter(t => t.type === 'gelir').reduce((a, t) => a + t.amt, 0);
  const est = !gTx && num(D.bud.income) > 0 && txs.length > 0, gelir = est ? num(D.bud.income) : gTx;
  const gider = txs.filter(t => t.type === 'gider').reduce((a, t) => a + t.amt, 0);
  const borc = D.pays.filter(p => p.kind !== 'skip' && ym(p.date) === k).reduce((a, p) => { const d = D.debts.find(x => x.id === p.debt); return a + (d && d.type === 'alacak' ? 0 : tl0(p.amt, d ? d.cur : 'TRY')); }, 0);
  const cats = {}; for (const t of txs.filter(x => x.type === 'gider')) cats[t.cat] = (cats[t.cat] || 0) + t.amt;
  const savIn = D.sav.log.filter(e => ym(e.date) === k).reduce((a, e) => a + (e.type === 'in' ? 1 : -1) * tl0(e.amt, D.sav.cur), 0);
  const skips = D.pays.filter(p => p.kind === 'skip' && ym(p.date) === k).length;
  return {gelir, est, gider, borc, cats, savIn, skips, net:gelir - gider - borc};
}
function renderRapor() {
  const k = mkey(REP), pk = mkey(REP - 1), s = monthStats(k), p = monthStats(pk);
  $('repTitle').textContent = mlabel(k);
  const diff = p.gider ? Math.round((s.gider / p.gider - 1) * 100) : null;
  const cats = Object.entries(s.cats).sort((a, b) => b[1] - a[1]), max = Math.max(1, ...cats.map(c => c[1]));
  const top = cats[0];
  $('report').innerHTML = `<div class="hero slim"><div class="sub">${mlabel(k)} net durum</div><div class="big ${s.net < 0 ? 'negbig' : ''}">${money(s.net)}</div>
      <div class="split"><span><b class="g">${money(s.gelir)}</b>${s.est ? 'gelir (Ayarlar\'daki)' : 'gelir'}</span><span><b>${money(s.gider)}</b>harcama</span><span><b>${money(s.borc)}</b>borç ödemesi</span></div></div>
    <div class="card"><h2>Öne çıkanlar</h2><ul class="facts">
      ${diff !== null ? `<li>Harcaman geçen aya göre <b class="${diff > 0 ? 'r' : 'g'}">%${Math.abs(diff)} ${diff > 0 ? 'arttı' : 'azaldı'}</b>.</li>` : ''}
      ${top ? `<li>En çok <b>${esc(catOf(top[0]).n)}</b> için harcadın: ${money(top[1])}.</li>` : '<li>Bu ay için harcama kaydı yok.</li>'}
      ${s.borc ? `<li>Borçlarına <b>${money(s.borc)}</b> ödedin.</li>` : ''}
      ${s.skips ? `<li class="r">${s.skips} ödeme ertelendi.</li>` : ''}
      ${s.savIn ? `<li>Birikimine <b>${money(s.savIn)}</b> ${s.savIn > 0 ? 'ekledin' : 'eksildi'}.</li>` : ''}
    </ul></div>
    <div class="card"><h2>Kategoriler</h2>${cats.length ? cats.map(([c, v]) => `<div class="cbar"><div class="cl"><span><i style="background:${catOf(c).c}"></i>${esc(catOf(c).n)}</span><b>${money(v)} <small>%${Math.round(v / Math.max(1, s.gider) * 100)}</small></b></div><div class="ctrack"><div style="width:${v / max * 100}%;background:${catOf(c).c}"></div></div></div>`).join('') : '<p class="empty">Kayıt yok.</p>'}</div>`;
}

// ---------- ROZETLER ----------
function streak() {
  const days = new Set([...D.tx.map(t => t.date), ...D.pays.map(p => p.date)]);
  const d = new Date(); if (!days.has(iso(d))) d.setDate(d.getDate() - 1);
  let n = 0; while (days.has(iso(d)) && n < 999) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
function paidPct() { let st = 0, bl = 0; for (const d of DB()) { st += tl0(d.start || d.bal, d.cur); bl += tl0(d.bal, d.cur); } return st > 0 ? (1 - bl / st) * 100 : 0; }
const BADGES = [
  {id:'ilk', n:'İlk adım', d:'İlk borcunu ekledin', ok:() => DB().length > 0},
  {id:'odeme', n:'İlk ödeme', d:'Bir borç ödemesi kaydettin', ok:() => D.pays.some(p => p.kind !== 'skip')},
  {id:'kayit', n:'Kayıt alışkanlığı', d:'İlk harcamanı kaydettin', ok:() => D.tx.some(t => !t.auto)},
  {id:'seri3', n:'3 günlük seri', d:'3 gün üst üste kayıt tuttun', ok:() => streak() >= 3},
  {id:'seri7', n:'Haftalık seri', d:'7 gün üst üste kayıt tuttun', ok:() => streak() >= 7},
  {id:'seri30', n:'Ay boyu seri', d:'30 gün üst üste kayıt tuttun', ok:() => streak() >= 30},
  {id:'p25', n:'Çeyrek yol', d:'Borcunun %25\'ini ödedin', ok:() => paidPct() >= 25},
  {id:'p50', n:'Yarı yol', d:'Borcunun yarısını ödedin', ok:() => paidPct() >= 50},
  {id:'p75', n:'Son düzlük', d:'Borcunun %75\'ini ödedin', ok:() => paidPct() >= 75},
  {id:'kapandi', n:'Bir borç bitti', d:'Bir borcu tamamen kapattın', ok:() => DB().some(d => d.start > 0 && d.bal <= 0.5)},
  {id:'borcsuz', n:'Borçsuz', d:'Bütün borçlarını kapattın', ok:() => DB().length > 0 && DB().every(d => d.bal <= 0.5)},
  {id:'avci', n:'Abonelik avcısı', d:'Bir aboneliği iptal ettin', ok:() => D.stats.cancelled > 0},
  {id:'plan', n:'Planlı', d:'Aylık borç bütçesi belirledin', ok:() => num(D.set.budget) > 0},
  {id:'birikim', n:'Kumbara', d:'Birikimine ilk parayı ekledin', ok:() => D.sav.log.some(e => e.type === 'in')},
  {id:'hedef', n:'Hedefe ulaştın', d:'Birikim hedefini tamamladın', ok:() => num(D.sav.target) > 0 && savBal() >= num(D.sav.target)},
  {id:'temiz', n:'Ertelemesiz 3 ay', d:'Son 3 ayda hiç ödeme ertelemedin', ok:() => D.pays.filter(p => p.kind !== 'skip').length >= 3 && !D.pays.some(p => p.kind === 'skip' && p.date >= mkey(-2))},
  {id:'butce', n:'Bütçe ustası', d:'Geçen ay hiçbir kategori sınırını aşmadın', ok:() => { const c = monthStats(mkey(-1)).cats; const lims = CATS.filter(x => num(D.bud.cats[x.k]) > 0); return lims.length > 0 && D.tx.some(t => ym(t.date) === mkey(-1)) && lims.every(x => (c[x.k] || 0) <= num(D.bud.cats[x.k])); }}];
function checkBadges(silent) {
  const fresh1 = BADGES.filter(b => !D.badges[b.id] && b.ok());
  for (const b of fresh1) D.badges[b.id] = today();
  if (fresh1.length && !silent) toast(fresh1.length === 1 ? `Yeni rozet: ${fresh1[0].n}` : `${fresh1.length} yeni rozet kazandın!`);
  return fresh1.length;
}
function renderBasari() {
  const st = streak(), got = BADGES.filter(b => D.badges[b.id]).length;
  $('badgeCount').textContent = `${got}/${BADGES.length} rozet · ${st} günlük seri`;
  $('badges').innerHTML = `<div class="hero slim"><div class="sub">Kayıt serin</div><div class="big">${st} gün</div><div class="finish">${st ? 'Her gün bir harcama ya da ödeme kaydet, seri bozulmasın.' : 'Bugün bir harcama ya da ödeme kaydederek seriye başla.'}</div></div>
    <div class="bgrid">${BADGES.map(b => `<div class="badge ${D.badges[b.id] ? 'on' : ''}"><span class="medal"><svg viewBox="0 0 24 24"><path d="M12 2l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 15.6 6.6 18.5l1.2-6L3.3 8.3l6.1-.7z"/></svg></span><b>${esc(b.n)}</b><span>${esc(b.d)}</span>${D.badges[b.id] ? `<small>${fdate(D.badges[b.id])}</small>` : ''}</div>`).join('')}</div>`;
}

// ---------- ALACAKLAR ----------
function renderOwed() {
  const os = D.debts.filter(d => d.type === 'alacak');
  if (!os.length) { $('owedList').innerHTML = DB().length ? `<div class="pad-x"><button class="ghost wide" data-act="addowed">+ Birinden alacağın varsa ekle</button></div>` : ''; return; }
  const tot = os.reduce((a, d) => a + tl0(d.bal, d.cur), 0);
  $('owedList').innerHTML = `<div class="bank owed"><h3>Bana borçlu olanlar · ${money(tot)}</h3>${os.map(debtHTML).join('')}<button class="ghost sm" data-act="addowed" style="margin-top:8px">+ Alacak ekle</button></div>`;
}

// ---------- HIZLI EKLE ----------
function quickAdd() {
  dialog('Ne eklemek istersin?', `<div class="qgrid">
    <button type="button" class="q" data-q="gider"><b>Harcama</b><span>Market, yol, yemek…</span></button>
    <button type="button" class="q" data-q="gelir"><b>Gelir</b><span>Maaş, ek gelir</span></button>
    <button type="button" class="q" data-q="odeme"><b>Borç ödemesi</b><span>Karta, krediye</span></button>
    <button type="button" class="q" data-q="fatura"><b>Fatura ödedim</b><span>Elektrik, su, kira…</span></button>
    <button type="button" class="q" data-q="borc"><b>Yeni borç</b><span>Kart, kredi, kişi</span></button>
    <button type="button" class="q" data-q="abone"><b>Abonelik</b><span>Netflix, Spotify…</span></button></div>`, [{label:'Kapat', cls:'ghost'}], null);
}
function chooseFrom(title, items, fn) {
  if (!items.length) { toast('Önce eklemen gereken bir kayıt yok.'); return; }
  dialog(title, `<div class="pick">${items.map(i => `<button type="button" class="q" data-pick="${i.id}"><b>${esc(i.n)}</b><span>${esc(i.s)}</span></button>`).join('')}</div>`, [{label:'Vazgeç', cls:'ghost'}], null);
  chooseFrom.fn = fn;
}
$('dlgB').addEventListener('click', e => {
  const q = e.target.closest('[data-q]'), pk = e.target.closest('[data-pick]');
  if (pk) { closeDlg(); chooseFrom.fn(pk.dataset.pick); return; }
  if (!q) return;
  closeDlg(); quickDo(q.dataset.q);
});
function quickDo(v) {
  if (v === 'gider' || v === 'gelir') { location.hash = 'harcama'; setTimeout(() => openTx(v), 60); }
  else if (v === 'alacak') { editDebt(null); $('fType').value = 'alacak'; $('fType').onchange(); }
  else if (['plan','rapor','takvim'].includes(v)) location.hash = v;
  else if (v === 'odeme') chooseFrom('Hangi borca ödeme?', D.debts.filter(d => d.bal > 0.5).map(d => ({id:d.id, n:`${d.bank} ${d.name || ''}`, s:`Kalan ${money(d.bal, d.cur)}`})), payDebt);
  else if (v === 'fatura') chooseFrom('Hangi fatura?', D.subs.filter(s => s.kind === 'fatura' && s.active).map(s => ({id:s.id, n:s.name, s:money(num(s.amt), s.cur)})), billPay);
  else if (v === 'borc') editDebt(null);
  else if (v === 'abone') editSub(null);
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-qa]'); if (b && D) { quickDo(b.dataset.qa); return; }
  const l = e.target.closest('#lstTabs button'); if (l) { LST = l.dataset.l; renderOzet(); }
  const t2 = e.target.closest('#bTabs button'); if (t2) { BL = t2.dataset.l; renderBorc(); }
  const t3 = e.target.closest('#aTabs button'); if (t3) { AL = t3.dataset.l; renderAbone(); }
  const t4 = e.target.closest('#hTabs button'); if (t4) { HL = t4.dataset.l; renderHarcama(); }
  const qh = e.target.closest('[data-qh]'); if (qh && D) openTx(qh.dataset.qh);
  const qs = e.target.closest('[data-qs]'); if (qs && D) { editSub(null); $('sKind').value = qs.dataset.qs; }
});
$('eye').onclick = () => { D.set.hide = !D.set.hide; save(); renderOzet(); };
$('curb').onclick = () => { const order = ['TRY', 'USD', 'EUR', 'XAU'].filter(c => c === 'TRY' || rate(c)); OVCUR = order.at((order.indexOf(OVCUR) + 1) % order.length); renderOzet(); };
$('hMore').onclick = () => { const h = !$('spendHero').hidden; $('spendHero').hidden = h; $('hMore').setAttribute('aria-expanded', !h); };
$('txCancel').onclick = () => { $('txForm').hidden = true; };
$('ovMore').onclick = () => { const h = !$('safeCard').hidden; $('safeCard').hidden = h; $('ovMore').setAttribute('aria-expanded', !h); };

// ---------- genel ----------
function render() {
  if (!D) return;
  checkBadges(false); rateLine(); renderOzet(); renderPlan(); renderBorc(); renderBirikim(); renderHesap(); renderAyar(); renderHarcama(); renderAbone(); renderTakvim(); renderRapor(); renderBasari();
}
function commit() { save(); render(); }
function showTab(t) {
  const m = /^hesap-(kredi|avans|asgari)$/.exec(t);
  if (m) { t = 'hesap'; if (D) { D.set.calc = m[1]; save(); renderHesap(); } }
  if (!['ozet','borc','plan','birikim','daha','hesap','ayar','harcama','abone','takvim','rapor','basari'].includes(t)) t = 'ozet';
  const nav = {hesap:'daha', ayar:'daha', birikim:'daha', takvim:'daha', basari:'daha', plan:'borc', rapor:'harcama'}[t] || t;
  $('fab').hidden = ['ayar','hesap'].includes(t);
  document.querySelectorAll('.tab').forEach(s => s.hidden = s.id !== 't-' + t);
  document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.t === nav));
  scrollTo(0, 0);
}

// olaylar
$('tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { if (location.hash !== '#' + b.dataset.t) location.hash = b.dataset.t; else showTab(b.dataset.t); } });
addEventListener('hashchange', () => showTab(location.hash.slice(1)));
document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || !D) return;
  if (b.dataset.toggle) { const id = b.dataset.toggle; OPEN.has(id) ? OPEN.delete(id) : OPEN.add(id); renderBorc(); }
  else if (b.dataset.pay) payDebt(b.dataset.pay);
  else if (b.dataset.skip) skipDebt(b.dataset.skip);
  else if (b.dataset.edit) editDebt(b.dataset.edit);
  else if (b.dataset.undo) undoPay(b.dataset.undo);
  else if (b.dataset.sundo) { const e2 = D.sav.log.find(x => x.id === b.dataset.sundo); dialog('Hareket silinsin mi?', `<p>${fdate(e2.date)} · ${money(e2.amt, D.sav.cur)}</p>`, [{label:'Vazgeç', cls:'ghost'}, {label:'Sil', cls:'red', v:'y'}], v => { if (v === 'y') { D.sav.log = D.sav.log.filter(x => x.id !== e2.id); commit(); } }); }
  else if (b.dataset.act === 'add') editDebt(null);
  else if (b.dataset.act === 'sample') loadSample();
  else if (b.dataset.act === 'skipwelcome') { D.set.welcomed = true; commit(); }
  else if (b.dataset.act === 'addowed') { editDebt(null); $('fType').value = 'alacak'; $('fType').onchange(); }
  else if (b.dataset.act === 'quick-gider') quickDo('gider');
  else if (b.dataset.subedit) editSub(b.dataset.subedit);
  else if (b.dataset.subnew) editSub(null, b.dataset.subnew);
  else if (b.dataset.billpay) billPay(b.dataset.billpay);
  else if (b.dataset.txdel) { const t = D.tx.find(x => x.id === b.dataset.txdel); dialog('Kayıt silinsin mi?', `<p>${fdate(t.date)} · ${esc(t.note || catOf(t.cat).n)} · ${money(t.amt)}</p>`, [{label:'Vazgeç', cls:'ghost'}, {label:'Sil', cls:'red', v:'y'}], v => { if (v === 'y') { D.tx = D.tx.filter(x => x.id !== t.id); commit(); } }); }
  else if (b.dataset.cat) { TXC = b.dataset.cat; renderHarcama(); }
  else if (b.dataset.calday) { CALDAY = b.dataset.calday; renderTakvim(); }
});
$('txType').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { TXT = b.dataset.v; renderHarcama(); } });
$('txForm').addEventListener('submit', e => {
  e.preventDefault(); const amt = num($('txAmt').value);
  if (!(amt > 0)) { toast('Tutar yaz'); $('txAmt').focus(); return; }
  D.tx.push({id:uid(), type:TXT, amt, cat:TXC, date:$('txDate').value || today(), note:$('txNote').value.trim()});
  $('txAmt').value = ''; $('txNote').value = ''; $('txForm').hidden = true; D.set.welcomed = true; commit();
  const c = safeCalc(); toast(TXT === 'gider' ? (c.income ? `Kaydedildi. Bu ay kalan ${money(c.left)}` : 'Harcama kaydedildi') : 'Gelir kaydedildi');
});
$('budEdit').onclick = editBudgets;
$('addSub').onclick = () => editSub(null);
$('fab').onclick = quickAdd;
$('calPrev').onclick = () => { CAL--; CALDAY = null; renderTakvim(); }; $('calNext').onclick = () => { CAL++; CALDAY = null; renderTakvim(); };
$('repPrev').onclick = () => { REP--; renderRapor(); }; $('repNext').onclick = () => { if (REP < 0) { REP++; renderRapor(); } };
$('income').addEventListener('input', e => { D.bud.income = num(e.target.value); save(); renderOzet(); renderHarcama(); });
$('addDebt').onclick = () => editDebt(null);
$('budget').addEventListener('input', e => { D.set.budget = num(e.target.value); save(); renderOzet(); renderPlan(); });
$('strat').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { D.set.strat = b.dataset.v; commit(); } });
$('sIn').onclick = () => savMove('in'); $('sOut').onclick = () => savMove('out');
for (const [id, k, isNum] of [['gName','name'],['gCur','cur'],['gTarget','target',1],['gMonthly','monthly',1]])
  $(id).addEventListener('input', e => { D.sav[k] = isNum ? num(e.target.value) : e.target.value; save(); renderBirikim(); renderOzet(); });
$('t-hesap').addEventListener('input', () => renderHesap());
$('t-hesap').addEventListener('change', e => { if (e.target.tagName === 'SELECT') renderHesap(); });
for (const id of ['kTut','kCur','kAylik','kHedef','kFaiz','kVergi']) $(id).addEventListener(id === 'kCur' || id === 'kVergi' ? 'change' : 'input', e => { if (e.target.id === 'kAylik') $('kHedef').value = ''; calcKapat(); });
for (const c of ['USD','EUR','XAU']) $('r' + c).addEventListener('input', e => { D.set.rates[c] = num(e.target.value) || null; D.set.rates.at = Date.now(); D.set.rates.src = 'elle girildi'; save(); rateLine(); renderOzet(); renderPlan(); renderBorc(); });
$('rFetch').onclick = () => fetchRates(false);
document.querySelectorAll('[data-o]').forEach(i => i.addEventListener('input', () => { O()[i.dataset.o] = num(i.value); save(); render(); }));
$('oReset').onclick = () => { D.set.o = {...DEF_O}; commit(); toast('Oranlar varsayılana döndü'); };
$('pinSet').onclick = setPin;
$('pinOff').onclick = () => dialog("PIN'i kaldır", '<p>Veriler şifresiz saklanacak ve uygulama açılışta PIN sormayacak.</p>', [{label:'Vazgeç', cls:'ghost'}, {label:'Kaldır', cls:'red', v:'y'}], v => { if (v === 'y') { KEY = null; SALT = null; save(); renderAyar(); toast('PIN kaldırıldı'); } });
$('nOn').addEventListener('change', async e => {
  if (e.target.checked && 'Notification' in window && Notification.permission !== 'granted') {
    let p = 'denied'; try { p = await Notification.requestPermission(); } catch (er) {}
    if (p !== 'granted') { e.target.checked = false; toast(IN_FRAME ? 'Önizlemede bildirim izni verilemez. Yüklenen uygulamada çalışır.' : 'Bildirim izni verilmedi. Telefon ayarlarından açabilirsin.'); return; }
  }
  D.set.notif.on = e.target.checked; D.set.notif.last = ''; save(); notifyDue();
});
$('nDays').addEventListener('input', e => { D.set.notif.days = Math.max(0, Math.min(15, Math.round(num(e.target.value)))); save(); renderOzet(); });
$('ics').onclick = makeICS;
$('bExport').onclick = () => download(`borcsuz-yedek-${today()}.json`, JSON.stringify(D, null, 1), 'application/json');
$('bCopy').onclick = async () => { try { await navigator.clipboard.writeText(JSON.stringify(D)); toast('Yedek panoya kopyalandı. Güvenli bir yere yapıştır.'); } catch (e) { toast('Kopyalanamadı.'); } };
$('bImport').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { const x = JSON.parse(await f.text()); if (!Array.isArray(x.debts)) throw 0;
    dialog('Yedek yüklensin mi?', `<p>${x.debts.length} borç ve ${(x.pays || []).length} kayıt yüklenecek. Şu anki veriler silinir.</p>`, [{label:'Vazgeç', cls:'ghost'}, {label:'Yükle', v:'y'}], v => { if (v === 'y') { D = normalize(x); commit(); toast('Yedek yüklendi'); } });
  } catch (er) { toast('Bu dosya bir Borçsuz yedeği değil.'); }
});
$('wipe').onclick = () => dialog('Her şey silinsin mi?', '<p>Bütün borçlar, ödemeler, birikim ve ayarlar silinir. Geri alınamaz.</p>', [{label:'Vazgeç', cls:'ghost'}, {label:'Her şeyi sil', cls:'red', v:'y'}], v => { if (v === 'y') { KEY = null; SALT = null; D = fresh(); commit(); toast('Tüm veriler silindi'); } });

function afterOpen() {
  if (postSubs()) save();
  checkBadges(true);
  showTab(location.hash.slice(1) || 'ozet');
  render();
  const r = D.set.rates;
  if (!r.at || (r.src !== 'elle girildi' && Date.now() - r.at > 6 * 3600e3)) fetchRates(true);
  notifyDue();
}
function boot() {
  const st = readStore();
  if (st && st.enc) { $('lock').hidden = false; $('lockPin').focus(); return; }
  D = st && st.data ? normalize(st.data) : fresh();
  $('app').hidden = false; afterOpen();
}
if ('serviceWorker' in navigator && !IN_FRAME && location.protocol === 'https:') {
  // yeni sürüm: her açılışta ve uygulamaya geri dönüldüğünde kontrol edilir, gelince sayfa bir kez yenilenir
  const hadCtl = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', {updateViaCache:'none'}).then(reg => {
    addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadCtl || reloaded) return; reloaded = true;
    sessionStorage.setItem('borcsuz-upd', '1'); location.reload();
  });
  if (sessionStorage.getItem('borcsuz-upd')) { sessionStorage.removeItem('borcsuz-upd'); setTimeout(() => toast('Yeni sürüm yüklendi'), 600); }
}
boot();
}
