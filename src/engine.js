'use strict';
const { fmt } = require('./time');
const { addDays, fridayOf, dm } = require('./dates');

const DAY_LABEL = { FRI: 'T6', SAT: 'T7', SUN: 'CN' };
const money = (n) => Math.round(n).toLocaleString('vi-VN');
const hours = (min) => (min / 60).toLocaleString('vi-VN', { maximumFractionDigits: 2 });

function overlap(a1, a2, b1, b2) { return Math.max(0, Math.min(a2, b2) - Math.max(a1, b1)); }

function rateOn(rates, date) {
  // rates: [{hourly_rate, effective_from}] tăng dần theo ngày
  let r = null;
  for (const x of rates) if (x.effective_from <= date) r = x.hourly_rate;
  return r;
}

/** Ngày chốt `day` của tháng chứa `iso` (tháng ngắn thì lấy ngày cuối tháng). */
function anchorIn(iso, day) {
  const y = Number(iso.slice(0, 4)); const m = Number(iso.slice(5, 7));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${iso.slice(0, 8)}${String(Math.min(day, last)).padStart(2, '0')}`;
}
function shiftMonth(iso, n) {
  const d = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 10);
}

/**
 * Xét chuyên cần theo THÁNG, mỗi người một ngày chốt (vd. 15 hoặc 22).
 * - Chu kỳ = từ ngày chốt tháng trước đến hết ngày trước ngày chốt tháng này (vd. 15/10 → 14/11).
 * - Tiền chuyên cần trả vào tuần lương có ngày chốt; ngày chốt rơi vào T2–T5 thì trả ở tuần T6–CN ngay sau.
 *   Tuần đó quán đóng cửa thì dời sang tuần mở cửa kế tiếp.
 * - Ngày tính = các ngày T6, T7, CN trong chu kỳ, bỏ tuần quán đóng cửa và các ngày trước ngày bắt đầu đi làm.
 *   Nghỉ ("off" hoặc ô trống) quá `max_absent_days` ngày thì mất.
 * getWeekInfo(friday) → { exists, closed, statusByDate }
 * overrides = { 'YYYY-MM-DD' (thứ 6): 'full' | 'not_full' } — admin tích cho tuần thiếu dữ liệu.
 */
function attendanceFor(employee, friday, params, getWeekInfo, overrides = {}) {
  const maxAbsent = params.max_absent_days ?? 1;
  const day = Number(employee.attendance_day) || Number(params.default_day) || 15;
  const current = getWeekInfo(friday);
  const payFriday = (anchor) => {
    const dow = new Date(anchor + 'T00:00:00Z').getUTCDay();
    let f = [5, 6, 0].includes(dow) ? fridayOf(anchor) : addDays(fridayOf(anchor), 7);
    for (let i = 0; i < 8 && getWeekInfo(f).closed; i++) f = addDays(f, 7);
    return f;
  };
  // Ngày chốt nào trả vào tuần này? (xét các tháng lân cận vì có thể bị dời qua tuần đóng cửa)
  let due = null;
  for (let k = -2; k <= 1 && !due; k++) {
    const a = anchorIn(shiftMonth(friday, k), day);
    if (payFriday(a) === friday) due = a;
  }
  // Chu kỳ đang xét: chu kỳ kết thúc ở ngày chốt `due`, hoặc chu kỳ đang chạy (chứa ngày CN của tuần)
  let cycleEndAnchor = due;
  if (!cycleEndAnchor) {
    const sun = addDays(friday, 2);
    cycleEndAnchor = anchorIn(sun, day) > sun ? anchorIn(sun, day) : anchorIn(shiftMonth(sun, 1), day);
  }
  const cycleStart = anchorIn(shiftMonth(cycleEndAnchor, -1), day);
  const cycleEnd = addDays(cycleEndAnchor, -1);
  const base = { day, cycleStart, cycleEnd, payFriday: payFriday(cycleEndAnchor) };
  if (current.closed && !due) return { status: 'closed_week', ...base };
  if (employee.first_work_date && employee.first_work_date > cycleEnd) return { status: 'not_started', ...base };

  // Các ngày làm (T6, T7, CN) trong chu kỳ, gom theo tuần
  const byWeek = new Map();
  const last = due ? cycleEnd : (addDays(friday, 2) < cycleEnd ? addDays(friday, 2) : cycleEnd);
  for (let d = cycleStart; d <= last; d = addDays(d, 1)) {
    const dow = new Date(d + 'T00:00:00Z').getUTCDay();
    if (![5, 6, 0].includes(dow)) continue;
    if (employee.first_work_date && d < employee.first_work_date) continue;
    const wk = fridayOf(d);
    if (getWeekInfo(wk).closed) continue;
    if (!byWeek.has(wk)) byWeek.set(wk, []);
    byWeek.get(wk).push(d);
  }
  const weeks = [...byWeek.entries()].map(([w, dates]) => {
    const info = w === friday ? current : getWeekInfo(w);
    const override = overrides[w] || null;
    const r = { week: w, dates, override, missing: false, absent: 0, absentDates: [] };
    if (override) { r.absent = override === 'full' ? 0 : null; return r; }
    if (!info.exists) { r.missing = true; return r; }
    for (const d of dates) if ((info.statusByDate[d] || 'not_registered') !== 'worked') { r.absent++; r.absentDates.push(d); }
    return r;
  });
  const absent = weeks.reduce((a, x) => a + (x.absent || 0), 0);
  const res = { ...base, weeks, absent };
  if (!due) return { status: 'not_due', ...res };
  const missing = weeks.filter((x) => x.missing).map((x) => x.week);
  if (missing.length) return { status: 'missing', ...res, missing, note: `Thiếu dữ liệu tuần ${missing.map(dm).join(', ')}: tích Đủ hoặc Không đủ ở khung Chuyên cần` };
  const eligible = !weeks.some((x) => x.override === 'not_full') && absent <= maxAbsent;
  return { status: eligible ? 'eligible' : 'lost', ...res, absentDates: weeks.flatMap((x) => x.absentDates), eligible, amount: eligible ? params.amount : 0 };
}

/**
 * Tính lương 1 tuần.
 * input = { employees:[{id, sheet_name, full_name, first_work_date}], shiftsByEmp: {empId:[shift]}, eventsByShift:{shiftId:[{code,quantity}]},
 *           rules:{CODE:params}, allowanceTypes:{CODE:{name,default_amount,exclusive_group,max_per_day}},
 *           assignments:{empId:{CODE:{amount_override}}}, ratesByEmp:{empId:[{hourly_rate,effective_from}]}, attendanceByEmp:{empId:result} }
 * shift = { id, work_date, day_code, status, in_minute, out_minute, worked_minutes, error }
 */
function calculateWeek(input) {
  const { employees, shiftsByEmp, eventsByShift, rules, allowanceTypes, assignments, ratesByEmp, attendanceByEmp } = input;
  const items = [];
  const issues = [];
  // Tip: ô trên sheet (K15/L15/M15) đã là tiền tip MỖI NGƯỜI của ngày đó; ai đi làm hôm đó nhận đúng số này
  const tipShare = {};
  const tipInfo = [];
  for (const [date, t] of Object.entries(input.tips || {})) {
    if (!t || !(t.amount > 0)) continue;
    const workers = Object.values(shiftsByEmp).filter((list) => list.some((s) => s.work_date === date && s.status === 'worked')).length;
    const share = t.amount;
    tipShare[date] = { share, workers, amount: t.amount };
    tipInfo.push({ date, amount: t.amount, workers, share });
  }
  for (const emp of employees) {
    const shifts = (shiftsByEmp[emp.id] || []).slice().sort((a, b) => a.work_date.localeCompare(b.work_date));
    const assigned = assignments[emp.id] || {};
    const lines = [];
    let workedMinutes = 0;
    for (const s of shifts) {
      const day = `${DAY_LABEL[s.day_code]} ${dm(s.work_date)}`;
      if (s.status === 'error') { issues.push({ level: 'error', employeeId: emp.id, name: emp.sheet_name, message: `${day}: ${s.error || 'giờ không hợp lệ'}` }); continue; }
      if (s.status !== 'worked') continue;
      workedMinutes += s.worked_minutes;
      const span = `${fmt(s.in_minute)}–${fmt(s.out_minute)}`;
      const rate = rateOn(ratesByEmp[emp.id] || [], s.work_date);
      if (rate === null || rate === undefined) issues.push({ level: 'error', employeeId: emp.id, name: emp.sheet_name, message: 'Chưa có đơn giá giờ' });

      // Ca đêm 22h30–24h
      let nightMin = 0;
      const N = rules.NIGHT;
      if (N && assigned.NIGHT && s.in_minute >= N.in_from && s.in_minute <= N.in_to && s.out_minute === N.out_at) {
        nightMin = overlap(s.in_minute, s.out_minute, N.window_start, N.window_end);
      }
      const baseMin = s.worked_minutes - nightMin;
      const r = rate || 0;
      lines.push({ shiftId: s.id, date: s.work_date, code: 'BASE', description: `${day} ${span}: ${hours(baseMin)}h × ${money(r)}`, quantity: baseMin / 60, unit: r, amount: Math.round(baseMin * r / 60) });
      if (nightMin > 0) {
        const rateN = assigned.NIGHT.amount_override || N.rate;
        lines.push({ shiftId: s.id, date: s.work_date, code: 'NIGHT', description: `${day} khung ${fmt(N.window_start)}–${fmt(N.window_end)}: ${hours(nightMin)}h × ${money(rateN)}`, quantity: nightMin / 60, unit: rateN, amount: Math.round(nightMin * rateN / 60) });
      }
      // Tiền ăn
      const M = rules.MEAL;
      if (M) {
        const long = (s.in_minute >= M.in_from && s.in_minute <= M.in_to) || s.out_minute === M.out_at;
        const amt = long ? M.long_amount : M.short_amount;
        lines.push({ shiftId: s.id, date: s.work_date, code: 'MEAL', description: `${day} tiền ăn${long ? ' (vào 16h–17h hoặc ra 24h)' : ''}`, quantity: 1, unit: amt, amount: amt });
      }
      if (rules.FUEL) {
        // Tiền xăng riêng của nhân viên (trang Nhân viên) thay cho mức chung
        const fuel = (assigned.FUEL && assigned.FUEL.amount_override) || rules.FUEL.amount;
        lines.push({ shiftId: s.id, date: s.work_date, code: 'FUEL', description: `${day} tiền xăng`, quantity: 1, unit: fuel, amount: fuel });
      }
      if (rules.FIXED_DAILY && assigned.FIXED_DAILY) {
        const amt = assigned.FIXED_DAILY.amount_override || rules.FIXED_DAILY.amount;
        lines.push({ shiftId: s.id, date: s.work_date, code: 'FIXED_DAILY', description: `${day} cộng cố định`, quantity: 1, unit: amt, amount: amt });
      }
      // Sự kiện trong ca
      const evs = (eventsByShift[s.id] || []).filter((e) => e.quantity > 0 && allowanceTypes[e.code]);
      const hasFullRain = evs.some((e) => e.code === 'RAIN_FULL');
      for (const e of evs) {
        const t = allowanceTypes[e.code];
        if (e.code === 'RAIN_PARTIAL' && hasFullRain) continue;
        const qty = t.max_per_day ? Math.min(e.quantity, t.max_per_day) : e.quantity;
        lines.push({ shiftId: s.id, date: s.work_date, code: e.code, description: `${day} ${t.name.toLowerCase()}${qty > 1 ? ` × ${qty}` : ''}`, quantity: qty, unit: t.default_amount, amount: qty * t.default_amount });
      }
    }
    for (const s of shifts) {
      const t = tipShare[s.work_date];
      if (s.status !== 'worked' || !t || !t.share) continue;
      lines.push({ shiftId: s.id, date: s.work_date, code: 'TIP', description: `${DAY_LABEL[s.day_code]} ${dm(s.work_date)} tip mỗi người`, quantity: 1, unit: t.share, amount: t.share });
    }
    // Thưởng (cộng) và phạt (trừ) do admin nhập
    for (const d of (input.deductionsByEmp || {})[emp.id] || []) {
      const when = d.work_date ? `${DAY_LABEL[d.day_code] || ''} ${dm(d.work_date)} `.trimStart() : 'Cả tuần ';
      const bonus = d.kind === 'bonus';
      const amt = bonus ? d.amount : -d.amount;
      lines.push({ shiftId: null, date: d.work_date || null, code: bonus ? 'BONUS' : 'PENALTY', description: `${when}${bonus ? 'thưởng' : 'phạt'}: ${d.reason}`, quantity: 1, unit: amt, amount: amt, deductionId: d.id });
    }
    const att = attendanceByEmp && attendanceByEmp[emp.id];
    if (att) {
      if (att.status === 'eligible') lines.push({ shiftId: null, date: att.cycleEnd, code: 'ATTENDANCE', description: `Chuyên cần chu kỳ ${dm(att.cycleStart)}–${dm(att.cycleEnd)} (nghỉ ${att.absent} ngày)`, quantity: 1, unit: att.amount, amount: att.amount });
      else if (att.status === 'missing' || att.status === 'no_start') issues.push({ level: 'warning', employeeId: emp.id, name: emp.sheet_name, message: att.note });
    }
    const base = lines.filter((l) => l.code === 'BASE' || l.code === 'NIGHT').reduce((a, l) => a + l.amount, 0);
    const total = lines.reduce((a, l) => a + l.amount, 0);
    if (total < 0) issues.push({ level: 'error', employeeId: emp.id, name: emp.sheet_name, message: `Tiền phạt lớn hơn tiền lương (còn ${money(total)}đ). Giảm tiền phạt hoặc trừ dần sang tuần sau.` });
    items.push({ employeeId: emp.id, name: emp.sheet_name, fullName: emp.full_name, workedMinutes, baseAmount: base, allowanceAmount: total - base, totalAmount: total, lines, attendance: att || null });
  }
  // gộp cảnh báo trùng
  const seen = new Set();
  const uniq = issues.filter((i) => { const k = i.employeeId + i.message; if (seen.has(k)) return false; seen.add(k); return true; });
  return { items, issues: uniq, tips: tipInfo, totalAmount: items.reduce((a, i) => a + i.totalAmount, 0) };
}

/** Cộng dồn theo mã khoản cho bảng tổng hợp. */
function sumByCode(item) {
  const o = {};
  for (const l of item.lines) o[l.code] = (o[l.code] || 0) + l.amount;
  return o;
}

module.exports = { calculateWeek, attendanceFor, sumByCode, rateOn };
