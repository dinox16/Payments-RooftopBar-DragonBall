'use strict';
/* global api */

// ---------- tiện ích ----------
const $ = (s, el = document) => el.querySelector(s);
const main = $('#main');
const dlg = $('#dlg');
const money = (n) => (Number(n) || 0).toLocaleString('vi-VN');
const hrs = (n) => (Number(n) || 0).toLocaleString('vi-VN', { maximumFractionDigits: 2 });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dmy = (iso) => (iso ? iso.split('-').reverse().join('/') : '');
const dm = (iso) => (iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) : '');
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fridayOf = (iso) => { const dow = new Date(iso + 'T00:00:00Z').getUTCDay(); return addDays(iso, -((dow - 5 + 7) % 7)); };

const CODE_NAME = { TIP: 'Tip', BASE: 'Lương giờ', NIGHT: 'Ca 22h30–24h', MEAL: 'Tiền ăn', FUEL: 'Tiền xăng', FIXED_DAILY: 'Cộng cố định', RAIN_PARTIAL: 'Mưa ướt 1 phần', RAIN_FULL: 'Mưa ướt toàn thân', CARRY: 'Bưng đồ', INJURY: 'Sự cố', BONUS: 'Tiền thưởng', PENALTY: 'Tiền phạt', ATTENDANCE: 'Chuyên cần' };
const STATUS = { draft: ['Chưa có dữ liệu', ''], synced: ['Đã đồng bộ', 'warn'], calculated: ['Đã tính, chưa xác nhận', 'warn'], locked: ['Đã xác nhận', 'lock'], paid: ['Đã trả', 'lock'] };

let toastTimer;
function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (isErr ? ' err' : ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, isErr ? 9000 : 3500);
}

async function call(method, ...args) {
  const r = await api.call(method, ...args);
  if (!r.ok) { const e = new Error(r.error); e.details = r.details; throw e; }
  return r.value;
}

// Các thay đổi nhỏ (bấm +/−, chọn mưa, tip…): giao diện đổi ngay, gửi lần lượt ở phía sau,
// và chỉ vẽ lại trang 1 lần sau thao tác cuối cùng → bấm liên tục không bị khựng.
let editQueue = Promise.resolve();
let editsPending = 0;
let redrawTimer = null;
function quickEdit(method, ...args) {
  editsPending++;
  clearTimeout(redrawTimer);
  editQueue = editQueue.then(async () => {
    try { weekData = await call(method, ...args); } catch (e) { toast(e.message, true); }
    editsPending--;
    if (!editsPending) redrawTimer = setTimeout(() => { if (!editsPending && state.view === 'week') drawWeek(); }, 250);
  });
  return editQueue;
}

async function busy(el, fn) {
  el && el.classList.add('busy');
  try { await editQueue; clearTimeout(redrawTimer); return await fn(); } catch (e) { toast(e.message, true); return undefined; } finally { el && el.classList.remove('busy'); }
}

function openDialog(html, onMount) {
  dlg.innerHTML = html;
  dlg.showModal();
  if (onMount) onMount(dlg);
  return new Promise((resolve) => { dlg.onclose = () => resolve(dlg.returnValue); });
}

// ---------- điều hướng ----------
const state = { view: 'week', friday: fridayOf(todayIso()), hideEmpty: !!(window.api && window.api.mobile), openRows: new Set() };
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));
function go(view) {
  state.view = view;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  render();
}
// Điện thoại (app Android) hoặc cửa sổ hẹp: đổi bảng thành thẻ cho dễ nhìn
const IS_MOBILE = !!(window.api && api.mobile);
const narrow = () => window.matchMedia('(max-width: 760px)').matches;
let lastNarrow = narrow();
window.addEventListener('resize', () => { if (narrow() !== lastNarrow) { lastNarrow = narrow(); render(); } });

function render() {
  ({ week: renderWeek, employees: renderEmployees, history: renderHistory, settings: renderSettings })[state.view]();
}
api.appInfo().then((i) => { $('#appInfo').textContent = `Phiên bản ${i.version}`; });

// ---------- tự cập nhật ----------
function showUpdate(s) {
  const bar = $('#updateBar');
  if (s.status === 'downloaded') {
    bar.innerHTML = `<span>Đã tải xong bản <b>${esc(s.version)}</b>. Khởi động lại để cập nhật (dữ liệu giữ nguyên).</span><button class="btn primary" id="doUpdate">Khởi động lại & cập nhật</button><button class="btn ghost" id="laterUpdate">Để sau</button>`;
    bar.hidden = false;
    $('#doUpdate').onclick = () => api.installUpdate();
    $('#laterUpdate').onclick = () => { bar.hidden = true; };
  } else if (s.status === 'available' && s.url) {
    bar.innerHTML = `<span>Có bản mới <b>${esc(s.version)}</b></span><button class="btn primary" id="doUpdate">Tải về</button><button class="btn ghost" id="laterUpdate">Để sau</button>`;
    bar.hidden = false;
    $('#doUpdate').onclick = () => api.installUpdate();
    $('#laterUpdate').onclick = () => { bar.hidden = true; };
  } else if (s.status === 'downloading' && s.version) {
    bar.innerHTML = `<span>Đang tải bản mới ${esc(s.version)}… ${s.percent || 0}%</span>`;
    bar.hidden = false;
  }
  const st = $('#updStatus');
  if (st) st.textContent = updateText(s);
}
function updateText(s) {
  if (s.enabled === false) return 'Tự cập nhật chỉ chạy ở bản đã cài.';
  return ({ idle: 'Chưa kiểm tra.', checking: 'Đang kiểm tra…', none: 'Đang dùng bản mới nhất.', downloading: `Đang tải bản ${s.version || ''}… ${s.percent || 0}%`, downloaded: `Bản ${s.version} đã tải xong, chờ khởi động lại.`, available: `Có bản mới ${s.version || ''}`, error: 'Không kiểm tra được: ' + (s.error || '') })[s.status] || '';
}
api.onUpdate(showUpdate);
api.updateState().then(showUpdate);

// ================= TUẦN LƯƠNG =================
let weekData = null;

async function renderWeek() {
  try {
    weekData = await call('getWeek', state.friday);
    const st = weekData.week.status;
    if (st === 'locked' || st === 'paid') weekData.qrs = await call('transferQrs', state.friday);
  } catch (e) { toast(e.message, true); return; }
  drawWeek();
}

function drawWeek() {
  const d = weekData;
  const w = d.week;
  const locked = w.status === 'locked' || w.status === 'paid';
  const [stLabel, stCls] = w.is_closed ? ['Quán đóng cửa', ''] : STATUS[w.status] || ['', ''];
  const rows = d.rows.filter((r) => !state.hideEmpty || Object.values(r.cells).some((c) => c.status === 'worked' || c.status === 'error'));
  const run = d.run;

  main.innerHTML = `
    <div class="head">
      <div class="weeknav">
        <button class="btn" id="prevW" title="Tuần trước">‹</button>
        <div class="range">T6 ${dm(w.week_start)} – CN ${dmy(w.week_end)}</div>
        <button class="btn" id="nextW" title="Tuần sau">›</button>
        <input type="date" id="pickW" value="${w.week_start}" title="Chọn ngày bất kỳ trong tuần">
      </div>
      <span class="pill ${stCls}">${stLabel}</span>
      <div class="spacer"></div>
      <label class="toggle"><input type="checkbox" id="closed" ${w.is_closed ? 'checked' : ''} ${locked ? 'disabled' : ''}> Quán đóng cửa tuần này</label>
    </div>

    ${locked && d.qrs ? qrBlock(d.qrs) : ''}

    <div class="card" ${w.is_closed ? 'hidden' : ''}>
      <h2>Lấy dữ liệu ca từ Google Sheet</h2>
      <div class="row">
        <input class="grow" id="link" placeholder="Dán link tab của tuần này: https://docs.google.com/spreadsheets/d/…/edit#gid=…" value="${esc(d.settings.sheet_link || '')}" ${locked ? 'disabled' : ''}>
        <button class="btn primary" id="sync" ${locked ? 'disabled' : ''}>Đồng bộ Google Sheet</button>
        ${IS_MOBILE ? '' : `<button class="btn" id="fromFile" ${locked ? 'disabled' : ''}>Nhập từ file…</button>`}
      </div>
      <div id="importMsg"></div>
    </div>

    ${w.is_closed ? '' : tipBlock(d, locked)}

    ${w.is_closed ? '' : penaltyBlock(d, locked)}

    ${w.is_closed ? '' : attendanceBlock(d, locked)}


    ${w.is_closed ? '<div class="card empty">Tuần này được đánh dấu quán đóng cửa: không tính lương và không đếm vào chu kỳ chuyên cần.</div>' : `
    <div class="head" style="margin-bottom:8px">
      <h2 style="margin:0">Ca làm & phụ cấp trong ca</h2>
      <div class="spacer"></div>
      <label class="toggle"><input type="checkbox" id="hideEmpty" ${state.hideEmpty ? 'checked' : ''}> Ẩn người không đi làm</label>
    </div>
    ${narrow() ? `<div class="scards">${rows.length ? rows.map((r) => shiftCard(r, d.days, locked)).join('') : '<div class="card empty">Chưa có dữ liệu</div>'}</div>` : `
    <div class="tablewrap" style="margin-bottom:18px">
      <table>
        <thead><tr><th style="width:150px">Nhân viên</th>${d.days.map((x) => `<th>${x.label} ${dm(x.date)}</th>`).join('')}<th class="num" style="width:70px">Giờ</th></tr></thead>
        <tbody>${rows.length ? rows.map((r) => shiftRow(r, d.days, locked)).join('') : `<tr><td colspan="5" class="empty">Chưa có dữ liệu</td></tr>`}</tbody>
      </table>
    </div>`}
    ${run ? resultBlock(run, locked) : ''}`}
  `;
  if (!w.is_closed) main.insertAdjacentHTML('beforeend', actionBar(d, locked));
  bindWeek(locked);
}

function shiftRow(r, days, locked) {
  return `<tr data-emp="${r.employeeId}" ${r.hours ? '' : 'class="dim"'}>
    <td class="name"><b>${esc(r.name)}</b>${r.fullName !== r.name ? `<small>${esc(r.fullName)}</small>` : ''}</td>
    ${days.map((d) => shiftCell(r, d, locked)).join('')}
    <td class="num">${r.hours ? hrs(r.hours) : ''}</td></tr>`;
}

function shiftCard(r, days, locked) {
  return `<div class="scard ${r.hours ? '' : 'dim'}" data-emp="${r.employeeId}">
    <div class="scard-head"><b>${esc(r.name)}</b><span>${r.hours ? hrs(r.hours) + 'h' : ''}</span></div>
    ${days.map((d) => `<div class="sday" data-day="${d.code}"><span class="dl">${d.label}</span><div>${shiftInner(r, d, locked)}</div></div>`).join('')}</div>`;
}

function shiftCell(r, d, locked) {
  return `<td class="shift" data-day="${d.code}">${shiftInner(r, d, locked)}</td>`;
}

function shiftInner(r, d, locked) {
  const c = r.cells[d.code];
  let t;
  if (c.status === 'worked') t = `<span class="t" data-edit="${d.code}">${c.in}–${c.out} <span class="h">${hrs(c.hours)}h</span>${c.source === 'manual' ? '<span class="m">sửa tay</span>' : ''}</span>`;
  else if (c.status === 'off') t = `<span class="t off" data-edit="${d.code}">off${c.source === 'manual' ? ' <span class="m">sửa tay</span>' : ''}</span>`;
  else if (c.status === 'error') t = `<span class="t error" data-edit="${d.code}">⚠ ${esc(c.error)} <span class="h">(${esc(c.rawIn || '–')} / ${esc(c.rawOut || '–')})</span></span>`;
  else t = `<span class="t none" data-edit="${d.code}">—</span>`;
  let ev = '';
  if (c.status === 'worked') {
    const e = c.events || {};
    const rain = e.RAIN_FULL ? 'RAIN_FULL' : e.RAIN_PARTIAL ? 'RAIN_PARTIAL' : '';
    ev = `<div class="ev" data-day="${d.code}">
      <select data-rain class="${rain ? 'on' : ''}" ${locked ? 'disabled' : ''} title="Mưa">
        <option value="">☂ không mưa</option>
        <option value="RAIN_PARTIAL" ${rain === 'RAIN_PARTIAL' ? 'selected' : ''}>☂ ướt 1 phần</option>
        <option value="RAIN_FULL" ${rain === 'RAIN_FULL' ? 'selected' : ''}>☂ ướt hết</option>
      </select>
      ${stepper('CARRY', 'Bưng', e.CARRY || 0, locked)}
      ${stepper('INJURY', 'Sự cố', e.INJURY || 0, locked)}
    </div>`;
  }
  return t + ev;
}

function stepper(code, label, n, locked) {
  return `<span class="step ${n ? 'on' : ''}" data-code="${code}" title="${label}: số lần"><span>${label}</span>${locked ? '' : '<button data-d="-1">−</button>'}<b>${n}</b>${locked ? '' : '<button data-d="1">+</button>'}</span>`;
}

const signed = (n) => (n < 0 ? '−' + money(-n) : money(n));
const numCell = (n, bold) => `<td class="num ${n < 0 ? 'neg' : ''}">${bold ? `<b>${signed(n)}</b>` : signed(n || 0)}</td>`;
// Khoản tính cho cả chu kỳ/cả tuần, không gắn vào 1 ngày
const WEEK_LEVEL = new Set(['ATTENDANCE']);

function resultBlock(run, locked) {
  const issues = run.issues || [];
  const items = run.items.filter((i) => i.totalAmount > 0 || issues.some((x) => x.employeeId === i.employeeId));
  const days = weekData.days;
  const view = state.resultView || 'week';
  const by = (it) => it.lines.reduce((o, l) => ((o[l.code] = (o[l.code] || 0) + l.amount), o), {});
  const byDay = (it) => it.lines.reduce((o, l) => {
    const k = !l.date || WEEK_LEVEL.has(l.code) || !days.some((d) => d.date === l.date) ? 'WEEK' : l.date;
    o[k] = (o[k] || 0) + l.amount; return o;
  }, {});
  const other = (b) => (b.RAIN_PARTIAL || 0) + (b.RAIN_FULL || 0) + (b.CARRY || 0) + (b.INJURY || 0);
  const cols = view === 'week'
    ? [['Giờ', null], ['Lương giờ', (b) => b.BASE], ['Ca 22h30–24h', (b) => b.NIGHT], ['Tiền ăn', (b) => b.MEAL], ['Xăng', (b) => b.FUEL], ['Cộng cố định', (b) => b.FIXED_DAILY],
       ['Mưa / bưng / sự cố', other], ['Tip', (b) => b.TIP], ['Chuyên cần', (b) => b.ATTENDANCE], ['Thưởng', (b) => b.BONUS], ['Phạt', (b) => b.PENALTY]]
    : [['Giờ', null], ...days.map((d) => [`${d.label} ${dm(d.date)}`, (b, bd) => bd[d.date]]), ['Cả tuần', (b, bd) => bd.WEEK]];
  const tot = cols.map(() => 0); let totAll = 0; let totHours = 0;
  const body = items.map((it) => {
    const b = by(it); const bd = byDay(it);
    const vals = cols.map(([, f], i) => { const v = f ? f(b, bd) || 0 : it.workedMinutes / 60; tot[i] += v; return v; });
    totAll += it.totalAmount; totHours += it.workedMinutes / 60;
    const open = state.openRows.has(it.employeeId);
    const acc = it.totalAmount > 0 && !it.account ? ' <span class="tag warn-tag">Chưa có TK</span>' : '';
    return `<tr class="clickable ${it.totalAmount ? '' : 'dim'}" data-item="${it.employeeId}">
      <td class="name"><b>${open ? '▾' : '▸'} ${esc(it.name)}</b>${acc}</td>
      ${vals.map((v, i) => (cols[i][1] ? numCell(v) : `<td class="num">${hrs(v)}</td>`)).join('')}${numCell(it.totalAmount, true)}</tr>
      ${open ? `<tr class="detail"><td colspan="${cols.length + 2}"><table class="lines">${it.lines.map((l) => `<tr><td style="width:120px">${CODE_NAME[l.code] || l.code}</td><td>${esc(l.description)}</td><td class="num ${l.amount < 0 ? 'neg' : ''}" style="width:110px">${signed(l.amount)}</td></tr>`).join('')}</table></td></tr>` : ''}`;
  }).join('');
  // Tổng tiền cả quán phải trả cho từng ngày
  const dayTot = { WEEK: 0 };
  for (const it of items) { const bd = byDay(it); for (const k of Object.keys(bd)) dayTot[k] = (dayTot[k] || 0) + bd[k]; }
  const dayStrip = `<div class="daytotals">${days.map((d) => `<div><small>${d.label} ${dm(d.date)}</small><b class="${(dayTot[d.date] || 0) < 0 ? 'neg' : ''}">${signed(dayTot[d.date] || 0)} ₫</b></div>`).join('')}
    ${dayTot.WEEK ? `<div><small>Cả tuần</small><b class="${dayTot.WEEK < 0 ? 'neg' : ''}">${signed(dayTot.WEEK)} ₫</b></div>` : ''}<div class="all"><small>Tổng tuần</small><b>${money(items.reduce((a, i) => a + i.totalAmount, 0))} ₫</b></div></div>`;
  const seg = `<div class="seg"><button class="${view === 'week' ? 'on' : ''}" data-view-res="week">Theo khoản</button><button class="${view === 'day' ? 'on' : ''}" data-view-res="day">Theo ngày</button></div>`;
  if (narrow()) {
    const SHORT = { BASE: 'Lương giờ', NIGHT: 'Ca đêm', MEAL: 'Ăn', FUEL: 'Xăng', FIXED_DAILY: 'Cố định', RAIN_PARTIAL: 'Mưa', RAIN_FULL: 'Mưa', CARRY: 'Bưng', INJURY: 'Sự cố', TIP: 'Tip', ATTENDANCE: 'Chuyên cần', BONUS: 'Thưởng', PENALTY: 'Phạt' };
    const cards = items.map((it) => {
      const open = state.openRows.has(it.employeeId);
      let detail;
      if (view === 'day') {
        const bd = byDay(it);
        detail = `<div class="rgrid">${days.map((d) => `<div><small>${d.label}</small><b class="${(bd[d.date] || 0) < 0 ? 'neg' : ''}">${signed(bd[d.date] || 0)}</b></div>`).join('')}${bd.WEEK ? `<div><small>Cả tuần</small><b>${signed(bd.WEEK)}</b></div>` : ''}</div>`;
      } else {
        const b = by(it); const agg = {};
        for (const [k, v] of Object.entries(b)) agg[SHORT[k] || k] = (agg[SHORT[k] || k] || 0) + v;
        detail = `<div class="rchips">${Object.entries(agg).filter(([, v]) => v).map(([k, v]) => `<span class="${v < 0 ? 'neg' : ''}">${k} ${signed(v)}</span>`).join('')}</div>`;
      }
      return `<div class="rcard clickable" data-item="${it.employeeId}">
        <div class="rcard-head"><b>${esc(it.name)}</b>${it.totalAmount > 0 && !it.account ? '<span class="tag warn-tag">Chưa có TK</span>' : ''}<span class="rtotal ${it.totalAmount < 0 ? 'neg' : ''}">${signed(it.totalAmount)} ₫</span></div>
        <div class="rsub">${hrs(it.workedMinutes / 60)} giờ</div>${detail}
        ${open ? `<div class="rlines">${it.lines.map((l) => `<div><span>${esc(l.description)}</span><b class="${l.amount < 0 ? 'neg' : ''}">${signed(l.amount)}</b></div>`).join('')}</div>` : ''}</div>`;
    }).join('');
    return `<div class="head" style="margin-bottom:8px"><h2 style="margin:0">Bảng lương</h2>${seg}</div>
      ${issues.length ? `<ul class="issues">${issues.map((i) => `<li class="${i.level}">${esc(i.name)}: ${esc(i.message)}</li>`).join('')}</ul>` : ''}
      ${dayStrip}<div class="rcards">${cards}</div>`;
  }
  return `
    <div class="head" style="margin-bottom:8px"><h2 style="margin:0">Bảng lương</h2>
      <div class="seg"><button class="${view === 'week' ? 'on' : ''}" data-view-res="week">Theo khoản</button><button class="${view === 'day' ? 'on' : ''}" data-view-res="day">Theo ngày</button></div></div>
    ${issues.length ? `<ul class="issues">${issues.map((i) => `<li class="${i.level}">${esc(i.name)}: ${esc(i.message)}</li>`).join('')}</ul>` : ''}
    ${dayStrip}
    <div class="tablewrap">
      <table>
        <thead><tr><th>Nhân viên</th>${cols.map(([h]) => `<th class="num">${h}</th>`).join('')}<th class="num">Tổng nhận</th></tr></thead>
        <tbody>${body}
          <tr class="total"><td>Tổng (${items.filter((i) => i.totalAmount > 0).length} người)</td>${tot.map((v, i) => (cols[i][1] ? numCell(v) : `<td class="num">${hrs(totHours)}</td>`)).join('')}${numCell(totAll)}</tr>
        </tbody>
      </table>
    </div>`;
}

function tipBlock(d, locked) {
  const unitLabel = d.tipUnit === 1000 ? 'nghìn đồng' : d.tipUnit === 1 ? 'đồng' : `× ${money(d.tipUnit)}đ`;
  return `<div class="card"><div class="head" style="margin-bottom:8px"><h2 style="margin:0">Tiền tip</h2></div>
    <div class="tips">${d.tips.map((t) => `<div class="tip">
      <label class="f"><span>${t.label} ${dm(t.date)}${t.source === 'manual' ? ' <span class="m">sửa tay</span>' : ''}</span>
        <input type="number" step="0.5" min="0" data-tip="${t.code}" value="${t.amount ? t.value : ''}" placeholder="0" ${locked ? 'disabled' : ''}></label>
      <div class="hint">${t.amount ? `${money(t.share)} ₫ × ${t.workers} người` : ''}</div></div>`).join('')}</div></div>`;
}

function penaltyBlock(d, locked) {
  const list = d.deductions || [];
  const dayLabel = (x) => (x.day_code ? `${d.days.find((dd) => dd.code === x.day_code).label} ${dm(x.work_date)}` : 'Cả tuần');
  return `<div class="card"><div class="head" style="margin-bottom:${list.length ? 8 : 0}px"><h2 style="margin:0">Thưởng / Phạt</h2>
    <div class="spacer"></div>${locked ? '' : '<button class="btn" data-add-adj="bonus">+ Thưởng</button><button class="btn" data-add-adj="penalty">+ Phạt</button>'}</div>
    ${list.length ? `<table><tbody>
      ${list.map((x) => { const bonus = x.kind === 'bonus'; return `<tr><td><b>${esc(x.sheet_name)}</b></td><td>${dayLabel(x)}</td><td>${esc(x.reason)}</td>
        <td class="num ${bonus ? 'pos' : 'neg'}">${bonus ? '+' : '−'}${money(x.amount)}</td>
        <td style="width:130px">${locked ? '' : `<button class="btn ghost" data-pen-edit="${x.id}">Sửa</button><button class="btn ghost danger" data-pen-del="${x.id}">Xoá</button>`}</td></tr>`; }).join('')}
    </tbody></table>` : ''}</div>`;
}

function attendanceBlock(d, locked) {
  const list = d.attendance || [];
  if (!list.length) return '';
  const row = (a) => {
    let info = '';
    if (a.status === 'not_started') info = '<span class="sub">Chưa tới ngày bắt đầu đi làm</span>';
    else if (a.status === 'closed_week') info = '<span class="sub">Tuần đóng cửa</span>';
    else info = `<span class="sub">Chốt ngày ${a.day} · ${dm(a.cycleStart)}–${dm(a.cycleEnd)} · nhận tuần ${dm(a.payFriday)}</span>`;
    const weeks = (a.weeks || []).map((x) => {
      let v;
      if (x.missing || x.override) {
        v = `<select data-att="${a.employeeId}" data-week="${x.week}" class="${x.missing ? 'att-miss' : ''}" ${locked ? 'disabled' : ''}>
          <option value="">Thiếu dữ liệu</option>
          <option value="full" ${x.override === 'full' ? 'selected' : ''}>Đủ</option>
          <option value="not_full" ${x.override === 'not_full' ? 'selected' : ''}>Không đủ</option></select>`;
      } else v = x.absent ? `<span class="att-bad">Nghỉ ${x.absent} ngày</span>` : '<span class="att-ok">Đủ</span>';
      return `<div class="attw"><small>${dm(x.week)}</small>${v}</div>`;
    }).join('');
    const res = a.status === 'eligible' ? `<span class="pill ok">Được ${money(a.amount)} ₫</span>`
      : a.status === 'lost' ? '<span class="pill err">Mất chuyên cần</span>'
      : a.status === 'missing' ? '<span class="pill warn">Cần tích tuần thiếu</span>' : '';
    return `<tr><td style="width:150px"><b>${esc(a.name)}</b></td><td>${info}<div class="attweeks">${weeks}</div></td><td class="num" style="width:180px">${res}</td></tr>`;
  };
  return `<div class="card"><div class="head" style="margin-bottom:8px"><h2 style="margin:0">Chuyên cần</h2></div>
    <table><tbody>${list.map(row).join('')}</tbody></table></div>`;
}

async function editPenalty(x, kind) {
  const d = weekData;
  x = x || { employee_id: '', day_code: '', amount: '', reason: '', kind };
  const bonus = (x.kind || kind) === 'bonus';
  const emps = d.rows.slice().sort((a, b) => a.name.localeCompare(b.name, 'vi'));
  const res = await openDialog(`<form method="dialog">
    <div class="dlg-head"><h2>${x.id ? 'Sửa' : 'Thêm'} ${bonus ? 'tiền thưởng' : 'tiền phạt'}</h2></div>
    <div class="dlg-body">
      <label class="f"><span>Nhân viên</span><select name="emp" required><option value="">— chọn —</option>
        ${emps.map((r) => `<option value="${r.employeeId}" ${r.employeeId === x.employee_id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label>
      <label class="f"><span>Ngày</span><select name="day"><option value="">Cả tuần</option>
        ${d.days.map((dd) => `<option value="${dd.code}" ${dd.code === x.day_code ? 'selected' : ''}>${dd.label} ${dm(dd.date)}</option>`).join('')}</select></label>
      <label class="f"><span>Số tiền (₫)</span><input name="amount" type="number" min="1000" step="1000" value="${x.amount || ''}" ></label>
      <label class="f"><span>Lý do</span><input name="reason" maxlength="120" value="${esc(x.reason || '')}"></label>
      <div class="full err-text" id="penErr"></div>
    </div>
    <div class="dlg-foot"><button class="btn" value="cancel" formnovalidate>Huỷ</button><button class="btn primary" id="savePen">Lưu</button></div></form>`, (dl) => {
    dl.querySelector('#savePen').onclick = async (ev) => {
      ev.preventDefault();
      const f = dl.querySelector('form');
      try {
        weekData = await call('saveDeduction', state.friday, { id: x.id, kind: bonus ? 'bonus' : 'penalty', employeeId: Number(f.emp.value), dayCode: f.day.value, amount: Number(f.amount.value), reason: f.reason.value });
        dl.close('saved');
      } catch (err) { dl.querySelector('#penErr').textContent = err.message; }
    };
  });
  if (res === 'saved') drawWeek();
}

// Quét QR theo luồng: mỗi lần chỉ hiện 1 người chưa chuyển; đánh dấu xong thì ẩn đi, người kế tiếp hiện lên
function qrQueue(q) {
  const all = [...q.items, ...(q.cash || []).map((c) => ({ ...c, cash: true }))].filter((x) => !x.paidAt);
  const skipped = state.qrSkip || [];
  return [...all.filter((x) => !skipped.includes(x.employeeId)), ...skipped.map((id) => all.find((x) => x.employeeId === id)).filter(Boolean)];
}

function qrBlock(q) {
  const queue = qrQueue(q);
  const cur = queue[0];
  const pct = q.total ? Math.round((q.paid / q.total) * 100) : 100;
  const head = `<div class="qrflow-head"><h2>Chuyển khoản</h2><span class="pill ${q.paid === q.total ? 'ok' : 'warn'}">${q.paid}/${q.total}</span>
    <div class="spacer"></div>
    ${state.qrLast ? '<button class="btn ghost" id="qrUndo">Hoàn tác</button>' : ''}
    ${queue.length > 1 ? '<button class="btn ghost" id="paidAll">Đã chuyển hết</button>' : ''}</div>
    <div class="qrbar"><span style="width:${pct}%"></span></div>`;
  if (!cur) return `<div class="card qrflow">${head}<div class="qrdone">✓ Đã chuyển đủ ${q.total} người</div></div>`;
  const pic = cur.cash
    ? '<div class="qrbig qrcash">Tiền mặt</div>'
    : cur.qr ? `<img class="qrbig" src="${cur.qr}" alt="QR ${esc(cur.name)}" data-zoom="${cur.employeeId}">` : `<div class="qrbig qrerr">${esc(cur.error)}</div>`;
  return `<div class="card qrflow">${head}
    <div class="qrflow-body">${pic}
      <div class="qrwho">
        <div class="qrname">${esc(cur.name)}</div>
        <div class="qramt">${money(cur.amount)} ₫</div>
        ${cur.cash ? '' : `<div class="qracc">${esc(cur.holder || '')}</div><div class="qracc mono">${esc(cur.accountNumber || '')}</div><div class="qracc">${esc(cur.bankName || '')}</div>`}
        <div class="qrbtns"><button class="btn primary big" id="qrNext" data-id="${cur.employeeId}">✓ Đã chuyển${queue.length > 1 ? ' → tiếp theo' : ''}</button>
          ${queue.length > 1 ? `<button class="btn" id="qrSkip" data-id="${cur.employeeId}">Bỏ qua</button>` : ''}</div>
      </div>
    </div></div>`;
}

function actionBar(d, locked) {
  const run = d.run;
  if (locked) {
    return `<div class="actionbar">
      <span class="pill ${d.week.status === 'paid' ? 'ok' : 'lock'}">${d.week.status === 'paid' ? '✓ Đã trả đủ' : '✓ Đã xác nhận'}</span>
      ${narrow() ? `<button class="btn" id="showFiles">File Excel</button>` : `<div class="files">${d.exports.map((x) => `<span class="file" data-open="${esc(x.file_path)}"><span class="x">X</span>${esc(x.file_name)}</span>`).join('')}</div>`}
      ${d.exports[0] && !IS_MOBILE ? `<button class="btn" data-folder="${esc(d.exports[0].file_path)}">Mở thư mục</button>` : ''}
      <div class="spacer"></div>
      <span class="sum">Chuyển<b>${money(d.qrs ? d.qrs.items.reduce((a, x) => a + x.amount, 0) : run && run.total_amount)} ₫</b>${d.qrs && d.qrs.cash.length ? ` · trả riêng ${money(d.qrs.cash.reduce((a, x) => a + x.amount, 0))} ₫` : ''}</span>
      <button class="btn" id="unlock">${narrow() ? 'Mở khoá' : 'Mở khoá để tính lại'}</button></div>`;
  }
  const hasData = d.rows.some((r) => Object.values(r.cells).some((c) => c.status !== 'none'));
  return `<div class="actionbar">
    <button class="btn big" id="calc" ${hasData ? '' : 'disabled'}>${run ? 'Tính lại' : 'Tính lương'}</button>
    ${run ? `<span class="sum">Tổng<b>${money(run.total_amount)} ₫</b></span>` : ''}
    <div class="spacer"></div>
    <button class="btn primary big" id="confirm" ${run ? '' : 'disabled'}>${narrow() ? 'Xác nhận lương' : 'Xác nhận lương & xuất 2 file Excel'}</button></div>`;
}

function bindWeek(locked) {
  const move = (n) => { state.friday = addDays(weekData.week.week_start, n); state.openRows.clear(); state.qrSkip = []; state.qrLast = null; renderWeek(); };
  $('#prevW').onclick = () => move(-7);
  $('#nextW').onclick = () => move(7);
  $('#pickW').onchange = (e) => { if (e.target.value) { state.friday = fridayOf(e.target.value); state.qrSkip = []; state.qrLast = null; renderWeek(); } };
  $('#closed').onchange = (e) => busy(main, async () => { weekData = await call('setWeekClosed', state.friday, e.target.checked); drawWeek(); });
  const hide = $('#hideEmpty'); if (hide) hide.onchange = (e) => { state.hideEmpty = e.target.checked; drawWeek(); };

  const sync = $('#sync');
  if (sync) sync.onclick = () => busy(main, async () => {
    const r = await call('syncFromGoogle', state.friday, $('#link').value);
    weekData = r.week; drawWeek(); showImport(r);
  });
  const ff = $('#fromFile');
  if (ff) ff.onclick = async () => {
    const f = await api.pickFile({ title: 'Chọn file đăng ký ca', filters: [{ name: 'Excel / CSV', extensions: ['xlsx', 'csv'] }] });
    if (!f) return;
    busy(main, async () => { const r = await call('importFile', state.friday, f); weekData = r.week; drawWeek(); showImport(r); });
  };

  main.querySelectorAll('[data-edit]').forEach((el) => {
    if (locked) return;
    el.onclick = () => editShift(Number(el.closest('[data-emp]').dataset.emp), el.dataset.edit);
  });
  main.querySelectorAll('select[data-rain]').forEach((s) => {
    s.onchange = () => {
      const emp = Number(s.closest('[data-emp]').dataset.emp); const day = s.closest('.ev').dataset.day;
      s.classList.toggle('on', !!s.value);
      quickEdit('setEvent', state.friday, emp, day, s.value || 'RAIN_FULL', s.value ? 1 : 0);
    };
  });
  main.querySelectorAll('.step button').forEach((b) => {
    b.onclick = () => {
      const st = b.closest('.step'); const emp = Number(b.closest('[data-emp]').dataset.emp); const day = b.closest('.ev').dataset.day;
      const n = Math.max(0, Number(st.querySelector('b').textContent) + Number(b.dataset.d));
      st.querySelector('b').textContent = n; st.classList.toggle('on', n > 0);
      quickEdit('setEvent', state.friday, emp, day, st.dataset.code, n);
    };
  });
  main.querySelectorAll('[data-item]').forEach((tr) => {
    tr.onclick = () => { const id = Number(tr.dataset.item); state.openRows.has(id) ? state.openRows.delete(id) : state.openRows.add(id); drawWeek(); };
  });
  const calc = $('#calc');
  if (calc) calc.onclick = () => busy(main, async () => { weekData = await call('calculate', state.friday); drawWeek(); toast('Đã tính lương'); });
  const conf = $('#confirm');
  if (conf) conf.onclick = () => confirmPayroll();
  const sf = $('#showFiles');
  if (sf) sf.onclick = () => {
    openDialog(`<form method="dialog"><div class="dlg-head"><h2>File Excel</h2></div>
      <div class="dlg-body"><div class="files full" style="flex-direction:column">${weekData.exports.map((x) => `<span class="file" data-open="${esc(x.file_path)}"><span class="x">X</span>${esc(x.file_name)}</span>`).join('')}</div></div>
      <div class="dlg-foot"><button class="btn primary" value="ok">Đóng</button></div></form>`, (dl) => {
      dl.querySelectorAll('[data-open]').forEach((el) => { el.onclick = (ev) => { ev.preventDefault(); api.openPath(el.dataset.open); }; });
    });
  };
  const un = $('#unlock');
  if (un) un.onclick = async () => {
    const ok = await openDialog(`<form method="dialog"><div class="dlg-head"><h2>Mở khoá tuần này?</h2></div>
      <div class="dlg-body"><p class="full" style="margin:0">Bảng lương đã xác nhận sẽ bị huỷ để bạn sửa và tính lại. Hai file Excel cũ vẫn giữ nguyên trong thư mục; lần xác nhận sau sẽ xuất file mới có hậu tố _v2.</p></div>
      <div class="dlg-foot"><button class="btn" value="no">Thôi</button><button class="btn primary" value="yes">Mở khoá</button></div></form>`);
    if (ok === 'yes') busy(main, async () => { await call('unlock', state.friday); await renderWeek(); });
  };
  main.querySelectorAll('select[data-att]').forEach((sel) => {
    sel.onchange = () => busy(null, async () => {
      sel.classList.toggle('att-miss', !sel.value);
      quickEdit('setAttendanceOverride', state.friday, Number(sel.dataset.att), sel.dataset.week, sel.value || null);
      
    });
  });
  main.querySelectorAll('[data-add-adj]').forEach((b) => { b.onclick = () => editPenalty(null, b.dataset.addAdj); });
  main.querySelectorAll('[data-view-res]').forEach((b) => { b.onclick = () => { state.resultView = b.dataset.viewRes; drawWeek(); }; });
  main.querySelectorAll('[data-pen-edit]').forEach((b) => { b.onclick = () => editPenalty(weekData.deductions.find((x) => x.id === Number(b.dataset.penEdit))); });
  main.querySelectorAll('[data-pen-del]').forEach((b) => {
    b.onclick = async () => {
      const x = weekData.deductions.find((y) => y.id === Number(b.dataset.penDel));
      const ok = await openDialog(`<form method="dialog"><div class="dlg-head"><h2>Xoá khoản này?</h2></div><div class="dlg-body"><p class="full" style="margin:0">${esc(x.sheet_name)}: ${x.kind === 'bonus' ? '+' : '−'}${money(x.amount)} ₫ (${esc(x.reason)})</p></div><div class="dlg-foot"><button class="btn" value="no">Thôi</button><button class="btn primary" value="yes">Xoá</button></div></form>`);
      if (ok === 'yes') busy(main, async () => { weekData = await call('deleteDeduction', state.friday, x.id); drawWeek(); });
    };
  });
  main.querySelectorAll('input[data-tip]').forEach((inp) => {
    inp.onchange = () => quickEdit('setTip', state.friday, inp.dataset.tip, inp.value);
  });
  const qn = $('#qrNext');
  if (qn) qn.onclick = () => busy(main, async () => {
    const id = Number(qn.dataset.id);
    await call('markPaid', state.friday, id, true);
    state.qrLast = id; state.qrSkip = (state.qrSkip || []).filter((x) => x !== id);
    await renderWeek();
  });
  const qs = $('#qrSkip');
  if (qs) qs.onclick = () => { const id = Number(qs.dataset.id); state.qrSkip = [...(state.qrSkip || []).filter((x) => x !== id), id]; drawWeek(); };
  const qu = $('#qrUndo');
  if (qu) qu.onclick = () => busy(main, async () => { await call('markPaid', state.friday, state.qrLast, false); state.qrSkip = []; state.qrLast = null; await renderWeek(); });
  const pa = $('#paidAll');
  if (pa) pa.onclick = () => busy(main, async () => { await call('markPaid', state.friday, null, true); state.qrLast = null; await renderWeek(); });
  main.querySelectorAll('[data-zoom]').forEach((img) => {
    img.onclick = () => {
      const x = weekData.qrs.items.find((i) => i.employeeId === Number(img.dataset.zoom));
      openDialog(`<form method="dialog"><div class="dlg-head"><h2>${esc(x.name)} · ${money(x.amount)} ₫</h2></div>
        <div class="dlg-body"><img class="full" style="width:100%;max-width:420px;margin:auto;image-rendering:pixelated" src="${x.qr}"></div>
        <div class="dlg-foot"><button class="btn primary" value="ok">Đóng</button></div></form>`);
    };
  });
  main.querySelectorAll('[data-open]').forEach((el) => { el.onclick = () => api.openPath(el.dataset.open); });
  main.querySelectorAll('[data-folder]').forEach((el) => { el.onclick = () => api.showInFolder(el.dataset.folder); });
}

function showImport(r) {
  const box = $('#importMsg');
  const msgs = [`<li class="info">Đã đọc ${r.imported} nhân viên từ sheet.</li>`];
  for (const t of r.tipWarnings || []) msgs.push(`<li class="warning">Tip: ${esc(t)}</li>`);
  if (r.unknown.length) msgs.push(`<li class="warning">Tên chưa có trong danh sách nhân viên, chưa được tính: <b>${r.unknown.map(esc).join(', ')}</b>.
    <button class="btn" id="addUnknown" style="margin-left:8px">Thêm các tên này</button></li>`);
  box.innerHTML = `<ul class="issues" style="margin:10px 0 0">${msgs.join('')}</ul>`;
  const add = $('#addUnknown');
  if (add) add.onclick = () => busy(main, async () => {
    const r2 = await call('addEmployeesAndReimport', state.friday, r.unknown);
    weekData = r2.week; drawWeek(); showImport(r2);
    toast(`Đã thêm ${r.unknown.length} nhân viên`);
  });
}

async function editShift(empId, dayCode) {
  const r = weekData.rows.find((x) => x.employeeId === empId);
  const c = r.cells[dayCode];
  const day = weekData.days.find((x) => x.code === dayCode);
  const res = await openDialog(`<form method="dialog">
    <div class="dlg-head"><h2>Sửa ca: ${esc(r.name)} · ${day.label} ${dmy(day.date)}</h2></div>
    <div class="dlg-body">
      <label class="f"><span>Giờ vào</span><input name="in" value="${esc(c.status === 'worked' ? c.in : c.rawIn || '')}" autofocus></label>
      <label class="f"><span>Giờ ra</span><input name="out" value="${esc(c.status === 'worked' ? c.out : c.rawOut || '')}"></label>
    </div>
    <div class="dlg-foot"><button class="btn" value="cancel">Huỷ</button><button class="btn primary" value="ok">Lưu</button></div></form>`);
  if (res !== 'ok') return;
  const f = dlg.querySelector('form');
  busy(main, async () => { weekData = await call('setShiftManual', state.friday, empId, dayCode, f.in.value, f.out.value); drawWeek(); });
}

async function confirmPayroll() {
  let pre;
  try { pre = await call('preflight', state.friday); } catch (e) { toast(e.message, true); return; }
  if (pre.errors.length) {
    await openDialog(`<form method="dialog"><div class="dlg-head"><h2>Chưa xuất được file</h2></div>
      <div class="dlg-body"><ul class="issues full">${pre.errors.map((e) => `<li class="error">${esc(e)}</li>`).join('')}</ul></div>
      <div class="dlg-foot"><button class="btn" value="emp" id="toEmp">Mở trang Nhân viên</button><button class="btn primary" value="ok">Đóng</button></div></form>`);
    if (dlg.returnValue === 'emp') go('employees');
    return;
  }
  const run = pre.data.run;
  const n = pre.transferCount;
  const skipTotal = pre.skipped.reduce((a, x) => a + x.amount, 0);
  const ok = await openDialog(`<form method="dialog"><div class="dlg-head"><h2>Xác nhận lương tuần ${dm(pre.data.week.week_start)} – ${dmy(pre.data.week.week_end)}</h2></div>
    <div class="dlg-body"><div class="full">
      <p style="margin-top:0">Chuyển khoản cho <b>${n} người</b> · <b>${money(run.total_amount - skipTotal)} ₫</b>. App sẽ khoá tuần này và xuất 2 file:</p>
      <ul><li>BangLuong_${pre.data.week.week_start.split('-').reverse().join('-')}_${pre.data.week.week_end.split('-').reverse().join('-')}.xlsx</li>
      <li>DanhSachThanhToan_${pre.data.week.week_start.split('-').reverse().join('-')}_${pre.data.week.week_end.split('-').reverse().join('-')}.xlsx</li></ul>
      ${pre.skipped.length ? `<ul class="issues"><li class="warning">Không có trong danh sách chuyển vì chưa có tài khoản ngân hàng, cần trả riêng: ${pre.skipped.map((x) => `<b>${esc(x.name)}</b> ${money(x.amount)} ₫`).join(', ')}.</li></ul>` : ''}
    </div></div>
    <div class="dlg-foot"><button class="btn" value="no">Huỷ</button><button class="btn primary" value="yes">Xác nhận & xuất</button></div></form>`);
  if (ok !== 'yes') return;
  busy(main, async () => {
    const r = await call('confirm', state.friday);
    await renderWeek();
    window.scrollTo(0, 0); main.scrollTo(0, 0);
    toast('Đã xuất 2 file Excel');
    api.showInFolder(r.transferFile);
  });
}

// ================= NHÂN VIÊN =================
let banks = [];
async function renderEmployees() {
  let emps;
  try { [emps, banks] = await Promise.all([call('listEmployees'), call('listBanks')]); } catch (e) { toast(e.message, true); return; }
  const active = emps.filter((e) => e.is_active);
  const missingRate = active.filter((e) => e.hourly_rate === null).length;
  const missingAcc = active.filter((e) => !e.account).length;
  main.innerHTML = `
    <div class="head"><h1>Nhân viên</h1><span class="sub">${active.length} đang làm${missingRate ? ` · <span class="missing">${missingRate} chưa có đơn giá</span>` : ''}${missingAcc ? ` · <span class="missing">${missingAcc} chưa có tài khoản</span>` : ''}</span>
      <div class="spacer"></div>
      ${IS_MOBILE ? '' : `<button class="btn" id="tplAcc">Xuất file mẫu tài khoản</button>
      <button class="btn" id="impAcc">Nhập tài khoản từ Excel…</button>`}
      <button class="btn primary" id="addEmp">+ Thêm</button></div>
    <div id="accMsg"></div>
    ${narrow() ? `<div class="ecards">${emps.map((e) => `<div class="ecard ${e.is_active ? '' : 'dim'}" data-edit="${e.id}">
      <div class="ecard-head"><b>${esc(e.sheet_name)}</b>${e.is_active ? '' : '<span class="tag">đã nghỉ</span>'}<span class="erate">${e.hourly_rate === null ? '<span class="missing">chưa có đơn giá</span>' : money(e.hourly_rate) + ' ₫/giờ'}</span></div>
      <div class="etags">${e.rules.NIGHT ? '<span class="tag">22h30–24h</span>' : ''}${e.rules.ATTENDANCE ? `<span class="tag">Chuyên cần ngày ${e.attendance_day || 15}</span>` : ''}${e.rules.FIXED_DAILY ? `<span class="tag">+${money(e.rules.FIXED_DAILY.amount_override || 80000)}/ngày</span>` : ''}${e.rules.FUEL && e.rules.FUEL.amount_override ? `<span class="tag">Xăng ${money(e.rules.FUEL.amount_override)}</span>` : ''}</div>
      <div class="eacc">${e.account ? `${esc(e.account.account_holder)} · <span class="mono">${esc(e.account.account_number)}</span>` : '<span class="missing">chưa có tài khoản</span>'}</div></div>`).join('')}</div>` : `
    <div class="tablewrap"><table>
      <thead><tr><th>Tên trên sheet</th><th>Họ tên</th><th class="num">Đơn giá/giờ</th><th>Bắt đầu làm</th><th>Phụ cấp riêng</th><th>Tài khoản nhận lương</th><th></th></tr></thead>
      <tbody>${emps.map((e) => `<tr class="${e.is_active ? '' : 'dim'}">
        <td><b>${esc(e.sheet_name)}</b>${e.is_active ? '' : ' <span class="tag">đã nghỉ</span>'}</td>
        <td>${esc(e.full_name)}</td>
        <td class="num">${e.hourly_rate === null ? '<span class="missing">chưa nhập</span>' : money(e.hourly_rate)}</td>
        <td>${e.first_work_date ? dmy(e.first_work_date) : ''}</td>
        <td>${e.rules.NIGHT ? '<span class="tag">22h30–24h</span>' : ''}${e.rules.ATTENDANCE ? `<span class="tag">Chuyên cần ngày ${e.attendance_day || 15}</span>` : ''}${e.rules.FIXED_DAILY ? `<span class="tag">+${money(e.rules.FIXED_DAILY.amount_override || 80000)}/ngày</span>` : ''}${e.rules.FUEL && e.rules.FUEL.amount_override ? `<span class="tag">Xăng ${money(e.rules.FUEL.amount_override)}/ngày</span>` : ''}</td>
        <td>${e.account ? `${esc(e.account.account_holder)}<br><span class="mono">${esc(e.account.account_number)}</span> · <span class="sub">${esc(e.account.bank_name)}</span>` : '<span class="missing">chưa có</span>'}</td>
        <td><button class="btn ghost" data-edit="${e.id}">Sửa</button></td></tr>`).join('')}</tbody></table></div>`}`;
  $('#addEmp').onclick = () => editEmployee(null);
  main.querySelectorAll('[data-edit]').forEach((b) => { b.onclick = () => editEmployee(emps.find((x) => x.id === Number(b.dataset.edit))); });
  if ($('#tplAcc')) $('#tplAcc').onclick = async () => {
    const f = await api.saveFile({ defaultPath: 'TaiKhoanNhanVien.xlsx', filters: [{ name: 'Excel', extensions: ['xlsx'] }] });
    if (f) busy(main, async () => { await call('exportAccountTemplate', f); toast('Đã tạo file mẫu'); api.showInFolder(f); });
  };
  if ($('#impAcc')) $('#impAcc').onclick = async () => {
    const f = await api.pickFile({ title: 'Chọn file tài khoản', filters: [{ name: 'Excel', extensions: ['xlsx'] }] });
    if (!f) return;
    busy(main, async () => {
      const r = await call('importAccounts', f);
      await renderEmployees();
      $('#accMsg').innerHTML = `<ul class="issues"><li class="info">Đã cập nhật ${r.ok.length} tài khoản.</li>${r.failed.map((x) => `<li class="error">Dòng ${x.row} (${esc(x.name)}): ${esc(x.reason)}</li>`).join('')}</ul>`;
    });
  };
}

async function editEmployee(e) {
  const isNew = !e;
  e = e || { sheet_name: '', full_name: '', rules: {}, is_active: 1, hourly_rate: null, account: null };
  const acc = e.account || {};
  const res = await openDialog(`<form method="dialog" id="empForm">
    <div class="dlg-head"><h2>${isNew ? 'Thêm nhân viên' : 'Sửa: ' + esc(e.sheet_name)}</h2></div>
    <div class="dlg-body">
      <label class="f"><span>Tên trên sheet *</span><input name="sheet_name" value="${esc(e.sheet_name)}" required></label>
      <label class="f"><span>Họ tên đầy đủ</span><input name="full_name" value="${esc(e.full_name)}"></label>
      <label class="f"><span>Đơn giá giờ (₫)</span><input name="hourly_rate" type="number" min="0" step="500" value="${e.hourly_rate ?? ''}"></label>
      <label class="f"><span>Áp dụng từ ngày</span><input name="rate_from" type="date" value="${e.hourly_rate === null ? '' : todayIso()}"></label>
      <label class="f"><span>Ngày bắt đầu đi làm</span><input name="first_work_date" type="date" value="${e.first_work_date || ''}"></label>
      <label class="f"><span>Số điện thoại</span><input name="phone" value="${esc(e.phone || '')}"></label>
      <fieldset class="full"><legend>Phụ cấp riêng</legend>
        <label class="check"><input type="checkbox" name="r_night" ${e.rules.NIGHT ? 'checked' : ''}> Ca 22h30–24h tính 40.000/giờ (khi vào 16h–17h và ra 24h)</label>
        <label class="check"><input type="checkbox" name="r_att" ${e.rules.ATTENDANCE ? 'checked' : ''}> Chuyên cần mỗi tháng, nhận ngày
          <input name="att_day" type="number" min="1" max="31" style="width:80px" value="${e.attendance_day || 15}"> hằng tháng (nghỉ tối đa 1 ngày)</label>
        <label class="check"><input type="checkbox" name="r_fixed" ${e.rules.FIXED_DAILY ? 'checked' : ''}> Cộng cố định mỗi ngày đi làm:
          <input name="fixed_amt" type="number" step="1000" style="width:110px" value="${e.rules.FIXED_DAILY ? e.rules.FIXED_DAILY.amount_override || 80000 : 80000}"> ₫</label>
        <label class="check">Tiền xăng riêng mỗi ngày đi làm:
          <input name="fuel_amt" type="number" min="0" step="1000" style="width:110px" value="${e.rules.FUEL && e.rules.FUEL.amount_override ? e.rules.FUEL.amount_override : ''}" placeholder="mặc định"> ₫</label>
      </fieldset>
      <fieldset class="full"><legend>Tài khoản nhận lương</legend>
        <div class="dlg-body" style="padding:0">
          <label class="f"><span>Tên người hưởng</span><input name="holder" maxlength="70" value="${esc(acc.account_holder || '')}" placeholder="Như trên tài khoản ngân hàng"></label>
          <label class="f"><span>Số tài khoản</span><input name="number" maxlength="25" class="mono" value="${esc(acc.account_number || '')}"></label>
          <label class="f full"><span>Ngân hàng</span><input name="bank" list="bankList" value="${esc(acc.bank_name || '')}" placeholder="Gõ để tìm, vd. Quân Đội, VCB, TCB"></label>
          <datalist id="bankList">${banks.map((b) => `<option value="${esc(b.name)}">`).join('')}</datalist>
        </div>
      </fieldset>
      <label class="check full"><input type="checkbox" name="is_active" ${e.is_active ? 'checked' : ''}> Đang làm</label>
      <div class="full err-text" id="empErr"></div>
    </div>
    <div class="dlg-foot">${isNew ? '' : '<button class="btn danger left" value="delete" formnovalidate>Xoá</button>'}<button class="btn" value="cancel" formnovalidate>Huỷ</button><button class="btn primary" value="save" id="saveEmp">Lưu</button></div></form>`, (d) => {
    d.querySelector('#saveEmp').onclick = async (ev) => {
      ev.preventDefault();
      const f = d.querySelector('form');
      if (!f.sheet_name.value.trim()) { d.querySelector('#empErr').textContent = 'Cần nhập tên trên sheet'; return; }
      const rules = {};
      if (f.r_night.checked) rules.NIGHT = {};
      if (f.r_att.checked) rules.ATTENDANCE = {};
      if (f.r_fixed.checked) rules.FIXED_DAILY = { amount_override: Number(f.fixed_amt.value) || null };
      if (Number(f.fuel_amt.value) > 0) rules.FUEL = { amount_override: Number(f.fuel_amt.value) };
      const hasAcc = f.holder.value.trim() || f.number.value.trim() || f.bank.value.trim();
      if (hasAcc && !banks.some((b) => b.name === f.bank.value.trim())) { d.querySelector('#empErr').textContent = 'Chọn ngân hàng đúng theo danh sách gợi ý (danh sách của mẫu chuyển khoản).'; return; }
      const payload = {
        id: e.id, sheet_name: f.sheet_name.value, full_name: f.full_name.value || f.sheet_name.value, phone: f.phone.value,
        first_work_date: f.first_work_date.value || null, is_active: f.is_active.checked, attendance_day: f.r_att.checked ? Number(f.att_day.value) || 15 : (e.attendance_day || null),
        hourly_rate: f.hourly_rate.value === '' ? null : Number(f.hourly_rate.value), rate_from: f.rate_from.value || '2000-01-01', rules,
        account: hasAcc ? { account_holder: f.holder.value, account_number: f.number.value, bank_name: f.bank.value } : null,
      };
      try { await call('saveEmployee', payload); d.close('saved'); } catch (err) { d.querySelector('#empErr').textContent = err.message; }
    };
  });
  if (res === 'delete') {
    const sure = await openDialog(`<form method="dialog"><div class="dlg-head"><h2>Xoá ${esc(e.sheet_name)}?</h2></div><div class="dlg-body"><p class="full" style="margin:0">Nếu nhân viên đã có trong bảng lương cũ, app chỉ chuyển sang "đã nghỉ" để giữ lịch sử.</p></div><div class="dlg-foot"><button class="btn" value="no">Thôi</button><button class="btn primary" value="yes">Xoá</button></div></form>`);
    if (sure !== 'yes') return;
    const r = await busy(main, () => call('deleteEmployee', e.id));
    if (r && r.deactivated) toast('Đã chuyển sang "đã nghỉ"');
  }
  if (res === 'saved' || res === 'delete') renderEmployees();
}

// ================= LỊCH SỬ =================
async function renderHistory() {
  let runs;
  try { runs = await call('history'); } catch (e) { toast(e.message, true); return; }
  const files = (r) => `<div class="files">${r.exports.map((x) => `<span class="file" data-open="${esc(x.file_path)}" title="${esc(x.file_path)}"><span class="x">X</span>${esc(x.file_name)}${x.exists ? '' : ' <span class="missing">(đã bị xoá)</span>'}</span>`).join('')}</div>`;
  main.innerHTML = `<div class="head"><h1>Lịch sử</h1></div>
    ${runs.length && narrow() ? `<div class="hcards">${runs.map((r) => `<div class="card ${r.status === 'void' ? 'dim' : ''}">
      <div class="rcard-head"><a href="#" data-week="${r.week_start}"><b>T6 ${dm(r.week_start)} – CN ${dmy(r.week_end)}</b></a><span class="rtotal">${money(r.total_amount)} ₫</span></div>
      <div class="rsub">${r.status === 'final' ? 'Đã xác nhận' : 'Đã huỷ'} · ${r.people} người</div>${files(r)}</div>`).join('')}</div>` : runs.length ? `<div class="tablewrap"><table><thead><tr><th>Tuần</th><th>Trạng thái</th><th class="num">Số người</th><th class="num">Tổng tiền</th><th>Xác nhận lúc</th><th>File</th></tr></thead><tbody>
    ${runs.map((r) => `<tr class="${r.status === 'void' ? 'dim' : ''}"><td><a href="#" data-week="${r.week_start}">T6 ${dm(r.week_start)} – CN ${dmy(r.week_end)}</a></td>
      <td>${r.status === 'final' ? '<span class="pill ok">Đã xác nhận</span>' : '<span class="pill">Đã huỷ</span>'}</td>
      <td class="num">${r.people}</td><td class="num">${money(r.total_amount)}</td><td>${esc(r.locked_at || '')}</td>
      <td><div class="files">${r.exports.map((x) => `<span class="file" data-open="${esc(x.file_path)}" title="${esc(x.file_path)}"><span class="x">X</span>${esc(x.file_name)}${x.exists ? '' : ' <span class="missing">(đã bị xoá)</span>'}</span>`).join('')}</div></td></tr>`).join('')}
    </tbody></table></div>` : '<div class="card empty">Chưa có tuần nào được xác nhận.</div>'}`;
  main.querySelectorAll('[data-open]').forEach((el) => { el.onclick = () => api.openPath(el.dataset.open); });
  main.querySelectorAll('[data-week]').forEach((a) => { a.onclick = (ev) => { ev.preventDefault(); state.friday = a.dataset.week; go('week'); }; });
}

// ================= CÀI ĐẶT =================
async function renderSettings() {
  let s;
  try { s = await call('getSettings'); } catch (e) { toast(e.message, true); return; }
  const R = s.rules;
  const amt = (label, name, val) => `<label>${label}</label><input type="number" step="1000" name="${name}" value="${val}">`;
  main.innerHTML = `<div class="head"><h1>Cài đặt</h1><div class="spacer"></div><button class="btn primary" id="saveSet">Lưu cài đặt</button></div>
  <form id="setForm">
  <div class="grid2">
    <div class="card"><h2>Google Sheet</h2>
      <label class="f"><span>Link mặc định</span><input name="sheet_link" value="${esc(s.sheet_link)}" placeholder="https://docs.google.com/spreadsheets/d/…/edit#gid=…"></label>
      ${IS_MOBILE ? '<input type="hidden" name="sheet_mode" value="public"><input type="hidden" name="service_account_path" value="">' : `
      <label class="check"><input type="radio" name="sheet_mode" value="public" ${s.sheet_mode !== 'service_account' ? 'checked' : ''}> Link chia sẻ "Bất kỳ ai có đường liên kết – Người xem"</label>
      <label class="check"><input type="radio" name="sheet_mode" value="service_account" ${s.sheet_mode === 'service_account' ? 'checked' : ''}> Service account Google</label>
      <div class="row" style="margin-top:6px"><input class="grow" name="service_account_path" value="${esc(s.service_account_path)}" placeholder="File JSON của service account" readonly><button type="button" class="btn" id="pickSa">Chọn file…</button></div>`}
      <h2 style="margin-top:16px">Tiền tip trên sheet</h2>
      <div class="row">
        <label class="f grow"><span>Ô tip mỗi người T6, T7, CN</span><input name="tip_cells" value="${esc(s.tip_cells || 'K15,L15,M15')}"></label>
        <label class="f"><span>1 trên sheet bằng</span><select name="tip_unit">
          <option value="1000" ${String(s.tip_unit) !== '1' ? 'selected' : ''}>1.000đ (nghìn đồng)</option>
          <option value="1" ${String(s.tip_unit) === '1' ? 'selected' : ''}>1đ (ghi đủ số)</option></select></label>
      </div>
    </div>
    <div class="card"><h2>Xuất file</h2>
      ${IS_MOBILE ? `<input type="hidden" name="export_folder" value="${esc(s.export_folder)}"><p class="sub" style="margin:0 0 10px">Tệp › Documents › ${esc(s.export_folder)}</p>` : `<label class="f"><span>Thư mục lưu file Excel</span><div class="row"><input class="grow" name="export_folder" value="${esc(s.export_folder)}" readonly><button type="button" class="btn" id="pickFolder">Chọn…</button></div></label>`}
      <label class="f"><span>Nội dung chuyển khoản</span><input name="remark_format" value="${esc(s.remark_format)}"></label>
      <h2 style="margin-top:16px">Cập nhật phần mềm</h2>
      <div class="row"><button type="button" class="btn" id="checkUpd">Kiểm tra bản mới</button><span class="hint" id="updStatus"></span></div>
      ${IS_MOBILE ? `<h2 style="margin-top:16px">Bảo mật</h2>
      <div class="row"><button type="button" class="btn" id="changePin">Đổi mã PIN</button></div>` : `<h2 style="margin-top:16px">Dữ liệu</h2>
      <div class="row"><button type="button" class="btn" id="openData">Mở thư mục dữ liệu</button></div>`}
    </div>
  </div>
  <div class="card"><h2>Mức tiền (₫)</h2>
    <div class="grid2">
      <div class="amounts">
        ${amt('Ca 22h30–24h (mỗi giờ)', 'NIGHT.rate', R.NIGHT.params.rate)}
        ${amt('Tiền ăn khi vào 16h–17h hoặc ra 24h', 'MEAL.long_amount', R.MEAL.params.long_amount)}
        ${amt('Tiền ăn các ca khác', 'MEAL.short_amount', R.MEAL.params.short_amount)}
        ${amt('Tiền xăng mỗi ngày', 'FUEL.amount', R.FUEL.params.amount)}
        ${amt('Cộng cố định mặc định mỗi ngày', 'FIXED_DAILY.amount', R.FIXED_DAILY.params.amount)}
        ${amt('Chuyên cần mỗi tháng', 'ATTENDANCE.amount', R.ATTENDANCE.params.amount)}
      </div>
      <div class="amounts">
        ${s.allowances.map((a) => amt(esc(a.name) + (a.max_per_day ? ' (tối đa 1 lần/ngày)' : ' (mỗi lần)'), 'AL.' + a.code, a.default_amount)).join('')}
      </div>
    </div>
  </div>
  </form>`;
  const f = $('#setForm');
  if ($('#changePin')) $('#changePin').onclick = async () => { try { if (await call('changePin')) toast('Đã đổi mã PIN'); } catch (e) { toast(e.message, true); } };
  if ($('#pickSa')) $('#pickSa').onclick = async () => { const p = await api.pickFile({ filters: [{ name: 'JSON', extensions: ['json'] }] }); if (p) f.service_account_path.value = p; };
  if ($('#pickFolder')) $('#pickFolder').onclick = async () => { const p = await api.pickFolder({ defaultPath: f.export_folder.value }); if (p) f.export_folder.value = p; };
  if ($('#openData')) $('#openData').onclick = () => api.openDataFolder();
  api.updateState().then((u) => { $('#updStatus').textContent = updateText(u); });
  $('#checkUpd').onclick = async () => { $('#updStatus').textContent = 'Đang kiểm tra…'; const u = await api.checkUpdate(); $('#updStatus').textContent = updateText(u); };
  $('#saveSet').onclick = () => busy(main, async () => {
    const rules = {}; const allowances = [];
    f.querySelectorAll('input[type=number]').forEach((i) => {
      const [k, p] = i.name.split('.');
      if (k === 'AL') allowances.push({ code: p, default_amount: Number(i.value) });
      else (rules[k] ||= {})[p] = Number(i.value);
    });
    await call('saveSettings', { sheet_link: f.sheet_link.value, sheet_mode: f.sheet_mode.value, service_account_path: f.service_account_path.value, tip_cells: f.tip_cells.value, tip_unit: f.tip_unit.value, export_folder: f.export_folder.value, remark_format: f.remark_format.value, rules, allowances });
    toast('Đã lưu cài đặt');
  });
}

render();
