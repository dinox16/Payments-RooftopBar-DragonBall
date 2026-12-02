'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { normalizeShift } = require('../src/time');
const { Database } = require('../src/db');
const { PayrollService } = require('../src/service');
const { remarkFor } = require('../src/export');

// Dữ liệu chép từ ảnh sheet tuần mẫu (cột I = tổng giờ trên sheet)
const SHEET = [
  ['', 'T6', '', 'T7', '', 'CN', '', 'Khác', 'Tổng giờ làm'],
  ['', 'In', 'out', 'In', 'out', 'In', 'out', '', ''],
  ['An', '6:00:00', '10:30:00', '6:00:00', '10:30:00', '6:00:00', '10:30:00', '', '13.50'],
  ['Bảo', '', '', '', '', '', '', '', '0.00'],
  ['Chi', '6:00:00', '12:00:00', '6:00:00', '12:00:00', '6:00:00', '12:00:00', '', '18.00'],
  ['Dung', '', '', '', '', '', '', '', '0.00'],
  ['Giang', '4:30:00', '12:00:00', '5:30:00', '12:00:00', '4:30:00', '12:00:00', '', '21.50'],
  ['Hải', '', '', '', '', '', '', '', '0.00'],
  ['Khoa', '4:00:00', '10:30:00', '4:00:00', '10:30:00', '4:00:00', '10:30:00', '', '19.50'],
  ['Lan', 'off', '', '6:00:00', '10:30:00', '6:00:00', '10:30:00', '', '9.00'],
  ['Minh Anh', '', '', '', '', '', '', '', '0.00'],
  ['Nga', '4:00:00', '10:30:00', '4:00:00', '10:30:00', 'off', '', '', '13.00'],
  ['Oanh', '5:00:00', '10:30:00', '5:00:00', '10:30:00', '5:00:00', '10:30:00', '', '16.50'],
  ['Phương', '', '', '', '', '', '', '', '0.00'],
  ['Quân', '5:00:00', '10:30:00', '5:30:00', '11:00:00', '5:00:00', '10:30:00', '', '16.50'],
  ['Sơn', '4:00:00', '10:30:00', '5:00:00', '10:30:00', '4:00:00', '10:30:00', '', '18.50'],
  ['Tâm', '6:00:00', '12:00:00', '6:00:00', '12:00:00', '6:00:00', '12:00:00', '', '18.00'],
  ['Uyên Như', '6:00:00', '10:30:00', '6:00:00', '10:30:00', 'off', '', '', '9.00'],
  ['Vy', '', '', '', '', '', '', '', '0.00'],
  ['Xuân', '', '', '', '', '', '', '', '0.00'],
  ['Yến', '6:00:00', '10:30:00', '6:00:00', '10:30:00', '6:00:00', '10:30:00', '', '13.50'],
];
const FRI = '2026-11-06';
const TEMPLATE = path.join(__dirname, '..', 'resources', 'mau_thanh_toan.xlsx');

async function freshService() {
  const db = await Database.open(null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-'));
  const svc = new PayrollService(db, { templatePath: TEMPLATE, defaultExportFolder: dir });
  await svc.init();
  // Nhân viên mẫu (tên giả) và phụ cấp riêng như cấu hình thật của quán
  const rules = { 'Tâm': { NIGHT: {}, ATTENDANCE: {} }, 'Phương': { NIGHT: {}, ATTENDANCE: {} }, 'Chi': { NIGHT: {}, ATTENDANCE: {} }, 'Hải': { NIGHT: {} }, 'Bảo': { FIXED_DAILY: {} } };
  for (const row of SHEET.slice(2)) svc.saveEmployee({ sheet_name: row[0], full_name: row[0], rules: rules[row[0]] || {} });
  return { db, svc, dir };
}
const empId = (svc, n) => svc.listEmployees().find((e) => e.sheet_name === n).id;

test('chuẩn hoá giờ 12h trên sheet', () => {
  assert.deepEqual(pick(normalizeShift('4:30:00', '12:00:00')), [990, 1440, 450]);
  assert.deepEqual(pick(normalizeShift('6:00:00', '10:30:00')), [1080, 1350, 270]);
  assert.deepEqual(pick(normalizeShift('16:00', '24:00')), [960, 1440, 480]);
  assert.deepEqual(pick(normalizeShift('4:00 PM', '12:00 AM')), [960, 1440, 480]);
  assert.equal(normalizeShift('off', '').status, 'off');
  assert.equal(normalizeShift('', '').status, 'not_registered');
  assert.equal(normalizeShift('6:00:00', '').status, 'error');
  assert.equal(normalizeShift('abc', '10:00').status, 'error');
});
function pick(n) { return [n.inMinute, n.outMinute, n.workedMinutes]; }

test('tổng giờ khớp cột "Tổng giờ làm" của sheet', async () => {
  const { svc } = await freshService();
  const r = svc.importMatrix(FRI, SHEET, 'test', null);
  assert.deepEqual(r.unknown, []);
  for (const row of SHEET.slice(2)) {
    const got = r.week.rows.find((x) => x.name === row[0]);
    assert.equal(got.hours.toFixed(2), Number(row[8]).toFixed(2), row[0]);
  }
});

test('tính lương: ca đêm, tiền ăn, xăng, Bảo 80k, sự kiện', async () => {
  const { svc } = await freshService();
  for (const e of svc.listEmployees()) svc.saveEmployee({ ...e, hourly_rate: 25000 });
  svc.importMatrix(FRI, SHEET, 'test', null);
  // Tâm vào 16:00 ra 24:00 ngày T6 → có khung đêm
  const tam = empId(svc, 'Tâm');
  svc.setShiftManual(FRI, tam, 'FRI', '4:00:00', '12:00:00');
  const bao = empId(svc, 'Bảo');
  svc.setShiftManual(FRI, bao, 'SAT', '6:00', '10:30');
  const an_ = empId(svc, 'An');
  svc.setEvent(FRI, an_, 'FRI', 'RAIN_PARTIAL', 1);
  svc.setEvent(FRI, an_, 'FRI', 'RAIN_FULL', 1); // thay thế ướt 1 phần
  svc.setEvent(FRI, an_, 'SAT', 'CARRY', 3);
  svc.setEvent(FRI, an_, 'SUN', 'INJURY', 1);
  const w = svc.calculate(FRI);
  const item = (n) => w.run.items.find((i) => i.name === n);
  const by = (it) => it.lines.reduce((o, l) => ((o[l.code] = (o[l.code] || 0) + l.amount), o), {});

  // Tâm T6 16:00–24:00: 6,5h × 25k + 1,5h × 40k; T7, CN 18:00–24:00 không đủ điều kiện ca đêm
  const t = by(item('Tâm'));
  assert.equal(t.NIGHT, 60000);
  assert.equal(t.BASE, 6.5 * 25000 + 6 * 25000 * 2);
  assert.equal(t.MEAL, 30000 * 3); // ra 24h cả 3 ngày
  assert.equal(t.FUEL, 30000);

  // Chi 18:00–24:00 ×3: không có ca đêm, tiền ăn 30k vì ra 24h
  const h = by(item('Chi'));
  assert.equal(h.NIGHT, undefined);
  assert.equal(h.MEAL, 90000);

  // Giang: Giang không thuộc nhóm ca đêm; vào 16:30 → tiền ăn 30k
  assert.equal(by(item('Giang')).NIGHT, undefined);
  assert.equal(by(item('Giang')).MEAL, 90000);

  // An 18:00–22:30: tiền ăn 10k; mưa toàn thân 50k (không cộng 20k), bưng đồ 3×20k, sự cố 20k
  const c = by(item('An'));
  assert.equal(c.MEAL, 30000);
  assert.equal(c.RAIN_FULL, 50000);
  assert.equal(c.RAIN_PARTIAL, undefined);
  assert.equal(c.CARRY, 60000);
  assert.equal(c.INJURY, 20000);
  assert.equal(item('An').totalAmount, 13.5 * 25000 + 30000 + 30000 + 50000 + 60000 + 20000);

  // Bảo đi 1 ngày → +80k
  assert.equal(by(item('Bảo')).FIXED_DAILY, 80000);
  // Khoa vào 16:00 (4:00) → tiền ăn 30k dù ra 22:30
  assert.equal(by(item('Khoa')).MEAL, 90000);
});

test('xác nhận: chặn khi thiếu tài khoản, xuất 2 file khi đủ', async () => {
  const { svc, dir } = await freshService();
  for (const e of svc.listEmployees()) svc.saveEmployee({ ...e, hourly_rate: 25000 });
  svc.importMatrix(FRI, SHEET, 'test', null);
  svc.calculate(FRI);
  // Chưa ai có tài khoản: vẫn xác nhận được, danh sách chuyển khoản trống, mọi người nằm trong mục trả riêng
  const pre = svc.preflight(FRI);
  assert.equal(pre.errors.length, 0);
  assert.equal(pre.skipped.length, 12);
  assert.equal(pre.transferCount, 0);
  const tmpl = path.join(dir, 'tk.xlsx');
  await svc.exportAccountTemplate(tmpl);
  // điền tài khoản bằng ExcelJS như người dùng
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(tmpl);
  const ws = wb.worksheets[0];
  ws.eachRow((row, r) => { if (r > 1) { row.getCell(2).value = 'NGUYEN VAN ' + r; row.getCell(3).value = '09' + String(r).padStart(8, '0'); row.getCell(4).value = 'NHTMCP Quân Đội'; } });
  await wb.xlsx.writeFile(tmpl);
  const imp = await svc.importAccounts(tmpl);
  assert.equal(imp.failed.length, 0);
  svc.calculate(FRI);
  const out = await svc.confirm(FRI);
  assert.match(path.basename(out.payrollFile), /^BangLuong_06-11-2026_08-11-2026\.xlsx$/);
  assert.match(path.basename(out.transferFile), /^DanhSachThanhToan_06-11-2026_08-11-2026\.xlsx$/);
  assert.equal(out.week.week.status, 'locked');
  assert.throws(() => svc.calculate(FRI), /đã xác nhận/);
  // mở khoá, tính lại → file _v2
  svc.unlock(FRI); svc.calculate(FRI);
  const out2 = await svc.confirm(FRI);
  assert.match(path.basename(out2.transferFile), /_v2\.xlsx$/);
});

test('nội dung chuyển khoản không dấu, tối đa 50 ký tự', () => {
  assert.equal(remarkFor('Lương tuần {tu}-{den}', { week_start: '2026-11-06', week_end: '2026-11-08' }), 'Luong tuan 06/11-08/11/2026');
});

test('bản 1.1: mã VietQR cho từng người và đánh dấu đã chuyển', async () => {
  const { svc } = await freshService();
  for (const e of svc.listEmployees()) svc.saveEmployee({ ...e, hourly_rate: 25000, account: { account_holder: 'NV ' + e.id, account_number: '0' + (900000000 + e.id), bank_name: 'NHTMCP Quân Đội' } });
  svc.importMatrix(FRI, SHEET, 'test', null);
  svc.calculate(FRI);
  const out = await svc.confirm(FRI);
  const q = await svc.transferQrs(FRI);
  assert.equal(q.total, 12);
  assert.ok(q.items.every((i) => i.qr && i.qr.startsWith('data:image/png')));
  const one = q.items[0].employeeId;
  let r = svc.markPaid(FRI, one, true); r = await r;
  assert.equal(r.paid, 1);
  await svc.markPaid(FRI, null, true);
  assert.equal(svc.getWeek(FRI).week.status, 'paid');
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(out.payrollFile);
  const ws = wb.getWorksheet('QR chuyển khoản');
  assert.equal(ws.getImages().length, 12);
});

test('lần đầu dùng: thêm nhân viên từ tên trên sheet', async () => {
  const db = await Database.open(null);
  const svc = new PayrollService(db, { templatePath: TEMPLATE });
  await svc.init();
  assert.equal(svc.listEmployees().length, 0);
  const r = svc.importMatrix(FRI, SHEET, 'test', null);
  assert.equal(r.unknown.length, 19);
  const r2 = svc.addEmployeesAndReimport(FRI, r.unknown);
  assert.equal(r2.unknown.length, 0);
  assert.equal(r2.week.rows.find((x) => x.name === 'Giang').hours, 21.5);
});

test('người chưa có tài khoản hoặc nhận 0đ không có trong danh sách chuyển', async () => {
  const { svc } = await freshService();
  const emps = svc.listEmployees();
  for (const e of emps) {
    const acc = ['Giang', 'Hải'].includes(e.sheet_name) ? null : { account_holder: 'NV ' + e.sheet_name, account_number: '0' + (900000000 + e.id), bank_name: 'NHTMCP Quân Đội' };
    svc.saveEmployee({ ...e, hourly_rate: 25000, account: acc });
  }
  svc.importMatrix(FRI, SHEET, 'test', null);
  svc.calculate(FRI);
  const pre = svc.preflight(FRI);
  assert.deepEqual(pre.skipped.map((x) => x.name), ['Giang']); // Hải không đi làm → 0đ, không tính
  const out = await svc.confirm(FRI);
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(out.transferFile);
  const names = []; wb.getWorksheet('Sheet1').eachRow((r, i) => { if (i > 1 && r.getCell(2).value) names.push(r.getCell(2).value); });
  assert.equal(names.length, 11);
  assert.ok(!names.includes('NV Giang') && !names.includes('NV Hải'));
  assert.ok(names.every((n) => n.startsWith('NV ')));
  const q = await svc.transferQrs(FRI);
  assert.equal(q.items.length, 11);
  assert.deepEqual(q.cash.map((x) => x.name), ['Giang']);
  await svc.markPaid(FRI, null, true);
  assert.equal(svc.getWeek(FRI).week.status, 'paid');
  // file bảng lương vẫn có Giang
  const wp = new ExcelJS.Workbook(); await wp.xlsx.readFile(out.payrollFile);
  const pn = []; wp.getWorksheet('Tổng hợp').eachRow((r, i) => { if (i > 3) pn.push(r.getCell(2).value); });
  assert.ok(pn.includes('Giang'));
});

test('tip: ô K15/L15/M15 là tiền tip mỗi người, ai đi làm ngày đó nhận đúng số đó', async () => {
  const { svc } = await freshService();
  for (const e of svc.listEmployees()) svc.saveEmployee({ ...e, hourly_rate: 25000 });
  const m = SHEET.map((r) => r.slice());
  m[14] = [...m[14], '', '39', '33', '', '72']; // K15 = 39 (nghìn/người T6), L15 = 33, M15 trống, N15 bỏ qua
  m[13] = [...m[13], '', '19', '20', '18'];      // dòng 14 khác, không đọc
  const r = svc.importMatrix(FRI, m, 'test', null);
  assert.deepEqual(r.tipWarnings, []);
  const tips = Object.fromEntries(r.week.tips.map((t) => [t.code, t]));
  assert.equal(tips.FRI.share, 39000); assert.equal(tips.FRI.workers, 11); assert.equal(tips.FRI.total, 429000);
  assert.equal(tips.SAT.share, 33000); assert.equal(tips.SAT.workers, 12);
  assert.equal(tips.SUN.amount, 0);
  const w = svc.calculate(FRI);
  const tipOf = (n) => w.run.items.find((i) => i.name === n).lines.filter((l) => l.code === 'TIP').reduce((a, l) => a + l.amount, 0);
  assert.equal(tipOf('An'), 39000 + 33000);
  assert.equal(tipOf('Lan'), 33000); // T6 off → không có tip T6
  assert.equal(tipOf('Bảo'), 0);     // không đi làm
  // Sửa tay tip CN = 25 (nghìn/người), đồng bộ lại không bị ghi đè
  svc.setTip(FRI, 'SUN', '25');
  const r2 = svc.importMatrix(FRI, m, 'test', null);
  assert.equal(r2.week.tips.find((t) => t.code === 'SUN').amount, 25000);
  assert.equal(r2.week.tips.find((t) => t.code === 'SUN').source, 'manual');
});

test('tiền phạt trừ vào tổng nhận; phạt lớn hơn lương thì chặn xác nhận', async () => {
  const { svc } = await freshService();
  for (const e of svc.listEmployees()) svc.saveEmployee({ ...e, hourly_rate: 25000 });
  svc.importMatrix(FRI, SHEET, 'test', null);
  const an = empId(svc, 'An');
  const before = svc.calculate(FRI).run.items.find((i) => i.name === 'An').totalAmount;
  svc.saveDeduction(FRI, { employeeId: an, dayCode: 'SAT', amount: 50000, reason: 'Đi trễ 30 phút' });
  let w = svc.saveDeduction(FRI, { employeeId: an, dayCode: '', amount: 20000, reason: 'Làm vỡ ly' });
  assert.equal(w.deductions.length, 2);
  w = svc.calculate(FRI);
  const it = w.run.items.find((i) => i.name === 'An');
  assert.equal(it.totalAmount, before - 70000);
  assert.deepEqual(it.lines.filter((l) => l.code === 'PENALTY').map((l) => l.amount).sort((a, b) => a - b), [-50000, -20000]);
  // Bảo không đi làm nhưng bị phạt → tổng âm → lỗi chặn xác nhận
  svc.saveDeduction(FRI, { employeeId: empId(svc, 'Bảo'), dayCode: '', amount: 100000, reason: 'Nghỉ không báo' });
  w = svc.calculate(FRI);
  assert.ok(w.run.issues.some((i) => i.level === 'error' && i.name === 'Bảo' && /lớn hơn tiền lương/.test(i.message)));
  assert.ok(svc.preflight(FRI).errors.some((e) => e.startsWith('Bảo')));
  // Xoá khoản phạt của Bảo
  const bao = w.deductions.find((d) => d.sheet_name === 'Bảo');
  svc.deleteDeduction(FRI, bao.id);
  assert.equal(svc.calculate(FRI).run.issues.filter((i) => i.level === 'error').length, 0);
  assert.throws(() => svc.saveDeduction(FRI, { employeeId: an, amount: 0, reason: 'x' }), /lớn hơn 0/);
  assert.throws(() => svc.saveDeduction(FRI, { employeeId: an, amount: 10000, reason: ' ' }), /lý do/);
});

test('tiền xăng riêng từng nhân viên (vd. 30k/ngày), người khác vẫn mức chung', async () => {
  const { svc } = await freshService();
  for (const e of svc.listEmployees()) svc.saveEmployee({ ...e, hourly_rate: 25000 });
  const nga = svc.listEmployees().find((e) => e.sheet_name === 'Nga');
  svc.saveEmployee({ ...nga, rules: { ...nga.rules, FUEL: { amount_override: 30000 } } });
  assert.equal(svc.listEmployees().find((e) => e.sheet_name === 'Nga').rules.FUEL.amount_override, 30000);
  svc.importMatrix(FRI, SHEET, 'test', null);
  const w = svc.calculate(FRI);
  const fuel = (n) => w.run.items.find((i) => i.name === n).lines.filter((l) => l.code === 'FUEL').reduce((a, l) => a + l.amount, 0);
  assert.equal(fuel('Nga'), 2 * 30000); // Nga đi T6, T7 (CN off)
  assert.equal(fuel('An'), 3 * 10000);
});

test('tiền thưởng cộng vào tổng nhận; lương theo ngày cộng lại bằng tổng', async () => {
  const { svc } = await freshService();
  for (const e of svc.listEmployees()) svc.saveEmployee({ ...e, hourly_rate: 25000 });
  svc.importMatrix(FRI, SHEET, 'test', null);
  const an = empId(svc, 'An');
  const before = svc.calculate(FRI).run.items.find((i) => i.name === 'An').totalAmount;
  svc.saveDeduction(FRI, { kind: 'bonus', employeeId: an, dayCode: '', amount: 100000, reason: 'Làm tốt tuần này' });
  svc.saveDeduction(FRI, { kind: 'penalty', employeeId: an, dayCode: 'SUN', amount: 30000, reason: 'Đi trễ' });
  const w = svc.calculate(FRI);
  const it = w.run.items.find((i) => i.name === 'An');
  assert.equal(it.totalAmount, before + 100000 - 30000);
  assert.equal(it.lines.find((l) => l.code === 'BONUS').amount, 100000);
  assert.equal(w.deductions.find((d) => d.kind === 'bonus').amount, 100000);
  // Mỗi dòng tiền gắn với 1 ngày hoặc "cả tuần"; cộng các ngày + cả tuần = tổng nhận
  const days = w.days.map((d) => d.date);
  const byDay = {};
  for (const l of it.lines) { const k = !l.date || l.code === 'ATTENDANCE' || !days.includes(l.date) ? 'WEEK' : l.date; byDay[k] = (byDay[k] || 0) + l.amount; }
  assert.equal(Object.values(byDay).reduce((a, b) => a + b, 0), it.totalAmount);
  assert.equal(byDay.WEEK, 100000);
  assert.ok(byDay['2026-11-06'] > 0 && byDay['2026-11-08'] > 0);
  assert.throws(() => svc.saveDeduction(FRI, { kind: 'bonus', employeeId: an, amount: 5000, reason: '' }), /lý do thưởng/);
});

// ---------- Chuyên cần theo tháng (bản 1.7) ----------
// Lịch 2026: 15/11 là CN → trả ở tuần T6 13/11; 22/11 là CN → tuần 20/11; 18/11 là T4 → tuần T6 20/11
async function attendanceSetup() {
  const { svc } = await freshService();
  const day = { 'Phương': 15, 'Chi': 22, 'Tâm': 18 };
  for (const e of svc.listEmployees()) svc.saveEmployee({ ...e, hourly_rate: 25000, attendance_day: day[e.sheet_name] || null });
  const full = (n) => [n, '6:00', '12:00', '6:00', '12:00', '6:00', '12:00'];
  const weeks = ['2026-10-16', '2026-10-23', '2026-10-30', '2026-11-06', '2026-11-13', '2026-11-20'];
  return { svc, full, weeks };
}

test('chuyên cần theo tháng: ngày 15 trả ở tuần chứa ngày 15, nghỉ ≤1 ngày thì được', async () => {
  const { svc, full, weeks } = await attendanceSetup();
  for (const wk of weeks) {
    const rows = [SHEET[0], SHEET[1], full('Chi'), full('Tâm')];
    rows.push(wk === '2026-10-23' ? ['Phương', 'off', '', '6:00', '12:00', '6:00', '12:00'] : full('Phương')); // nghỉ 1 ngày
    svc.importMatrix(wk, rows, 'test', null);
  }
  for (const wk of ['2026-10-30', '2026-11-06']) {
    const w = svc.calculate(wk);
    assert.equal(w.run.items.find((i) => i.name === 'Phương').lines.some((l) => l.code === 'ATTENDANCE'), false, wk);
  }
  const w = svc.calculate('2026-11-13');
  const ov = w.attendance.find((a) => a.name === 'Phương');
  assert.equal(ov.status, 'eligible');
  assert.equal(ov.cycleStart, '2026-10-15'); assert.equal(ov.cycleEnd, '2026-11-14');
  assert.equal(ov.absent, 1);
  assert.equal(w.run.items.find((i) => i.name === 'Phương').lines.find((l) => l.code === 'ATTENDANCE').amount, 200000);
  // Chi chốt ngày 22: chưa tới hạn ở tuần 13/11
  assert.equal(w.attendance.find((a) => a.name === 'Chi').status, 'not_due');
});

test('chuyên cần theo tháng: ngày 22 nghỉ 2 ngày thì mất; ngày chốt rơi vào T4 trả ở tuần sau', async () => {
  const { svc, full, weeks } = await attendanceSetup();
  for (const wk of weeks) {
    const rows = [SHEET[0], SHEET[1], full('Phương'), full('Tâm')];
    rows.push(wk === '2026-11-06' ? ['Chi', 'off', '', 'off', '', '6:00', '12:00'] : full('Chi')); // nghỉ 2 ngày trong 22/10–21/11
    svc.importMatrix(wk, rows, 'test', null);
  }
  const w = svc.calculate('2026-11-20');
  const chi = w.attendance.find((a) => a.name === 'Chi');
  assert.equal(chi.status, 'lost'); assert.equal(chi.absent, 2);
  assert.equal(chi.cycleStart, '2026-10-22'); assert.equal(chi.cycleEnd, '2026-11-21');
  const tam = w.attendance.find((a) => a.name === 'Tâm');
  assert.equal(tam.status, 'eligible'); // chốt 18/11 (T4) → trả tuần T6 20/11
  assert.equal(tam.cycleEnd, '2026-11-17');
  assert.equal(w.run.items.find((i) => i.name === 'Tâm').lines.find((l) => l.code === 'ATTENDANCE').amount, 200000);
});

test('chuyên cần theo tháng: tuần thiếu dữ liệu → admin tích; tuần đóng cửa không tính', async () => {
  const { svc, full } = await attendanceSetup();
  const phuong = empId(svc, 'Phương');
  // Chỉ có dữ liệu từ 30/10; tuần 16/10 và 23/10 thiếu
  for (const wk of ['2026-10-30', '2026-11-06', '2026-11-13']) svc.importMatrix(wk, [SHEET[0], SHEET[1], full('Phương')], 'test', null);
  let w = svc.calculate('2026-11-13');
  let ov = w.attendance.find((a) => a.name === 'Phương');
  assert.equal(ov.status, 'missing');
  assert.deepEqual(ov.weeks.filter((x) => x.missing).map((x) => x.week), ['2026-10-16', '2026-10-23']);
  // 23/10 quán đóng cửa → không còn tính; 16/10 admin tích Đủ
  svc.setWeekClosed('2026-10-23', true);
  w = svc.setAttendanceOverride('2026-11-13', phuong, '2026-10-16', 'full');
  w = svc.calculate('2026-11-13');
  ov = w.attendance.find((a) => a.name === 'Phương');
  assert.equal(ov.status, 'eligible');
  assert.ok(!ov.weeks.some((x) => x.week === '2026-10-23'));
  // Tích Không đủ → mất
  svc.setAttendanceOverride('2026-11-13', phuong, '2026-10-16', 'not_full');
  assert.equal(svc.calculate('2026-11-13').attendance.find((a) => a.name === 'Phương').status, 'lost');
});
