'use strict';
// ひろってポイント（試作）。データはこの端末の中（localStorage）だけに保存する。
// 試作なので、ポイントの確定・クーポンの使用は「デモ」ボタンで代わりに行う。

const KEY = 'hiroppo-v1';
const DAILY_CAP = 30;      // 1日にもらえるポイントの上限
const BAG_POINTS = 10;     // 専用袋1つのポイント
const ARRIVE_M = 40;       // 目的地に着いたとみなす距離（m）
const STRIDE_M = 0.7;      // 歩幅（歩数センサーが使えないときの推定用）

const REWARDS = [
  { id: 'a', badge: 'A', shop: '[協力店A]', item: 'ドリンク1杯', cost: 100 },
  { id: 'b', badge: 'B', shop: '[協力店B]', item: 'パン 50円引き', cost: 50 },
  { id: 'c', badge: 'C', shop: '[協力店C]', item: 'オリジナルしおり', cost: 30 },
  { id: 'd', badge: 'D', shop: '[協力店D]', item: 'ソフトクリーム', cost: 200 },
];

// ---------- 保存 ----------
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && Array.isArray(s.history)) return s;
  } catch (_) { /* 壊れていたら作り直す */ }
  return { points: 0, history: [], usedBags: [], steps: {} };
}
let st = load();
function save() { localStorage.setItem(KEY, JSON.stringify(st)); render(); }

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
function fmtTime(ts) {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function pendingPoints() {
  return st.history.filter((h) => h.status === 'wait').reduce((a, h) => a + h.pt, 0);
}
function todayEarned() {
  const t = today();
  return st.history.filter((h) => h.kind === 'bag' && h.day === t).reduce((a, h) => a + h.pt, 0);
}

// ---------- 画面切り替え ----------
let map = null;
function go(tab) {
  document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('active', s.id === `tab-${tab}`));
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.go === tab));
  if (tab === 'walk') initMap();
  window.scrollTo(0, 0);
}
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));

// ---------- 表示 ----------
function render() {
  $('hdrPoints').textContent = st.points;
  $('homePending').textContent = pendingPoints();
  $('homeSteps').textContent = (st.steps[today()] || 0).toLocaleString();
  $('homeBags').textContent = st.history.filter((h) => h.kind === 'bag' && h.day === today()).length;

  const rl = $('rewardList');
  rl.replaceChildren(...REWARDS.map((r) => {
    const ok = st.points >= r.cost;
    return el('div', { class: 'item' },
      el('div', { class: 'badge', 'aria-hidden': 'true' }, r.badge),
      el('div', { class: 'body' },
        el('span', { class: 'label' }, r.shop),
        el('span', { class: 'ttl' }, r.item),
        el('span', { class: 'amt' }, `${r.cost} pt`)),
      el('button', { class: 'btn orange sm', disabled: !ok, onclick: () => exchange(r) }, ok ? '交換' : '不足'));
  }));

  const hl = $('historyList');
  if (!st.history.length) {
    hl.replaceChildren(el('p', { class: 'hint' }, 'まだ記録はありません。'));
    return;
  }
  hl.replaceChildren(...st.history.map((h) => {
    const label = { wait: 'お店の確認待ち', ok: '確定', unused: '未使用', used: '使用済み', walk: '散歩の記録' }[h.status];
    const demo = h.status === 'wait'
      ? el('button', { class: 'btn outline sm', onclick: () => confirmBag(h.id) }, 'お店で確認（デモ）')
      : h.status === 'unused'
        ? el('button', { class: 'btn outline sm', onclick: () => useCoupon(h.id) }, '使った（デモ）')
        : null;
    const amtCls = h.pt > 0 ? 'amt' : h.pt < 0 ? 'amt minus' : 'amt zero';
    return el('div', { class: 'item' },
      el('div', { class: 'body' },
        el('span', { class: 'label' }, fmtTime(h.ts)),
        el('span', { class: 'ttl' }, h.label),
        el('span', { class: h.status === 'wait' ? 'pill wait' : 'pill' }, label),
        demo),
      el('span', { class: amtCls }, h.pt > 0 ? `+${h.pt}` : h.pt < 0 ? `${h.pt}` : '—'));
  }));
}

// ---------- 報告 ----------
$('photo').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0];
  const img = $('photoPreview');
  if (!f) { img.hidden = true; return; }
  img.src = URL.createObjectURL(f);
  img.hidden = false;
});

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
  err.textContent = '';
  const bag = $('bagNo').value.trim().toUpperCase();
  if (!/^[A-Z]-\d{4}$/.test(bag)) { err.textContent = '袋の番号は「A-0123」の形で入れてください。'; return; }
  if (st.usedBags.includes(bag)) { err.textContent = 'この袋はもう報告済みです。同じ袋は1回しか使えません。'; return; }
  if (!$('photo').files.length) { err.textContent = '袋の写真を撮ってください。'; return; }
  if (todayEarned() + BAG_POINTS > DAILY_CAP) { err.textContent = `今日はもう上限（${DAILY_CAP}pt）までもらっています。`; return; }

  const pos = await currentPos();
  st.usedBags.push(bag);
  st.history.unshift({
    id: Date.now(), ts: Date.now(), day: today(), kind: 'bag',
    label: `専用袋 ${bag}`, pt: BAG_POINTS, status: 'wait', pos,
  });
  save();
  e.target.reset();
  $('photoPreview').hidden = true;
  alertMsg(`送信しました。+${BAG_POINTS}pt が「確認待ち」でつきました。`);
  go('home');
});

function confirmBag(id) {
  const h = st.history.find((x) => x.id === id);
  if (!h || h.status !== 'wait') return;
  h.status = 'ok';
  st.points += h.pt;
  save();
}

// ---------- 交換 ----------
function exchange(r) {
  if (st.points < r.cost) return;
  st.points -= r.cost;
  const code = Math.random().toString(36).slice(2, 8).toUpperCase();
  st.history.unshift({
    id: Date.now(), ts: Date.now(), day: today(), kind: 'coupon',
    label: `${r.shop} ${r.item}`, pt: -r.cost, status: 'unused', code,
  });
  save();
  showCoupon(r.shop, r.item, code);
}
function useCoupon(id) {
  const h = st.history.find((x) => x.id === id);
  if (h) { h.status = 'used'; save(); }
}
function showCoupon(shop, item, code) {
  $('cpShop').textContent = shop;
  $('cpItem').textContent = item;
  $('cpCode').textContent = code;
  $('couponDlg').showModal();
}
$('cpClose').addEventListener('click', () => $('couponDlg').close());

// ---------- 散歩（目的地・距離・万歩計） ----------
let dest = null, destMarker = null, meMarker = null, line = null;
let walking = false, watchId = null, lastPos = null, walked = 0;
let steps = 0, stepsFromSensor = false, wakeLock = null;

function initMap() {
  if (map) { setTimeout(() => map.invalidateSize(), 50); return; }
  if (typeof L === 'undefined') { $('walkHint').textContent = '地図を読み込めませんでした。電波のよい所で開き直してください。'; return; }
  map = L.map('map', { zoomControl: true }).setView([43.10, 141.54], 14); // 江別市の付近。現在地が取れたら移動する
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
function distM(a, b) { // 2点間の距離（m）
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function updateWalk() {
  const shown = stepsFromSensor ? steps : Math.round(walked / STRIDE_M);
  $('walkSteps').textContent = shown.toLocaleString();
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
    above = true; lastStepAt = now; steps += 1;
    st.steps[today()] = (st.steps[today()] || 0) + 1;
    if (steps % 20 === 0) localStorage.setItem(KEY, JSON.stringify(st));
    updateWalk();
  } else if (above && smooth - base < 0.3) {
    above = false;
  }
}

async function startWalk() {
  if (!dest) { $('walkStatus').textContent = '先に地図をタップして目的地を決めてください。'; return; }
  // iPhoneは歩数センサーの許可をボタン操作の中で求める必要がある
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
        if (d > 2 && d < 60) walked += d; // 小さすぎる揺れと大きすぎる飛びは捨てる
      }
      lastPos = cur;
      showMe(cur);
      updateWalk();
      if (distM(cur, dest) <= ARRIVE_M) arrive();
    }, () => { $('walkStatus').textContent = '位置情報が使えません。設定で許可してください。'; },
    { enableHighAccuracy: true, maximumAge: 2000 });
  }
  updateWalk();
}
function arrive() {
  $('walkStatus').textContent = '目的地に着きました！';
  stopWalk(true);
}
function stopWalk(arrived) {
  if (!walking) return;
  walking = false;
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  window.removeEventListener('devicemotion', onMotion);
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  const shown = stepsFromSensor ? steps : Math.round(walked / STRIDE_M);
  if (!stepsFromSensor) st.steps[today()] = (st.steps[today()] || 0) + shown;
  const name = $('destName').value.trim() || '目的地';
  st.history.unshift({
    id: Date.now(), ts: Date.now(), day: today(), kind: 'walk', pt: 0, status: 'walk',
    label: `${name}${arrived === true ? 'に到着' : 'へ散歩（途中まで）'}・${shown.toLocaleString()}歩・${Math.round(walked)}m`,
  });
  save();
  $('walkStart').hidden = false; $('walkStop').hidden = true;
  if (arrived !== true) $('walkStatus').textContent = '散歩をおわりました。';
  updateWalk();
}
$('walkStart').addEventListener('click', startWalk);
$('walkStop').addEventListener('click', () => stopWalk(false));

// ---------- その他 ----------
function alertMsg(text) { $('walkStatus').textContent = ''; const s = $('homePending'); s.closest('.card').querySelector('.note').textContent = text; }
$('resetAll').addEventListener('click', () => {
  if (!confirm('この端末の試作データ（ポイント・履歴・歩数）を全部消します。よいですか？')) return;
  localStorage.removeItem(KEY); st = load(); render();
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
render();
