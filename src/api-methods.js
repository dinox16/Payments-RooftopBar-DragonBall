'use strict';
// Các hàm của PayrollService mà giao diện được phép gọi (dùng chung cho máy tính và điện thoại).
module.exports = new Set([
  'getSettings', 'saveSettings', 'listEmployees', 'saveEmployee', 'deleteEmployee', 'listBanks',
  'getWeek', 'setWeekClosed', 'syncFromGoogle', 'importFile', 'setShiftManual', 'setEvent',
  'calculate', 'preflight', 'confirm', 'unlock', 'history', 'importAccounts', 'exportAccountTemplate',
  'transferQrs', 'markPaid', 'addEmployeesAndReimport', 'setTip', 'listDeductions', 'saveDeduction',
  'deleteDeduction', 'setAttendanceOverride',
]);
