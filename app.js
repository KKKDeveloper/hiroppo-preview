'use strict';
// ひろってポイント（試作）の画面。データはサーバーに置き、この画面は表示と送信だけを受け持つ。

const ARRIVE_M = 40;   // 目的地に着いたとみなす距離（m）
const STRIDE_M = 0.7;  // 歩幅（歩数センサーが使えないときの推定用）

const TABS = {
  participant: [['home', 'ホーム'], ['walk', '散歩'], ['report', '報告'], ['exchange', '交換'], ['history', '履歴']],
  shop: [['shopConfirm', '確認'], ['shopRewards', '商品']],
  admin: [['adminUsers', '利用者'], ['adminBags', '袋'], ['adminRewards', '商品'], ['adminStats', '集計']],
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
  [/^\/api\/shop\/confirm-bag$/, 'confirmBag'], [/^\/api\/shop\/redeem$/, 'redeem'], [/^\/api\/shop\/rewards$/, 'shopRewards'],
  [/^\/api\/admin\/users$/, 'adminUsers', 'adminCreateUser'],
  [/^\/api\/admin\/users\/(\d+)\/reset-password$/, 'adminResetPassword'],
  [/^\/api\/admin\/users\/(\d+)\/update$/, 'adminUpdateUser'],
  [/^\/api\/admin\/bags$/, 'adminBags'],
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
  try {
    // text/plain で送る（Apps Script は事前確認の通信に答えられないため）
    const res = await fetch(CFG.apiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), redirect: 'follow' });
    out = await res.json();
  } catch (_) {
    throw new Error('通信に失敗しました。電波のよい所でやり直してください。');
  }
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
  const load = {
    walk: initMap, exchange: loadRewards, history: renderHistory,
    shopRewards: loadShopRewards, adminUsers: loadUsers, adminRewards: loadAdminRewards, adminStats: loadStats,
  }[tab];
  if (load) load();
}
document.querySelectorAll('main [data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));

// ---------- ログイン ----------
async function boot() {
  try {
    me = await api('/api/me');
  } catch (e) {
    me = null;
    // 電波が悪いだけのときはログイン画面に戻さない（ログアウトされたように見えるため）
    if (e.status !== 401 && localStorage.getItem(TOKEN_KEY)) return showRetry(e.message);
  }
  $('retryBox').hidden = true;
  $('loginForm').hidden = false;
  if (!me) return showLogin();
  const role = me.user.role;
  $('hdrSub').textContent = role === 'shop' ? `${me.user.shopName}（協力店）` : `${me.user.displayName}さん（${ROLE_NAME[role]}）`;
  $('hdrPt').hidden = role !== 'participant';
  setupNav(role);
  renderMe();
  go(TABS[role][0][0]);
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
  try {
    await api('/api/auth/login', { loginId: $('loginId').value.trim(), password: $('loginPw').value });
    $('loginPw').value = '';
    await boot();
  } catch (err) {
    $('loginError').textContent = err.message;
  } finally { busy(btn, false); }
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
  $('hdrPoints').textContent = me.points;
  $('homePending').textContent = me.pending;
  $('homeSteps').textContent = (me.todaySteps + (walking ? shownSteps() : 0)).toLocaleString();
  $('homeBags').textContent = me.todayBags;
  if (current === 'history') renderHistory();
}
function renderHistory() {
  const hl = $('historyList');
  if (!me || !me.history || !me.history.length) { hl.replaceChildren(el('p', { class: 'hint' }, 'まだ記録はありません。')); return; }
  const LABEL = { wait: 'お店の確認待ち', ok: '確定', unused: '未使用', used: '使用済み', walk: '散歩の記録' };
  hl.replaceChildren(...me.history.map((h) => {
    const amtCls = h.pt > 0 ? 'amt' : h.pt < 0 ? 'amt minus' : 'amt zero';
    const show = h.kind === 'coupon' && h.status === 'unused'
      ? el('button', { class: 'btn outline sm', onclick: () => showCoupon(h.label, '', h.code) }, 'クーポンを出す') : null;
    return el('div', { class: 'item' },
      el('div', { class: 'body' },
        el('span', { class: 'label' }, fmtTime(h.at)),
        el('span', { class: 'ttl' }, h.label),
        el('span', { class: h.status === 'wait' ? 'pill wait' : 'pill' }, LABEL[h.status] || ''),
        show),
      el('span', { class: amtCls }, h.pt > 0 ? `+${h.pt}` : h.pt < 0 ? `${h.pt}` : '—'));
  }));
}

// ---------- 参加者：報告 ----------
$('photo').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0];
  const img = $('photoPreview');
  if (!f) { img.hidden = true; return; }
  img.src = URL.createObjectURL(f);
  img.hidden = false;
});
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
  err.textContent = '';
  const bagNo = $('bagNo').value.trim().toUpperCase();
  if (!/^[A-Z]-\d{4}$/.test(bagNo)) { err.textContent = '袋の番号は「A-0123」の形で入れてください。'; return; }
  const f = $('photo').files[0];
  if (!f) { err.textContent = '袋の写真を撮ってください。'; return; }
  busy(btn, true);
  try {
    const [photo, pos] = await Promise.all([toJpeg(f), currentPos()]);
    const r = await api('/api/reports', { bagNo, photo, lat: pos ? pos.lat : null, lng: pos ? pos.lng : null });
    e.target.reset();
    $('photoPreview').hidden = true;
    await refreshMe();
    $('homeNote').textContent = `送信しました。+${r.pt}pt が「確認待ち」でつきました。袋を協力店か回収場所に出してください。`;
    go('home');
  } catch (ex) {
    err.textContent = ex.message;
  } finally { busy(btn, false); }
});

// ---------- 参加者：交換 ----------
async function loadRewards() {
  const list = await api('/api/rewards').catch(() => []);
  const rl = $('rewardList');
  if (!list.length) { rl.replaceChildren(el('p', { class: 'hint' }, 'まだ交換できる商品がありません。')); return; }
  rl.replaceChildren(...list.map((r) => {
    const ok = me.points >= r.cost;
    return el('div', { class: 'item' },
      el('div', { class: 'badge', 'aria-hidden': 'true' }, (r.shop || '?').slice(0, 1)),
      el('div', { class: 'body' },
        el('span', { class: 'label' }, r.shop),
        el('span', { class: 'ttl' }, r.item),
        el('span', { class: 'amt' }, `${r.cost} pt`)),
      el('button', { class: 'btn orange sm', disabled: !ok, onclick: (ev) => exchange(r, ev.target) }, ok ? '交換' : '不足'));
  }));
}
async function exchange(r, btn) {
  if (!confirm(`${r.shop}の「${r.item}」と ${r.cost}pt を交換します。よいですか？`)) return;
  busy(btn, true);
  try {
    const c = await api('/api/exchange', { rewardId: r.id });
    await refreshMe();
    loadRewards();
    showCoupon(c.shop, c.item, c.code);
  } catch (e) { alert(e.message); busy(btn, false); }
}
function showCoupon(shop, item, code) {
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
$('confirmForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = $('confirmResult');
  const btn = e.target.querySelector('button');
  busy(btn, true);
  try {
    const r = await api('/api/shop/confirm-bag', { bagNo: $('cfBag').value.trim() });
    out.replaceChildren(el('div', { class: 'card' },
      el('span', { class: 'status' }, `確認しました：${r.bagNo}（${r.who}さん +${r.pt}pt）`),
      r.photo ? el('img', { class: 'photo', src: r.photo, alt: '報告された袋の写真' }) : null));
    e.target.reset();
  } catch (ex) {
    out.replaceChildren(el('p', { class: 'error' }, ex.message));
  } finally { busy(btn, false); }
});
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
$('bagForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('bagError').textContent = '';
  const btn = e.target.querySelector('button');
  busy(btn, true);
  try {
    const r = await api('/api/admin/bags', { prefix: $('bPrefix').value.trim(), count: Number($('bCount').value) });
    $('bagResult').replaceChildren(el('div', { class: 'card' },
      el('span', { class: 'label' }, `${r.bags.length}枚発行しました。袋に書いて配ってください。`),
      el('div', { class: 'bags' }, ...r.bags.map((b) => el('span', {}, b)))));
  } catch (ex) { $('bagError').textContent = ex.message; } finally { busy(btn, false); }
});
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
  const rows = [['参加者', `${s.participants}人`], ['協力店', `${s.shops}店`], ['発行した袋', `${s.bagsIssued}枚`],
    ['確定した袋（累計）', `${s.bagsConfirmed}袋`], ['確定した袋（今月）', `${s.bagsThisMonth}袋`], ['確認待ちの袋', `${s.bagsWaiting}袋`],
    ['使われたクーポン', `${s.couponsUsed}枚`], ['今月の歩数（合計）', `${s.stepsThisMonth.toLocaleString()}歩`]];
  $('statsList').replaceChildren(...rows.map(([k, v]) => el('div', { class: 'card' }, el('span', { class: 'label' }, k), el('span', { class: 'mid' }, v))));
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
boot();
