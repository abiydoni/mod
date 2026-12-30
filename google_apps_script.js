/**
 * =========================================================================
 * GOOGLE APPS SCRIPT: SAFE SURGICAL MOD SCHEDULE SYNC + SWAP LOG (v2.2)
 * =========================================================================
 * CARA UPDATE SCRIPT INI DI GOOGLE SHEETS:
 * 1. Buka Google Sheets Anda
 * 2. Klik menu: Ekstensi (Extensions) > Apps Script
 * 3. Pastikan HANYA ada 1 file .gs di panel kiri (hapus file .gs duplikat lain)
 * 4. Hapus semua kode lama, lalu paste seluruh kode di bawah ini
 * 5. Klik ikon Simpan (Ctrl+S)
 * 6. Klik tombol "Terapkan" (Deploy) > "Kelola deployment" (Manage deployments)
 * 7. Klik ikon pensil (Edit) pada deployment aktif Anda
 * 8. Di bagian "Versi" (Version), pilih "Versi baru" (New version)
 * 9. Klik "Terapkan" (Deploy) -> URL Webhook tetap sama, tidak perlu diubah di Web!
 *
 * FITUR KEAMANAN v2.2:
 * 1. action === 'swap_schedule': HANYA mengubah 2-4 sel yang ditukar berdasarkan
 *    Nama Karyawan (Kolom A) & Tanggal (Baris 3), SEKALIGUS otomatis mencatat
 *    riwayat laporan + 4 tanda tangan digital ke tab tabel "Riwayat Tukar Jadwal".
 * 2. action === 'get_swaps' / 'log_swap': Membaca & mencadangkan riwayat laporan
 *    tukar jadwal dari/ke tab "Riwayat Tukar Jadwal" agar tidak pernah hilang
 *    meski server cPanel di-restart atau di-deploy ulang.
 * 3. action === 'save_schedule': Mencocokkan baris berdasarkan Nama Karyawan,
 *    hanya menulis kolom tanggal valid (28/29/30/31 hari) sehingga rumus Count
 *    tidak pernah terhapus, plus Anti-Wipe Guard.
 * 4. TIDAK PERNAH memanggil sheet.clear().
 * =========================================================================
 */

var SCRIPT_VERSION = '2.3-safe-surgical';
var SWAP_LOG_SHEET_NAME = 'Riwayat Tukar Jadwal';

function normalizeName(str) {
  return String(str || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function getShiftBgColor(shift) {
  var norm = String(shift || '').replace(/\s+/g, ' ').trim().toUpperCase();
  if (norm === 'MOD1' || norm === 'MOD 1') return '#e0e7ff'; // Soft Indigo
  if (norm === 'MOD2' || norm === 'MOD 2') return '#fef3c7'; // Soft Amber
  if (/^MOD\s*1\s*&\s*2$/.test(norm) || /^MOD\s*1\s*\/\s*2$/.test(norm)) return '#f3e8ff'; // Soft Purple (MOD 1 & 2)
  if (norm === 'MOD') return '#d1fae5';  // Soft Emerald
  return '#ffffff';
}

function resolveSheetByName(ss, rawName) {
  if (!rawName) return null;
  var direct = ss.getSheetByName(rawName);
  if (direct) return direct;

  var normalized = String(rawName).replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  var byNorm = ss.getSheetByName(normalized);
  if (byNorm) return byNorm;

  var idToEn = {
    'januari': 'January', 'februari': 'February', 'maret': 'March', 'april': 'April',
    'mei': 'May', 'juni': 'June', 'juli': 'July', 'agustus': 'August',
    'september': 'September', 'oktober': 'October', 'november': 'November', 'desember': 'December'
  };
  var parts = normalized.split(' ');
  if (parts.length >= 2 && idToEn[parts[0].toLowerCase()]) {
    var enName = idToEn[parts[0].toLowerCase()] + ' ' + parts[1];
    var byEn = ss.getSheetByName(enName);
    if (byEn) return byEn;
  }

  var lowerTarget = normalized.toLowerCase();
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    if (sheets[i].getName().trim().toLowerCase() === lowerTarget) {
      return sheets[i];
    }
  }
  return null;
}

function ensureSwapLogSheet(ss) {
  var logSheet = ss.getSheetByName(SWAP_LOG_SHEET_NAME);
  if (!logSheet) {
    logSheet = ss.insertSheet(SWAP_LOG_SHEET_NAME);
    var headers = [
      'ID Laporan',
      'Waktu Pengajuan (WIB)',
      'Periode',
      'Pemohon (Employee 1)',
      'Tanggal Asal',
      'Shift Asal',
      'Pengganti (Employee 2)',
      'Tanggal Pengganti',
      'Shift Pengganti',
      'Alasan',
      'Status',
      'Timestamp ISO',
      'TTD Employee 1',
      'TTD Employee 2',
      'TTD General Manager',
      'TTD HR Manager'
    ];
    var headerRange = logSheet.getRange(1, 1, 1, headers.length);
    headerRange.setValues([headers]);
    headerRange.setFontWeight('bold');
    headerRange.setBackground('#0f172a');
    headerRange.setFontColor('#ffffff');
    logSheet.setFrozenRows(1);
    // Sembunyikan kolom data base64 TTD (M..P) agar tampilan tabel Google Sheets tetap bersih & rapi
    try {
      logSheet.hideColumns(13, 4);
    } catch (e) {}
  }
  return logSheet;
}

function safeCellSig(val) {
  var s = String(val || '');
  // Google Sheets max cell length is 50,000 chars
  return s.length <= 49000 ? s : '';
}

function formatWibTime(isoStr) {
  try {
    var d = isoStr ? new Date(isoStr) : new Date();
    return Utilities.formatDate(d, 'Asia/Jakarta', 'dd/MM/yyyy HH:mm:ss') + ' WIB';
  } catch (e) {
    return String(isoStr || '');
  }
}

function appendSwapHistoryRow(ss, swapLog) {
  if (!swapLog || !swapLog.id) return { logged: false, reason: 'No swapLog provided' };
  var logSheet = ensureSwapLogSheet(ss);
  var lastRow = logSheet.getLastRow();

  // Deduplikasi berdasarkan ID di kolom A agar retry tidak menggandakan baris
  if (lastRow >= 2) {
    var existingIds = logSheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < existingIds.length; i++) {
      if (String(existingIds[i][0] || '').trim() === String(swapLog.id).trim()) {
        return { logged: true, duplicate: true, row: i + 2 };
      }
    }
  }

  var sigs = swapLog.signatures || {};
  var isoTs = swapLog.timestamp || new Date().toISOString();
  var appDatesJoined = swapLog.applicantDate2
    ? (String(swapLog.applicantDate || '') + ' | ' + String(swapLog.applicantDate2))
    : String(swapLog.applicantDate || '');
  var appShiftsJoined = swapLog.applicantShift2
    ? (String(swapLog.applicantShift || '') + ' | ' + String(swapLog.applicantShift2))
    : String(swapLog.applicantShift || '');
  var tgtDatesJoined = swapLog.targetDate2
    ? (String(swapLog.targetDate || '') + ' | ' + String(swapLog.targetDate2))
    : String(swapLog.targetDate || '');
  var tgtShiftsJoined = swapLog.targetShift2
    ? (String(swapLog.targetShift || '') + ' | ' + String(swapLog.targetShift2))
    : String(swapLog.targetShift || '');

  var rowData = [
    String(swapLog.id || ''),
    formatWibTime(isoTs),
    String(swapLog.sheetName || ''),
    String(swapLog.applicant || ''),
    appDatesJoined,
    appShiftsJoined,
    String(swapLog.target || ''),
    tgtDatesJoined,
    tgtShiftsJoined,
    String(swapLog.reason || 'Tukar jadwal MOD'),
    String(swapLog.status || 'APPROVED_AND_SYNCED'),
    String(isoTs),
    safeCellSig(sigs.p1),
    safeCellSig(sigs.p2),
    safeCellSig(sigs.gm),
    safeCellSig(sigs.hrm)
  ];

  logSheet.appendRow(rowData);
  return { logged: true, row: logSheet.getLastRow() };
}

function readSwapHistoryRows(ss) {
  var logSheet = ss.getSheetByName(SWAP_LOG_SHEET_NAME);
  if (!logSheet) return [];
  var lastRow = logSheet.getLastRow();
  if (lastRow < 2) return [];

  var numCols = Math.min(Math.max(logSheet.getLastColumn(), 12), 16);
  var values = logSheet.getRange(2, 1, lastRow - 1, numCols).getValues();
  var swaps = [];

  var formatDateCell = function(val) {
    if (!val) return '';
    if (val instanceof Date && !isNaN(val.getTime())) {
      return Utilities.formatDate(val, 'Asia/Jakarta', 'yyyy-MM-dd');
    }
    var str = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
    var parsed = new Date(str);
    if (!isNaN(parsed.getTime())) {
      return Utilities.formatDate(parsed, 'Asia/Jakarta', 'yyyy-MM-dd');
    }
    return str;
  };

  var formatMonthYearCell = function(val) {
    if (!val) return '';
    if (val instanceof Date && !isNaN(val.getTime())) {
      return Utilities.formatDate(val, 'Asia/Jakarta', 'MMMM yyyy');
    }
    return String(val).trim();
  };

  var formatIsoCell = function(val) {
    if (!val) return new Date().toISOString();
    if (val instanceof Date && !isNaN(val.getTime())) {
      return val.toISOString();
    }
    return String(val).trim() || new Date().toISOString();
  };

  for (var i = values.length - 1; i >= 0; i--) {
    var r = values[i];
    var id = String(r[0] || '').trim();
    if (!id) continue;

    var splitPipe = function(raw) {
      var str = String(raw || '');
      if (str.indexOf('|') !== -1) {
        return str.split('|').map(function(x) { return x.trim(); });
      }
      return [raw];
    };
    var appDateParts = splitPipe(r[4]);
    var appShiftParts = splitPipe(r[5]);
    var tgtDateParts = splitPipe(r[7]);
    var tgtShiftParts = splitPipe(r[8]);

    var appDate = formatDateCell(appDateParts[0]);
    var appDate2 = appDateParts[1] ? formatDateCell(appDateParts[1]) : '';
    var tgtDate = formatDateCell(tgtDateParts[0]);
    var tgtDate2 = tgtDateParts[1] ? formatDateCell(tgtDateParts[1]) : '';
    var parseDayNum = function(ds) {
      if (!ds) return 0;
      var parts = ds.split('-');
      return parts.length === 3 ? parseInt(parts[2], 10) : parseInt(ds, 10) || 0;
    };

    swaps.push({
      id: id,
      sheetName: formatMonthYearCell(r[2]),
      applicant: String(r[3] || '').trim(),
      applicantDate: appDate,
      applicantDay: parseDayNum(appDate),
      applicantShift: String(appShiftParts[0] || '').trim(),
      applicantDate2: appDate2 || null,
      applicantDay2: appDate2 ? parseDayNum(appDate2) : null,
      applicantShift2: appShiftParts[1] ? String(appShiftParts[1]).trim() : null,
      target: String(r[6] || '').trim(),
      targetDate: tgtDate,
      targetDay: parseDayNum(tgtDate),
      targetShift: String(tgtShiftParts[0] || '').trim(),
      targetDate2: tgtDate2 || null,
      targetDay2: tgtDate2 ? parseDayNum(tgtDate2) : null,
      targetShift2: tgtShiftParts[1] ? String(tgtShiftParts[1]).trim() : null,
      reason: String(r[9] || 'Tukar jadwal MOD').trim(),
      status: String(r[10] || 'APPROVED_AND_SYNCED').trim(),
      timestamp: formatIsoCell(r[11]),
      signatures: {
        p1: String(r[12] || ''),
        p2: String(r[13] || ''),
        gm: String(r[14] || ''),
        hrm: String(r[15] || '')
      },
      googleSync: true,
      source: 'google_sheet_log'
    });
  }
  return swaps;
}

function findDateColumnMap(sheet) {
  var lastCol = Math.max(sheet.getLastColumn(), 35);
  var headerRows = sheet.getRange(1, 1, Math.min(5, Math.max(sheet.getLastRow(), 3)), lastCol).getValues();
  var dateColMap = {};

  for (var r = 0; r < headerRows.length; r++) {
    var row = headerRows[r];
    var matches = 0;
    var tempMap = {};
    var minCol = 999;
    var maxCol = 0;
    var maxDay = 0;
    for (var c = 0; c < row.length; c++) {
      var raw = String(row[c] || '').trim().replace(/^0+/, '');
      var num = parseInt(raw, 10);
      if (!isNaN(num) && num >= 1 && num <= 31 && String(num) === raw) {
        matches++;
        tempMap[num] = c + 1;
        if (c + 1 < minCol) minCol = c + 1;
        if (c + 1 > maxCol) maxCol = c + 1;
        if (num > maxDay) maxDay = num;
      }
    }
    if (matches >= 10) {
      return {
        dateRow: r + 1,
        dateColMap: tempMap,
        minCol: minCol,
        maxCol: maxCol,
        maxDay: maxDay
      };
    }
  }

  var daysInMonth = 31;
  var nameParts = String(sheet.getName() || '').split(' ');
  var monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var mIdx = monthNames.indexOf(nameParts[0]);
  var yr = parseInt(nameParts[1], 10);
  if (mIdx !== -1 && !isNaN(yr)) {
    daysInMonth = new Date(yr, mIdx + 1, 0).getDate();
  }

  for (var d = 1; d <= daysInMonth; d++) {
    dateColMap[d] = d + 2;
  }
  return {
    dateRow: 3,
    dateColMap: dateColMap,
    minCol: 3,
    maxCol: daysInMonth + 2,
    maxDay: daysInMonth
  };
}

function findOfficerRowMap(sheet, startRow) {
  var lastRow = sheet.getLastRow();
  var rowMap = {};
  if (lastRow < startRow) return rowMap;

  var nameValues = sheet.getRange(startRow, 1, lastRow - startRow + 1, 1).getValues();
  for (var i = 0; i < nameValues.length; i++) {
    var lower = normalizeName(nameValues[i][0]);
    if (lower) {
      if (lower.indexOf('total') === -1 && lower.indexOf('count') === -1 && lower.indexOf('jumlah') === -1) {
        rowMap[lower] = startRow + i;
      }
    }
  }
  return rowMap;
}

function countExistingShifts(sheet, startRow, headerInfo) {
  var lastRow = sheet.getLastRow();
  if (lastRow < startRow) return 0;
  var startCol = headerInfo.minCol || 3;
  var numCols = Math.max(1, (headerInfo.maxCol || 33) - startCol + 1);
  var vals = sheet.getRange(startRow, startCol, lastRow - startRow + 1, numCols).getValues();
  var count = 0;
  for (var r = 0; r < vals.length; r++) {
    for (var c = 0; c < vals[r].length; c++) {
      var v = String(vals[r][c] || '').trim().toUpperCase();
      if (v && v.indexOf('MOD') === 0) count++;
    }
  }
  return count;
}

function countPayloadShifts(officers) {
  if (!officers || !Array.isArray(officers)) return 0;
  var count = 0;
  for (var i = 0; i < officers.length; i++) {
    var s = officers[i] && officers[i].shifts;
    if (s) {
      for (var k in s) {
        if (s.hasOwnProperty(k) && String(s[k] || '').trim() !== '') {
          count++;
        }
      }
    }
  }
  return count;
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return ContentService.createTextOutput(JSON.stringify({
        status: 'error',
        version: SCRIPT_VERSION,
        message: 'No payload received'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    var data = JSON.parse(e.postData.contents);
    var action = data.action || 'save_schedule';
    var now = new Date();
    var monthNamesDefault = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    var sheetName = data.sheetName || (monthNamesDefault[now.getMonth()] + ' ' + now.getFullYear());

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = resolveSheetByName(ss, sheetName);

    // 1. Tangani PING / CEK KONEKSI
    if (action === 'ping') {
      return ContentService.createTextOutput(JSON.stringify({
        status: 'success',
        version: SCRIPT_VERSION,
        message: 'Webhook connected successfully!'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 2. Tangani GET / BACA DATA JADWAL
    if (action === 'get_schedule') {
      if (!sheet) {
        return ContentService.createTextOutput(JSON.stringify({
          status: 'error',
          version: SCRIPT_VERSION,
          message: 'Sheet ' + sheetName + ' not found'
        })).setMimeType(ContentService.MimeType.JSON);
      }
      var values = sheet.getDataRange().getValues();
      return ContentService.createTextOutput(JSON.stringify({
        status: 'success',
        version: SCRIPT_VERSION,
        data: values
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 2b. Tangani GET_SWAPS (Baca seluruh Riwayat Tukar Jadwal dari tab tabel permanen)
    if (action === 'get_swaps') {
      var swapsList = readSwapHistoryRows(ss);
      return ContentService.createTextOutput(JSON.stringify({
        status: 'success',
        version: SCRIPT_VERSION,
        swaps: swapsList,
        count: swapsList.length
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 2c. Tangani LOG_SWAP (Simpan 1 atau banyak riwayat tukar jadwal ke tab tabel permanen)
    if (action === 'log_swap') {
      var logRes = appendSwapHistoryRow(ss, data.swapLog || data);
      SpreadsheetApp.flush();
      return ContentService.createTextOutput(JSON.stringify({
        status: logRes.logged ? 'success' : 'error',
        version: SCRIPT_VERSION,
        result: logRes
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 3. Tangani SWAP SCHEDULE (SURGICAL UPDATE 2-4 SEL + AUTO LOG KE TAB RIWAYAT TUKAR JADWAL)
    if (action === 'swap_schedule') {
      if (!sheet) {
        return ContentService.createTextOutput(JSON.stringify({
          status: 'error',
          version: SCRIPT_VERSION,
          message: 'Sheet "' + sheetName + '" tidak ditemukan di Google Sheets.'
        })).setMimeType(ContentService.MimeType.JSON);
      }

      var headerInfo = findDateColumnMap(sheet);
      var startRow = headerInfo.dateRow + 1;
      var dateColMap = headerInfo.dateColMap;
      var rowMap = findOfficerRowMap(sheet, startRow);

      var updates = data.cellUpdates || [];
      if (!Array.isArray(updates) || updates.length === 0) {
        return ContentService.createTextOutput(JSON.stringify({
          status: 'error',
          version: SCRIPT_VERSION,
          message: 'Tidak ada cellUpdates untuk ditukar.'
        })).setMimeType(ContentService.MimeType.JSON);
      }

      var applied = [];
      var missing = [];

      for (var u = 0; u < updates.length; u++) {
        var upd = updates[u];
        var officerKey = normalizeName(upd.officerName);
        var dayNum = parseInt(upd.day, 10);
        var newShift = String(upd.shift || '').trim().toUpperCase();

        var rowIdx = rowMap[officerKey];
        var colIdx = dateColMap[dayNum];

        if (!rowIdx) {
          missing.push('Karyawan tidak ditemukan: ' + upd.officerName);
          continue;
        }
        if (!colIdx) {
          missing.push('Kolom tanggal tidak ditemukan: ' + dayNum);
          continue;
        }

        var cell = sheet.getRange(rowIdx, colIdx);
        cell.setValue(newShift);
        cell.setBackground(getShiftBgColor(newShift));
        applied.push({ officer: upd.officerName, row: rowIdx, day: dayNum, col: colIdx, shift: newShift });
      }

      // Otomatis catat juga ke tab tabel permanen "Riwayat Tukar Jadwal"
      var historyResult = null;
      if (applied.length > 0 && data.swapLog) {
        try {
          historyResult = appendSwapHistoryRow(ss, data.swapLog);
        } catch (logErr) {
          historyResult = { logged: false, error: logErr.toString() };
        }
      }

      SpreadsheetApp.flush();

      return ContentService.createTextOutput(JSON.stringify({
        status: (applied.length > 0 && missing.length === 0) ? 'success' : (applied.length > 0 ? 'partial' : 'error'),
        version: SCRIPT_VERSION,
        mode: 'surgical_swap',
        message: 'Tukar jadwal berhasil diterapkan pada ' + applied.length + ' sel di sheet ' + sheet.getName() + '.',
        applied: applied,
        missing: missing,
        historyLogged: historyResult
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 4. Tangani SIMPAN JADWAL PENUH (DENGAN ANTI-WIPE, PRESERVE ROW ORDER & PRESERVE COUNT FORMULA)
    if (action === 'save_schedule') {
      var officers = data.officers;
      if (!officers || !Array.isArray(officers) || officers.length === 0) {
        return ContentService.createTextOutput(JSON.stringify({
          status: 'warning',
          version: SCRIPT_VERSION,
          message: 'Data petugas kosong, update dibatalkan demi keamanan sheet.'
        })).setMimeType(ContentService.MimeType.JSON);
      }

      var incomingShifts = countPayloadShifts(officers);

      if (!sheet) {
        var cleanName = String(sheetName).replace(/_/g, ' ').trim();
        sheet = ss.insertSheet(cleanName);
        var parts = cleanName.split(' ');
        var monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        var monthIdx = monthNames.indexOf(parts[0]) !== -1 ? monthNames.indexOf(parts[0]) : now.getMonth();
        var year = parseInt(parts[1], 10) || now.getFullYear();
        var daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
        var dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

        var h2 = ['Day', ''];
        var h3 = ['', ''];
        for (var dInit = 1; dInit <= daysInMonth; dInit++) {
          var dt = new Date(year, monthIdx, dInit);
          h2.push(dayNames[dt.getDay()]);
          h3.push(dInit < 10 ? '0' + dInit : String(dInit));
        }
        h2.push('Count');
        h3.push('');
        sheet.getRange(1, 1).setValue('Schedule MOD ' + cleanName).setFontWeight('bold');
        sheet.getRange(2, 1, 1, h2.length).setValues([h2]).setFontWeight('bold');
        sheet.getRange(3, 1, 1, h3.length).setValues([h3]).setFontWeight('bold');
      }

      var hInfo = findDateColumnMap(sheet);
      var dataStartRow = hInfo.dateRow + 1;
      var existingShifts = countExistingShifts(sheet, dataStartRow, hInfo);

      if (!data.forceOverwrite && existingShifts >= 15 && incomingShifts < Math.floor(existingShifts * 0.4)) {
        return ContentService.createTextOutput(JSON.stringify({
          status: 'error',
          version: SCRIPT_VERSION,
          message: 'DIBATALKAN (Anti-Wipe Guard): Sheet memiliki ' + existingShifts + ' shift, tetapi payload hanya memiliki ' + incomingShifts + ' shift.'
        })).setMimeType(ContentService.MimeType.JSON);
      }

      if (incomingShifts === 0 && !data.forceOverwrite) {
        return ContentService.createTextOutput(JSON.stringify({
          status: 'warning',
          version: SCRIPT_VERSION,
          message: 'DIBATALKAN: Payload tidak memiliki jadwal shift sama sekali.'
        })).setMimeType(ContentService.MimeType.JSON);
      }

      var validDaysCount = hInfo.maxDay || 31;
      var startDateCol = hInfo.minCol || 3;

      var existingRowMap = findOfficerRowMap(sheet, dataStartRow);
      var hasExistingOfficers = Object.keys(existingRowMap).length > 0;

      if (hasExistingOfficers) {
        var nextAppendRow = Math.max(sheet.getLastRow() + 1, dataStartRow);
        var updatedCount = 0;

        for (var i = 0; i < officers.length; i++) {
          var off = officers[i];
          var nameStr = String(off.name || '').trim();
          if (!nameStr) continue;
          var key = normalizeName(nameStr);
          var targetRow = existingRowMap[key];

          var shiftRow = [];
          var bgRow = [];
          for (var d = 1; d <= validDaysCount; d++) {
            var sh = (off.shifts && off.shifts[d]) ? String(off.shifts[d]).trim().toUpperCase() : '';
            shiftRow.push(sh);
            bgRow.push(getShiftBgColor(sh));
          }

          if (targetRow) {
            var shiftRange = sheet.getRange(targetRow, startDateCol, 1, validDaysCount);
            shiftRange.setValues([shiftRow]);
            shiftRange.setBackgrounds([bgRow]);
            updatedCount++;
          } else {
            var fullRow = [nameStr, off.role || ''].concat(shiftRow);
            var fullBg = ['#ffffff', '#ffffff'].concat(bgRow);
            var appendRange = sheet.getRange(nextAppendRow, 1, 1, 2 + validDaysCount);
            appendRange.setValues([fullRow]);
            appendRange.setBackgrounds([fullBg]);
            existingRowMap[key] = nextAppendRow;
            nextAppendRow++;
            updatedCount++;
          }
        }

        SpreadsheetApp.flush();

        return ContentService.createTextOutput(JSON.stringify({
          status: 'success',
          version: SCRIPT_VERSION,
          mode: 'row_matched_save',
          daysWritten: validDaysCount,
          message: 'Jadwal ' + sheet.getName() + ' berhasil diperbarui secara aman (' + updatedCount + ' Petugas, ' + validDaysCount + ' hari)!',
          officersCount: updatedCount
        })).setMimeType(ContentService.MimeType.JSON);
      } else {
        var gridValues = [];
        var bgColors = [];

        for (var j = 0; j < officers.length; j++) {
          var offNew = officers[j];
          var rowVal = [offNew.name || '', offNew.role || ''];
          var rowBg = ['#ffffff', '#ffffff'];

          for (var dn = 1; dn <= validDaysCount; dn++) {
            var shiftVal = (offNew.shifts && offNew.shifts[dn]) ? String(offNew.shifts[dn]).trim().toUpperCase() : '';
            rowVal.push(shiftVal);
            rowBg.push(getShiftBgColor(shiftVal));
          }
          gridValues.push(rowVal);
          bgColors.push(rowBg);
        }

        var targetRange = sheet.getRange(dataStartRow, 1, gridValues.length, 2 + validDaysCount);
        targetRange.setValues(gridValues);
        targetRange.setBackgrounds(bgColors);
        SpreadsheetApp.flush();

        return ContentService.createTextOutput(JSON.stringify({
          status: 'success',
          version: SCRIPT_VERSION,
          mode: 'initial_batch_save',
          daysWritten: validDaysCount,
          message: 'Jadwal ' + sheet.getName() + ' berhasil disimpan (' + officers.length + ' Petugas)!',
          officersCount: officers.length
        })).setMimeType(ContentService.MimeType.JSON);
      }
    }

    return ContentService.createTextOutput(JSON.stringify({
      status: 'ignored',
      version: SCRIPT_VERSION,
      message: 'Unknown action: ' + action
    })).setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      status: 'error',
      version: SCRIPT_VERSION,
      message: err.toString()
    })).setMimeType(ContentService.MimeType.JSON);
  }
}

function doGet(e) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets();
  var sheetNames = [];
  for (var i = 0; i < sheets.length; i++) {
    sheetNames.push(sheets[i].getName());
  }

  return ContentService.createTextOutput(JSON.stringify({
    status: 'success',
    version: SCRIPT_VERSION,
    availableSheets: sheetNames
  })).setMimeType(ContentService.MimeType.JSON);
}
