'use strict';
// Cầu nối cho app Android: chạy lõi tính lương ngay trong app và cung cấp window.api giống bản máy tính.
//
// Bảo mật:
//  - Mở app phải nhập mã PIN (≥ 6 số). Sai nhiều lần thì phải chờ, thời gian chờ tăng dần.
//  - Dữ liệu lương được mã hoá AES-256-GCM trước khi ghi vào Documents/TinhLuong/payroll.db.enc.
//    Khoá dữ liệu ngẫu nhiên, được bọc bằng khoá sinh từ mã PIN (PBKDF2-SHA256), lưu ở khoa.dat.
//    Ai chép được file mà không biết PIN thì không đọc được.
//  - App chỉ được kết nối tới Google Sheet (lấy ca làm) và GitHub (kiểm tra bản mới).
//  - Để app chạy nền quá 2 phút thì khoá lại.
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';

const { setPlatform } = require('../src/platform');
const { Database } = require('../src/db');
const { PayrollService } = require('../src/service');
const pkg = require('../package.json');
const ALLOWED = require('../src/api-methods');

const ROOT = 'TinhLuong';
const DB_FILE = `${ROOT}/payroll.db.enc`;
const KEY_FILE = `${ROOT}/khoa.dat`;
const PBKDF2_ITER = 310000;
const LOCK_AFTER_MS = 2 * 60 * 1000;
const ALLOWED_HOSTS = [/^docs\.google\.com$/, /\.googleusercontent\.com$/, /^api\.github\.com$/, /^github\.com$/, /^objects\.githubusercontent\.com$/];
const REPO = 'dinox16/Payments-RooftopBar-DragonBall';

// ---------- tiện ích byte / base64 ----------
const b64 = {
  enc(bytes) { let s = ''; const b = new Uint8Array(bytes); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); },
  dec(str) { const s = atob(str); const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; },
};
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));

// ---------- chỉ cho phép kết nối tới các máy chủ cần thiết ----------
const realFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  const local = url.origin === location.origin;
  if (!local && (url.protocol !== 'https:' || !ALLOWED_HOSTS.some((r) => r.test(url.hostname)))) {
    return Promise.reject(new Error('Kết nối bị chặn: ' + url.hostname));
  }
  return realFetch(input, init);
};

// ---------- file trong thư mục Documents ----------
const doc = { directory: Directory.Documents };
async function fsExists(path) { try { await Filesystem.stat({ path, ...doc }); return true; } catch (_) { return false; } }
// Đổi byte <-> base64 bằng Blob/FileReader của trình duyệt: chạy ngoài luồng giao diện, không làm khựng màn hình
function toBase64(bytes) {
  return new Promise((ok, bad) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).slice(String(r.result).indexOf(',') + 1));
    r.onerror = () => bad(r.error);
    r.readAsDataURL(new Blob([bytes]));
  });
}
// Đọc chỉ chạy khi mở app nên giải mã base64 trực tiếp (CSP của app chặn fetch dữ liệu data:)
async function fromBase64(str) { return b64.dec(str); }
async function fsRead(path) { const r = await Filesystem.readFile({ path, ...doc }); return typeof r.data === 'string' ? fromBase64(r.data) : new Uint8Array(await r.data.arrayBuffer()); }
async function fsWrite(path, bytes) { await Filesystem.writeFile({ path, data: await toBase64(bytes), recursive: true, ...doc }); }

setPlatform({
  name: 'android',
  join: (...p) => p.filter(Boolean).join('/').replace(/\/+/g, '/'),
  basename: (p) => String(p).split('/').pop(),
  async exists(p) { return p.startsWith('asset:') ? true : fsExists(p); },
  async mkdir(p) { try { await Filesystem.mkdir({ path: p, recursive: true, ...doc }); } catch (_) { /* đã có */ } },
  async readFile(p) {
    if (p.startsWith('asset:')) return new Uint8Array(await (await realFetch(p.slice(6))).arrayBuffer());
    return fsRead(p);
  },
  async writeFile(p, bytes) { await fsWrite(p, bytes); },
  async remove(p) { try { await Filesystem.deleteFile({ path: p, ...doc }); } catch (_) { /* không có */ } },
});

// ---------- mã hoá ----------
async function pinKey(pin, salt, iter) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function aesEncrypt(key, bytes) {
  const iv = rand(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return out;
}
async function aesDecrypt(key, bytes) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12)));
}
async function importDataKey(raw) { return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']); }

/** Tạo khoá dữ liệu mới và bọc bằng PIN. */
async function createKeyFile(pin, rawKey = rand(32)) {
  const salt = rand(16);
  const wrapped = await aesEncrypt(await pinKey(pin, salt, PBKDF2_ITER), rawKey);
  await fsWrite(KEY_FILE, new TextEncoder().encode(JSON.stringify({ v: 1, salt: b64.enc(salt), iter: PBKDF2_ITER, key: b64.enc(wrapped) })));
  return rawKey;
}
/** Mở khoá dữ liệu bằng PIN; sai PIN thì ném lỗi. */
async function openKeyFile(pin) {
  const meta = JSON.parse(new TextDecoder().decode(await fsRead(KEY_FILE)));
  try { return await aesDecrypt(await pinKey(pin, b64.dec(meta.salt), meta.iter), b64.dec(meta.key)); } catch (_) { throw new Error('Sai mã PIN'); }
}

// ---------- mở dữ liệu ----------
let svc = null;
let dataKey = null;
let rawDataKey = null;
let readyResolve;
const ready = new Promise((r) => { readyResolve = r; });
let saveTimer = null;
let pendingGetter = null;
let writing = Promise.resolve();
const SAVE_IDLE_MS = 1500;

// Có thay đổi: đợi người dùng ngừng thao tác 1,5 giây rồi mới mã hoá và ghi (ghi 1 lần thay vì mỗi lần bấm)
function persist(getBytes) {
  pendingGetter = getBytes;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { flush(); }, SAVE_IDLE_MS);
}
function flush() {
  clearTimeout(saveTimer);
  if (!pendingGetter || !dataKey) return writing;
  const getBytes = pendingGetter; pendingGetter = null;
  writing = writing.then(async () => {
    const bytes = getBytes();
    await fsWrite(DB_FILE, await aesEncrypt(dataKey, bytes));
  }).catch((e) => { console.error('Lưu dữ liệu lỗi', e); pendingGetter = pendingGetter || getBytes; });
  return writing;
}
// Ẩn app / tắt màn hình: ghi ngay để không mất dữ liệu
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
window.addEventListener('pagehide', () => { flush(); });

async function backupDaily() {
  if (!(await fsExists(DB_FILE))) return;
  const d = new Date();
  const name = `${ROOT}/backups/payroll-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.db.enc`;
  if (await fsExists(name)) return;
  await fsWrite(name, await fsRead(DB_FILE));
  try {
    const list = (await Filesystem.readdir({ path: `${ROOT}/backups`, ...doc })).files.map((f) => (typeof f === 'string' ? f : f.name)).sort();
    for (const f of list.slice(0, Math.max(0, list.length - 30))) await Filesystem.deleteFile({ path: `${ROOT}/backups/${f}`, ...doc });
  } catch (_) { /* bỏ qua */ }
}

async function openData() {
  const wasm = new Uint8Array(await (await realFetch('sql-wasm.wasm')).arrayBuffer());
  const bytes = (await fsExists(DB_FILE)) ? await aesDecrypt(dataKey, await fsRead(DB_FILE)) : null;
  const db = await Database.open(null, { bytes, persist, wasmBinary: wasm });
  window.__flushData = flush;
  svc = new PayrollService(db, { templatePath: 'asset:mau_thanh_toan.xlsx', defaultExportFolder: ROOT });
  await svc.init();
  if (!bytes) db.save();
  await backupDaily();
  try { db.compact(); db.save(); } catch (_) { /* bỏ qua */ }
  readyResolve();
}

// ---------- màn hình khoá ----------
const lock = { failures: 0, until: 0, unlocked: false, hiddenAt: 0 };

function lockScreen(mode) {
  // mode: setup | confirm | unlock | change-old | change-new | change-confirm
  let el = document.getElementById('lock');
  if (!el) { el = document.createElement('div'); el.id = 'lock'; document.body.appendChild(el); }
  el.hidden = false;
  document.body.classList.add('locked');
  let pin = '';
  const titles = {
    setup: 'Tạo mã PIN', confirm: 'Nhập lại mã PIN', unlock: 'Nhập mã PIN',
    'change-old': 'Mã PIN hiện tại', 'change-new': 'Mã PIN mới', 'change-confirm': 'Nhập lại mã PIN mới',
  };
  el.innerHTML = `<div class="lock-box"><div class="logo">₫</div><h2>${titles[mode]}</h2>
    <div class="pin-dots"></div><div class="lock-msg"></div>
    <div class="pin-pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-n="${n}">${n}</button>`).join('')}
      <button data-act="ok">OK</button><button data-n="0">0</button><button data-act="del">⌫</button></div>
    ${mode.startsWith('change') ? '<button class="lock-link" data-act="cancel">Huỷ</button>' : ''}
    ${mode === 'unlock' ? '<button class="lock-link" data-act="reset">Quên mã PIN</button>' : ''}</div>`;
  const dots = el.querySelector('.pin-dots');
  const msg = el.querySelector('.lock-msg');
  const draw = () => { dots.innerHTML = Array.from({ length: Math.max(6, pin.length) }, (_, i) => `<i class="${i < pin.length ? 'on' : ''}"></i>`).join(''); };
  draw();
  if (mode === 'setup') msg.textContent = 'Ít nhất 6 số. Quên mã PIN sẽ không mở được dữ liệu.';
  return new Promise((resolve) => {
    el.onclick = async (ev) => {
      const b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.n !== undefined) { if (pin.length < 12) pin += b.dataset.n; draw(); return; }
      if (b.dataset.act === 'del') { pin = pin.slice(0, -1); draw(); return; }
      if (b.dataset.act === 'cancel') { resolve(null); return; }
      if (b.dataset.act === 'reset') { resolve({ reset: true }); return; }
      if (b.dataset.act === 'ok') {
        if (Date.now() < lock.until) { msg.textContent = `Thử lại sau ${Math.ceil((lock.until - Date.now()) / 1000)} giây`; return; }
        if (pin.length < 6) { msg.textContent = 'Mã PIN cần ít nhất 6 số'; return; }
        const v = pin; pin = ''; draw();
        msg.textContent = '…';
        resolve({ pin: v, fail: (t) => { msg.textContent = t; } });
      }
    };
  });
}

function hideLock() {
  const el = document.getElementById('lock');
  if (el) el.hidden = true;
  document.body.classList.remove('locked');
}

async function askPinUntilOk() {
  for (;;) {
    const r = await lockScreen('unlock');
    if (r.reset) {
      if (confirmReset()) { await Filesystem.rmdir({ path: ROOT, recursive: true, ...doc }).catch(() => {}); return setupPin(); }
      continue;
    }
    try {
      const raw = await openKeyFile(r.pin);
      lock.failures = 0;
      return raw;
    } catch (e) {
      lock.failures++;
      if (lock.failures >= 5) lock.until = Date.now() + 30000 * 2 ** Math.min(lock.failures - 5, 5);
      r.fail(e.message);
      await new Promise((ok) => setTimeout(ok, 700));
    }
  }
}

function confirmReset() {
  // eslint-disable-next-line no-alert
  return window.confirm('Xoá toàn bộ dữ liệu lương trên điện thoại này và tạo mã PIN mới? Không thể hoàn tác.');
}

async function setupPin() {
  for (;;) {
    const a = await lockScreen('setup');
    const b = await lockScreen('confirm');
    if (a.pin === b.pin) return createKeyFile(a.pin);
    b.fail('Hai lần nhập không khớp');
    await new Promise((ok) => setTimeout(ok, 900));
  }
}

async function unlockFlow() {
  // Android 9 trở xuống cần cho phép ghi thư mục Documents (Android 10+ tự cho với file của app)
  try { await Filesystem.requestPermissions(); } catch (_) { /* web / đã có quyền */ }
  rawDataKey = (await fsExists(KEY_FILE)) ? await askPinUntilOk() : await setupPin();
  dataKey = await importDataKey(rawDataKey);
  lock.unlocked = true;
  hideLock();
  if (!svc) await openData();
}

async function changePin() {
  const old = await lockScreen('change-old');
  if (!old) { hideLock(); return false; }
  try { await openKeyFile(old.pin); } catch (e) { hideLock(); throw e; }
  for (;;) {
    const a = await lockScreen('change-new'); if (!a) { hideLock(); return false; }
    const b = await lockScreen('change-confirm'); if (!b) { hideLock(); return false; }
    if (a.pin === b.pin) { await createKeyFile(a.pin, rawDataKey); hideLock(); return true; }
  }
}

App.addListener('appStateChange', async ({ isActive }) => {
  if (!isActive) { lock.hiddenAt = Date.now(); await flush(); return; }
  if (lock.unlocked && lock.hiddenAt && Date.now() - lock.hiddenAt > LOCK_AFTER_MS) {
    lock.unlocked = false;
    const raw = await askPinUntilOk();
    if (raw) { lock.unlocked = true; hideLock(); }
  }
}).catch(() => {});

// ---------- cập nhật: kiểm tra bản APK mới trên GitHub Releases ----------
const updateListeners = [];
let updateState = { status: 'idle', enabled: true };
function setUpdate(p) { updateState = { ...updateState, ...p }; updateListeners.forEach((f) => f(updateState)); }
const newer = (a, b) => { const x = a.split('.').map(Number); const y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
async function checkUpdate() {
  setUpdate({ status: 'checking' });
  try {
    const r = await (await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } })).json();
    const v = String(r.tag_name || '').replace(/^v/, '');
    const apk = (r.assets || []).find((a) => a.name.endsWith('.apk'));
    if (v && apk && newer(v, pkg.version)) setUpdate({ status: 'available', version: v, url: apk.browser_download_url });
    else setUpdate({ status: 'none' });
  } catch (e) { setUpdate({ status: 'error', error: e.message }); }
  return updateState;
}

// ---------- window.api cho giao diện ----------
async function shareFile(path) {
  try {
    const { uri } = await Filesystem.getUri({ path, ...doc });
    await Share.share({ title: path.split('/').pop(), files: [uri] });
  } catch (e) { /* người dùng huỷ chia sẻ */ }
  return true;
}

window.api = {
  mobile: true,
  async call(method, ...args) {
    await ready;
    if (method === 'changePin') {
      try { return { ok: true, value: await changePin() }; } catch (e) { return { ok: false, error: e.message }; }
    }
    if (!ALLOWED.has(method) || ['importFile', 'importAccounts', 'exportAccountTemplate'].includes(method)) return { ok: false, error: 'Không hỗ trợ: ' + method };
    try {
      const value = await svc[method](...args);
      if (['confirm', 'unlock', 'markPaid', 'calculate'].includes(method)) flush();
      return { ok: true, value };
    } catch (e) {
      return { ok: false, error: e.message, details: e.details || null };
    }
  },
  pickFile: async () => null,
  pickFolder: async () => null,
  saveFile: async () => null,
  openPath: shareFile,
  showInFolder: shareFile,
  openDataFolder: async () => true,
  appInfo: async () => ({ version: pkg.version, dataDir: `Tệp › Documents › ${ROOT}`, packaged: true, platform: Capacitor.getPlatform() }),
  updateState: async () => updateState,
  checkUpdate,
  installUpdate: async () => { if (updateState.url) window.open(updateState.url, '_system'); return true; },
  onUpdate: (fn) => updateListeners.push(fn),
};

unlockFlow().then(() => setTimeout(() => checkUpdate().catch(() => {}), 4000));
