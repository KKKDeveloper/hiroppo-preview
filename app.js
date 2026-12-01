'use strict';
// ひろってポイント（試作）の画面。データはサーバーに置き、この画面は表示と送信だけを受け持つ。

const ARRIVE_M = 40;   // 目的地に着いたとみなす距離（m）
const STRIDE_M = 0.7;  // 歩幅（歩数センサーが使えないときの推定用）

const TABS = {
  participant: [['home', 'ホーム'], ['walk', '散歩'], ['report', '投稿'], ['exchange', '交換'], ['history', '履歴']],
  shop: [['shopRedeem', 'クーポン'], ['shopRewards', '商品']],
  admin: [['adminUsers', '利用者'], ['adminRewards', '商品'], ['adminStats', '集計']],
};
const ROLE_NAME = { participant: '参加者', shop: '協力店', admin: '運営' };

let me = null;       // /api/me の結果
let current = null;  // いま開いているタブ

// ---------- 小さな部品 ----------
const $ = (id) => document.getElementById(id);
function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, '');
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  for (const c of kids) if (c != null) n.append(c); // 文字はテキストとして入れる（HTMLとして解釈しない）
  return n;
}
// データの読み書きは、スプレッドシートの Apps Script（config.js の apiUrl）へ送る。
// 画面の各所は従来の「/api/...」の書き方のまま呼び、ここで Apps Script の操作名に読み替える。
const CFG = window.HIROPPO_CONFIG || {};
const TOKEN_KEY = 'hiroppo-token';
const ROUTES = [
  [/^\/api\/config$/, 'config'], [/^\/api\/me$/, 'me'],
  [/^\/api\/auth\/login$/, 'login'], [/^\/api\/auth\/google$/, 'google'], [/^\/api\/auth\/logout$/, 'logout'],
  [/^\/api\/reports$/, 'report'], [/^\/api\/walks$/, 'walk'], [/^\/api\/rewards$/, 'rewards'], [/^\/api\/exchange$/, 'exchange'],
  [/^\/api\/shop\/redeem$/, 'redeem'], [/^\/api\/shop\/rewards$/, 'shopRewards'],
  [/^\/api\/admin\/users$/, 'adminUsers', 'adminCreateUser'],
  [/^\/api\/admin\/users\/(\d+)\/reset-password$/, 'adminResetPassword'],
  [/^\/api\/admin\/users\/(\d+)\/update$/, 'adminUpdateUser'],
  [/^\/api\/admin\/rewards$/, 'adminRewards', 'adminAddReward'],
  [/^\/api\/admin\/rewards\/(\d+)\/toggle$/, 'adminToggleReward'],
  [/^\/api\/admin\/stats$/, 'adminStats'],
];
async function api(path, body) {
  let action = null, id;
  for (const [re, getName, postName] of ROUTES) {
    const m = re.exec(path);
    if (m) { action = body !== undefined && postName ? postName : getName; id = m[1] ? Number(m[1]) : undefined; break; }
  }
  if (!action) throw new Error('画面の呼び出しが正しくありません。');
  if (action === 'config') return { googleClientId: CFG.googleClientId || null };
  if (!CFG.apiUrl) throw new Error('接続先がまだ設定されていません（config.js）。');
  const payload = { ...(body || {}), action, token: localStorage.getItem(TOKEN_KEY) || undefined };
  if (id !== undefined) payload.id = id;
  let out;
  // 大勢が同時に使うと断られることがある。何度送っても結果が変わらない操作だけ、間をあけて自動で送り直す
  const canRetry = ['report', 'login', 'me'].includes(action);
  for (let n = 0; ; n++) {
    out = null;
    try {
      const res = await fetch(CFG.apiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), redirect: 'follow' });
      out = await res.json();
    } catch (_) { /* 通信の失敗、または混雑でGoogleがエラー画面を返した */ }
    if (out && out.status !== 503) break;
    if (!canRetry || n >= (action === 'me' ? 1 : 4) || navigator.onLine === false) break;
    if (action === 'report') payload.retry = true;
    await new Promise((r) => setTimeout(r, 1500 * (n + 1) + Math.random() * 3000));
  }
  if (!out) throw new Error('通信に失敗しました。電波のよい所でやり直してください。');
  if (!out.ok) {
    if (out.status === 401) localStorage.removeItem(TOKEN_KEY);
    const e = new Error(out.error || '通信に失敗しました。');
    e.status = out.status;
    throw e;
  }
  if (out.data && out.data.token) localStorage.setItem(TOKEN_KEY, out.data.token);
  if (action === 'logout') localStorage.removeItem(TOKEN_KEY);
  return out.data;
}
function fmtTime(iso) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function busy(btn, on) { if (btn) btn.disabled = on; }

// ---------- 画面切り替え ----------
function setupNav(role) {
  const nav = $('tabs');
  const list = TABS[role] || [];
  nav.style.setProperty('--n', list.length);
  nav.replaceChildren(...list.map(([id, label]) => el('button', { 'data-go': id, onclick: () => go(id) }, label)));
  nav.hidden = !list.length;
}
function go(tab) {
  current = tab;
  document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('active', s.id === `tab-${tab}`));
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.go === tab));
  $('logoutBtn').hidden = tab === 'login';
  window.scrollTo(0, 0);
  if (tab !== 'report') stopCam();
  const load = {
    walk: initMap, report: startCam, exchange: loadRewards, history: renderHistory,
    shopRewards: loadShopRewards, adminUsers: loadUsers, adminRewards: loadAdminRewards, adminStats: loadStats,
  }[tab];
  if (load) load();
}
document.querySelectorAll('main [data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));

// ---------- ログイン ----------
async function boot() {
  try {
    // この端末にログインの記録が無ければ、サーバーに聞かずにすぐログイン画面を出す
    me = localStorage.getItem(TOKEN_KEY) ? await api('/api/me') : null;
  } catch (e) {
    me = null;
    // 電波が悪いだけのときはログイン画面に戻さない（ログアウトされたように見えるため）
    if (e.status !== 401 && localStorage.getItem(TOKEN_KEY)) return showRetry(e.message);
  }
  $('retryBox').hidden = true;
  $('loginForm').hidden = false;
  if (!me) return showLogin();
  enter();
}
function enter() {
  const role = me.user.role;
  $('hdrSub').textContent = role === 'shop' ? `${me.user.shopName}（協力店）` : `${me.user.displayName}さん（${ROLE_NAME[role]}）`;
  $('hdrPt').hidden = role !== 'participant';
  setupNav(role);
  renderMe();
  go(TABS[role][0][0]);
}
// ログインの返事だけで先に画面を出し、参加者のポイントと履歴は後から読む（往復を1回待たせない）
async function enterFast(user) {
  me = { user, loading: user.role === 'participant' };
  enter();
  if (!me.loading) return;
  const mine = me; // 読み込み中にログアウト・読み直しがあれば me が別物になるので、古い結果で上書きしない
  try {
    const r = await api('/api/me');
    if (me !== mine) return;
    me = r;
    renderMe();
    if (current === 'exchange') loadRewards(); // ポイント不明のまま「不足」と出さない
  } catch (e) {
    if (me !== mine) return;
    me = null;
    if (e.status === 401) showLogin(); else showRetry(e.message);
  }
}
function showRetry(message) {
  showLogin();
  $('loginForm').hidden = true;
  $('googleArea').hidden = true;
  $('retryMsg').textContent = message;
  $('retryBox').hidden = false;
}
$('retryBtn').addEventListener('click', async (e) => {
  busy(e.target, true);
  try { await boot(); } finally { busy(e.target, false); }
});
async function refreshMe() {
  me = await api('/api/me');
  renderMe();
}
function showLogin() {
  setupNav(null);
  $('hdrPt').hidden = true;
  $('hdrSub').textContent = '高校生の探究チーム（試作）';
  go('login');
  setupGoogle();
}
let googleReady = false;
async function setupGoogle() {
  if (googleReady) return;
  const cfg = await api('/api/config').catch(() => ({}));
  if (!cfg.googleClientId) return;
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client';
  s.async = true;
  s.onload = () => {
    /* global google */
    google.accounts.id.initialize({
      client_id: cfg.googleClientId,
      callback: async (r) => {
        try {
          await api('/api/auth/google', { credential: r.credential });
          boot();
        } catch (e) { $('loginError').textContent = e.message; }
      },
    });
    google.accounts.id.renderButton($('gBtn'), { theme: 'outline', size: 'large', text: 'signin_with', locale: 'ja', width: 280 });
    $('googleArea').hidden = false;
    googleReady = true;
  };
  document.head.append(s);
}
$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button');
  $('loginError').textContent = '';
  busy(btn, true);
  btn.textContent = 'ログインしています…';
  try {
    const r = await api('/api/auth/login', { loginId: $('loginId').value.trim(), password: $('loginPw').value });
    $('loginPw').value = '';
    enterFast(r.user);
  } catch (err) {
    $('loginError').textContent = err.message;
  } finally { busy(btn, false); btn.textContent = 'ログイン'; }
});
$('logoutBtn').addEventListener('click', async () => {
  if (walking) stopWalk(false);
  await api('/api/auth/logout', {}).catch(() => {});
  localStorage.removeItem(TOKEN_KEY); // 通信に失敗しても、この端末からは確実にログアウトする
  me = null;
  showLogin();
});

// ---------- 参加者：表示 ----------
function renderMe() {
  if (!me || me.user.role !== 'participant') return;
  if (me.loading) { // 読み込み前に 0 と見せない
    for (const id of ['hdrPoints', 'homePoints', 'homeSteps', 'homePosts']) $(id).textContent = '…';
    return;
  }
  $('hdrPoints').textContent = me.points;
  $('homePoints').textContent = me.points;
  $('homeSteps').textContent = (me.todaySteps + (walking ? shownSteps() : 0)).toLocaleString();
  $('homePosts').textContent = me.todayPosts;
  if (current === 'history') renderHistory();
}
function renderHistory() {
  const hl = $('historyList');
  if (me && me.loading) { hl.replaceChildren(el('p', { class: 'hint' }, '読み込んでいます…')); return; }
  if (!me || !me.history || !me.history.length) { hl.replaceChildren(el('p', { class: 'hint' }, 'まだ記録はありません。')); return; }
  const LABEL = { ok: 'ポイント獲得', unused: '未使用', used: '使用済み', walk: '散歩の記録' };
  hl.replaceChildren(...me.history.map((h) => {
    const amtCls = h.pt > 0 ? 'amt' : h.pt < 0 ? 'amt minus' : 'amt zero';
    const show = h.kind === 'coupon' && h.status === 'unused'
      ? el('button', { class: 'btn outline sm', onclick: () => showCoupon(h.label, '', h.code) }, 'クーポンを出す') : null;
    return el('div', { class: 'item' },
      el('div', { class: 'body' },
        el('span', { class: 'label' }, fmtTime(h.at)),
        el('span', { class: 'ttl' }, h.label),
        el('span', { class: 'pill' }, LABEL[h.status] || ''),
        show),
      el('span', { class: amtCls }, h.pt > 0 ? `+${h.pt}` : h.pt < 0 ? `${h.pt}` : '—'));
  }));
}

// ---------- 参加者：報告 ----------
// アプリの中でカメラを開いて撮る（端末に保存済みの写真は選ばせない）。カメラの仕組みが無いブラウザだけ、端末のカメラアプリに頼る
let shot = null, camStream = null, camSeq = 0;
function setShot(blob) {
  if ($('photoPreview').src) URL.revokeObjectURL($('photoPreview').src);
  shot = blob;
  $('photoPreview').hidden = !blob;
  if (blob) $('photoPreview').src = URL.createObjectURL(blob); else $('photoPreview').removeAttribute('src');
  $('reportSubmit').disabled = !blob;
}
function stopCam() {
  camSeq++; // 起動待ちの途中なら、開いたカメラをすぐ閉じさせる
  if (camStream) camStream.getTracks().forEach((t) => t.stop());
  camStream = null;
  $('camView').srcObject = null;
  $('camView').hidden = true;
  $('camShot').hidden = true;
}
function camFail(msg) { stopCam(); $('camMsg').textContent = msg; $('camStart').textContent = 'カメラを起動する'; $('camStart').hidden = false; }
async function startCam() {
  stopCam();
  setShot(null);
  $('reportError').textContent = '';
  $('camStart').hidden = true;
  const md = navigator.mediaDevices;
  $('photoField').hidden = !!(md && md.getUserMedia);
  $('camMsg').hidden = !$('photoField').hidden;
  if (!md || !md.getUserMedia) { $('photo').value = ''; return; }
  $('camMsg').textContent = 'カメラを準備しています…';
  const seq = camSeq;
  try {
    const st = await md.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false });
    if (seq !== camSeq) { st.getTracks().forEach((t) => t.stop()); return; }
    camStream = st;
    st.getVideoTracks()[0].addEventListener('ended', () => { if (camStream === st) camFail('カメラが止まりました。もう一度起動してください。'); });
    const v = $('camView');
    v.srcObject = st;
    await v.play();
    if (seq !== camSeq) return;
    v.hidden = false;
    $('camMsg').hidden = true;
    $('camShot').hidden = false;
  } catch (e) {
    if (seq !== camSeq) return;
    camFail(e && e.name === 'NotAllowedError' ? 'カメラが許可されていません。ブラウザの設定でこのサイトのカメラを許可してから、もう一度押してください。'
      : e && e.name === 'NotFoundError' ? 'この端末ではカメラが見つかりません。' : 'カメラを開けませんでした。ほかのアプリでカメラを使っていたら閉じて、もう一度押してください。');
    $('camMsg').hidden = false;
  }
}
$('camStart').addEventListener('click', startCam);
$('camShot').addEventListener('click', () => {
  const v = $('camView');
  if (!v.videoWidth) return;
  const c = document.createElement('canvas');
  c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0);
  const seq = camSeq;
  c.toBlob((b) => {
    if (!b || seq !== camSeq) return;
    stopCam();
    setShot(b);
    $('camStart').textContent = '撮り直す';
    $('camStart').hidden = false;
  }, 'image/jpeg', 0.92);
});
// 画面を離れたらカメラを切り、戻ったら（まだ撮っていなければ）開き直す
document.addEventListener('visibilitychange', () => {
  if (current !== 'report' || shot || !$('photoField').hidden) return;
  if (document.hidden) stopCam(); else startCam();
});
$('photo').addEventListener('change', (e) => setShot((e.target.files && e.target.files[0]) || null));
// 写真は長い辺を1280pxまで縮め、JPEGにして送る（通信量を減らし、位置などの付加情報も落とす）
async function toJpeg(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
}
function currentPos() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000 });
  });
}
$('reportForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('reportError');
  const btn = $('reportSubmit');
  const label = btn.textContent;
  err.textContent = '';
  const f = shot;
  if (!f) { err.textContent = '拾ったゴミの写真を撮ってください。'; return; }
  busy(btn, true);
  busy($('camStart'), true);
  btn.textContent = '送っています…（混んでいると1分ほど）';
  try {
    const r = await api('/api/reports', { photo: await toJpeg(f) }); // 位置は取らない・送らない（自宅の場所が分かるおそれがあるため）
    e.target.reset();
    setShot(null);
    await refreshMe();
    $('homeNote').textContent = `投稿しました。+${r.pt}pt もらいました。`;
    go('home');
  } catch (ex) {
    err.textContent = ex.message;
  } finally { btn.textContent = label; btn.disabled = !shot; busy($('camStart'), false); }
});

// ---------- 参加者：交換 ----------
// 商品の絵。goods/ に置いた名前だけを使う（シートに書かれた任意のURLは読み込まない）
const goodsSrc = (k) => (/^[a-z0-9-]{1,30}$/.test(k || '') ? `goods/${k}.svg` : null);
function goodsImg(k) {
  return goodsSrc(k) ? el('img', { class: 'goods', src: goodsSrc(k), alt: '', width: 72, height: 72, onerror: (e) => { e.target.hidden = true; } }) : null;
}
async function loadRewards() {
  const list = await api('/api/rewards').catch(() => []);
  const rl = $('rewardList');
  if (!list.length) { rl.replaceChildren(el('p', { class: 'hint' }, 'まだ交換できる商品がありません。')); return; }
  rl.replaceChildren(...list.map((r) => {
    const ok = me.points >= r.cost;
    return el('div', { class: 'item' },
      goodsImg(r.image) || el('div', { class: 'badge', 'aria-hidden': 'true' }, (r.shop || '?').slice(0, 1)),
      el('div', { class: 'body' },
        el('span', { class: 'label' }, r.shop),
        el('span', { class: 'ttl' }, r.item),
        el('span', { class: 'amt' }, `${r.cost} pt`)),
      el('button', { class: 'btn orange sm', disabled: !ok, onclick: (ev) => exchange(r, ev.target) }, ok ? '交換' : me.loading ? '…' : '不足'));
  }));
}
async function exchange(r, btn) {
  if (!confirm(`${r.shop}の「${r.item}」と ${r.cost}pt を交換します。よいですか？`)) return;
  busy(btn, true);
  try {
    const c = await api('/api/exchange', { rewardId: r.id });
    await refreshMe();
    loadRewards();
    showCoupon(c.shop, c.item, c.code, r.image);
  } catch (e) { alert(e.message); busy(btn, false); }
}
function showCoupon(shop, item, code, image) {
  $('cpImg').hidden = !goodsSrc(image);
  if (goodsSrc(image)) $('cpImg').src = goodsSrc(image); else $('cpImg').removeAttribute('src');
  $('cpShop').textContent = shop;
  $('cpItem').textContent = item;
  $('cpCode').textContent = code;
  $('couponDlg').showModal();
}
$('cpClose').addEventListener('click', () => $('couponDlg').close());

// ---------- 参加者：散歩（目的地・距離・万歩計） ----------
let map = null, dest = null, destMarker = null, meMarker = null, line = null;
let walking = false, watchId = null, lastPos = null, walked = 0;
let steps = 0, stepsFromSensor = false, wakeLock = null;

function initMap() {
  if (map) { setTimeout(() => map.invalidateSize(), 50); return; }
  if (typeof L === 'undefined') { $('walkHint').textContent = '地図を読み込めませんでした。電波のよい所で開き直してください。'; return; }
  map = L.map('map').setView([43.10, 141.54], 14); // 江別市の付近。現在地が取れたら移動する
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);
  map.on('click', (e) => setDest(e.latlng));
  currentPos().then((p) => { if (p) { map.setView([p.lat, p.lng], 16); showMe(p); } });
}
function setDest(latlng) {
  if (walking) return;
  dest = { lat: latlng.lat, lng: latlng.lng };
  if (destMarker) destMarker.setLatLng(latlng);
  else destMarker = L.marker(latlng, { title: '目的地' }).addTo(map);
  $('walkHint').textContent = '目的地を決めました。「散歩をはじめる」を押してください。';
  updateWalk();
}
function showMe(p) {
  if (!map) return;
  const ll = [p.lat, p.lng];
  if (meMarker) meMarker.setLatLng(ll);
  else meMarker = L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#2F7A3B', fillOpacity: 1 }).addTo(map);
  if (dest) {
    const pts = [ll, [dest.lat, dest.lng]];
    if (line) line.setLatLngs(pts); else line = L.polyline(pts, { color: '#C2571A', dashArray: '6 8' }).addTo(map);
  }
}
function distM(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const shownSteps = () => (stepsFromSensor ? steps : Math.round(walked / STRIDE_M));
function updateWalk() {
  $('walkSteps').textContent = shownSteps().toLocaleString();
  $('walkStepsKind').textContent = stepsFromSensor || !walking ? '歩' : '歩（距離からの推定）';
  $('walkDist').textContent = Math.round(walked).toLocaleString();
  $('walkRemain').textContent = dest && lastPos ? Math.round(distM(lastPos, dest)).toLocaleString() : '—';
}
// 加速度から歩数を数える：揺れの大きさをならし、ゆっくり動く基準線を上に越えた回数を数える
let smooth = 9.8, base = 9.8, above = false, lastStepAt = 0;
function onMotion(e) {
  const a = e.accelerationIncludingGravity;
  if (!a || a.x == null) return;
  stepsFromSensor = true;
  const mag = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
  smooth = smooth * 0.8 + mag * 0.2;
  base = base * 0.98 + mag * 0.02;
  const now = performance.now();
  if (!above && smooth - base > 1.2 && now - lastStepAt > 300) {
    above = true; lastStepAt = now; steps += 1; updateWalk();
  } else if (above && smooth - base < 0.3) {
    above = false;
  }
}
async function startWalk() {
  if (!dest) { $('walkStatus').textContent = '先に地図をタップして目的地を決めてください。'; return; }
  if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
    try { await DeviceMotionEvent.requestPermission(); } catch (_) { /* 拒否されたら距離から推定 */ }
  }
  window.addEventListener('devicemotion', onMotion);
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch (_) { /* 使えない端末 */ }
  walking = true; walked = 0; steps = 0; lastPos = null; stepsFromSensor = false;
  $('walkStart').hidden = true; $('walkStop').hidden = false;
  $('walkStatus').textContent = '散歩中…';
  if (navigator.geolocation) {
    watchId = navigator.geolocation.watchPosition((p) => {
      const cur = { lat: p.coords.latitude, lng: p.coords.longitude };
      if (p.coords.accuracy > 35) return; // 位置がぶれている時は数えない
      if (lastPos) {
        const d = distM(lastPos, cur);
        if (d > 2 && d < 60) walked += d;
      }
      lastPos = cur;
      showMe(cur);
      updateWalk();
      if (distM(cur, dest) <= ARRIVE_M) { $('walkStatus').textContent = '目的地に着きました！'; stopWalk(true); }
    }, () => { $('walkStatus').textContent = '位置情報が使えません。設定で許可してください。'; },
    { enableHighAccuracy: true, maximumAge: 2000 });
  }
  updateWalk();
}
async function stopWalk(arrived) {
  if (!walking) return;
  walking = false;
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  window.removeEventListener('devicemotion', onMotion);
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  $('walkStart').hidden = false; $('walkStop').hidden = true;
  if (arrived !== true) $('walkStatus').textContent = '散歩をおわりました。';
  try {
    await api('/api/walks', { steps: shownSteps(), distanceM: Math.round(walked), arrived: arrived === true, destName: $('destName').value.trim() });
    await refreshMe();
  } catch (e) { $('walkStatus').textContent = `記録を送れませんでした：${e.message}`; }
  updateWalk();
}
$('walkStart').addEventListener('click', startWalk);
$('walkStop').addEventListener('click', () => stopWalk(false));

// ---------- 協力店 ----------
$('redeemForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button');
  busy(btn, true);
  try {
    const r = await api('/api/shop/redeem', { code: $('rdCode').value.trim() });
    $('redeemResult').textContent = `使用済みにしました：${r.item}`;
    e.target.reset();
  } catch (ex) {
    $('redeemResult').textContent = ex.message;
  } finally { busy(btn, false); }
});
async function loadShopRewards() {
  const list = await api('/api/shop/rewards').catch(() => []);
  $('shopRewardList').replaceChildren(...(list.length ? list.map((r) => el('div', { class: 'item' },
    el('div', { class: 'body' }, el('span', { class: 'ttl' }, r.item), el('span', { class: 'pill' }, r.active ? '交換できる' : '止めている')),
    el('span', { class: 'amt' }, `${r.cost} pt`))) : [el('p', { class: 'hint' }, 'まだ商品がありません。')]));
}

// ---------- 運営 ----------
$('uRole').addEventListener('change', () => { $('uShopWrap').hidden = $('uRole').value !== 'shop'; });
function showPassword(loginId, password) {
  $('pwResult').replaceChildren(el('div', { class: 'pwbox' },
    'ID：', el('strong', {}, loginId), el('br'),
    'パスワード：', el('strong', {}, password), el('br'),
    'このパスワードは二度と表示されません。本人に渡す紙などに控えてください。'));
}
$('userForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('userError').textContent = '';
  const btn = e.target.querySelector('button');
  busy(btn, true);
  try {
    const r = await api('/api/admin/users', {
      role: $('uRole').value, loginId: $('uLogin').value.trim(), displayName: $('uName').value.trim(), shopName: $('uShop').value.trim(),
    });
    showPassword(r.loginId, r.password);
    e.target.reset(); $('uShopWrap').hidden = true;
    loadUsers();
  } catch (ex) { $('userError').textContent = ex.message; } finally { busy(btn, false); }
});
async function loadUsers() {
  const list = await api('/api/admin/users').catch(() => []);
  $('userList').replaceChildren(...list.map((u) => {
    const acts = [];
    if (u.id !== me.user.id) {
      if (u.loginId) acts.push(el('button', { class: 'btn outline sm', onclick: async () => {
        if (!confirm(`${u.displayName}さんのパスワードを作り直します。前のパスワードは使えなくなります。`)) return;
        const r = await api(`/api/admin/users/${u.id}/reset-password`, {}).catch((e) => alert(e.message));
        if (r) { showPassword(r.loginId, r.password); go('adminUsers'); }
      } }, 'パスワード再発行'));
      if (u.viaGoogle && u.role === 'participant') acts.push(el('button', { class: 'btn outline sm', onclick: async () => {
        const shopName = prompt('協力店にします。お店の名前を入れてください。');
        if (!shopName) return;
        await api(`/api/admin/users/${u.id}/update`, { role: 'shop', shopName }).catch((e) => alert(e.message));
        loadUsers();
      } }, '協力店にする'));
      acts.push(el('button', { class: 'btn outline sm', onclick: async () => {
        await api(`/api/admin/users/${u.id}/update`, { active: !u.active }).catch((e) => alert(e.message));
        loadUsers();
      } }, u.active ? '止める' : '再開'));
    }
    return el('div', { class: 'item' }, el('div', { class: 'body' },
      el('span', { class: 'label' }, `${ROLE_NAME[u.role]}・${u.viaGoogle ? 'Google' : `ID ${u.loginId}`}${u.active ? '' : '・停止中'}`),
      el('span', { class: 'ttl' }, u.shopName ? `${u.shopName}（${u.displayName}）` : u.displayName),
      el('div', { class: 'actions' }, ...acts)));
  }));
}
async function loadAdminRewards() {
  const [users, rewards] = await Promise.all([api('/api/admin/users').catch(() => []), api('/api/admin/rewards').catch(() => [])]);
  const shops = users.filter((u) => u.role === 'shop' && u.active);
  $('rShop').replaceChildren(...(shops.length ? shops.map((s) => el('option', { value: s.id }, s.shopName)) : [el('option', { value: '' }, '先に協力店を作ってください')]));
  $('adminRewardList').replaceChildren(...rewards.map((r) => el('div', { class: 'item' },
    el('div', { class: 'body' },
      el('span', { class: 'label' }, r.shop),
      el('span', { class: 'ttl' }, `${r.item}（${r.cost}pt）`),
      el('span', { class: 'pill' }, r.active ? '交換できる' : '止めている')),
    el('button', { class: 'btn outline sm', onclick: async () => { await api(`/api/admin/rewards/${r.id}/toggle`, {}); loadAdminRewards(); } }, r.active ? '止める' : '再開'))));
}
$('rewardForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('rewardError').textContent = '';
  try {
    await api('/api/admin/rewards', { shopUserId: Number($('rShop').value), item: $('rItem').value.trim(), cost: Number($('rCost').value) });
    $('rItem').value = '';
    loadAdminRewards();
  } catch (ex) { $('rewardError').textContent = ex.message; }
});
async function loadStats() {
  const s = await api('/api/admin/stats').catch(() => null);
  if (!s) return;
  const rows = [['参加者', `${s.participants}人`], ['協力店', `${s.shops}店`], 
    ['投稿（累計）', `${s.posts}回`], ['投稿（今月）', `${s.postsThisMonth}回`],
    ['使われたクーポン', `${s.couponsUsed}枚`], ['今月の歩数（合計）', `${s.stepsThisMonth.toLocaleString()}歩`]];
  $('statsList').replaceChildren(...rows.map(([k, v]) => el('div', { class: 'card' }, el('span', { class: 'label' }, k), el('span', { class: 'mid' }, v))));
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
boot();
