/**
 * =========================================================================
 * GOOGLE APPS SCRIPT: SAFE SURGICAL MOD SCHEDULE SYNC (v2.1)
 * =========================================================================
 * CARA UPDATE SCRIPT INI DI GOOGLE SHEETS:
 * 1. Buka Google Sheets Anda
 * 2. Klik menu: Ekstensi (Extensions) > Apps Script
 * 3. Hapus semua kode lama, lalu paste seluruh kode di bawah ini
 * 4. Klik ikon Simpan (Ctrl+S)
 * 5. Klik tombol "Terapkan" (Deploy) > "Kelola deployment" (Manage deployments)
 * 6. Klik ikon pensil (Edit) pada deployment aktif Anda
 * 7. Di bagian "Versi" (Version), pilih "Versi baru" (New version)
 * 8. Klik "Terapkan" (Deploy) -> URL Webhook tetap sama, tidak perlu diubah di Web!
 *
 * FITUR KEAMANAN v2.1:
 * 1. action === 'swap_schedule': HANYA mengubah 2-4 sel yang ditukar
 *    berdasarkan Nama Karyawan (Kolom A) & Tanggal (Baris 3).
 *    TIDAK PERNAH menyentuh baris karyawan lain atau tanggal lain!
 * 2. action === 'save_schedule':
 *    - Mencocokkan baris berdasarkan Nama Karyawan (urutan baris tidak bergeser).
 *    - HANYA menulis tepat kolom tanggal valid di bulan tsb (28/29/30/31 hari)
 *      berdasarkan header Baris 3 sehingga kolom rumus Count (AE/AF/AG/AH)
 *      TIDAK PERNAH terhapus di bulan 28/29/30 hari!
 *    - Anti-Wipe Guard menolak payload kosong / turun drastis.
 * 3. Normalisasi spasi nama & fallback nama sheet (underscore / Bahasa Indonesia).
 * 4. TIDAK PERNAH memanggil sheet.clear().
 * =========================================================================
 */

var SCRIPT_VERSION = '2.1-safe-surgical';

function normalizeName(str) {
  return String(str || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function getShiftBgColor(shift) {
  if (shift === 'MOD1') return '#e0e7ff'; // Soft Indigo
  if (shift === 'MOD2') return '#fef3c7'; // Soft Amber
  if (shift === 'MOD') return '#d1fae5';  // Soft Emerald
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

  // Case-insensitive match
  var lowerTarget = normalized.toLowerCase();
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    if (sheets[i].getName().trim().toLowerCase() === lowerTarget) {
      return sheets[i];
    }
  }
  return null;
}

function findDateColumnMap(sheet) {
  var lastCol = Math.max(sheet.getLastColumn(), 35);
  var headerRows = sheet.getRange(1, 1, Math.min(5, Math.max(sheet.getLastRow(), 3)), lastCol).getValues();
  var dateColMap = {}; // { dayNum: 1-based col index }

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

  // Fallback standar berdasarkan jumlah hari di sheetName (aman untuk bulan 28/29/30/31 hari)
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
  var rowMap = {}; // { normalizedName: 1-based row index }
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

    // 2. Tangani GET / BACA DATA (Hanya membaca, tanpa merubah)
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

    // 3. Tangani SWAP SCHEDULE (SURGICAL UPDATE - HANYA 2-4 SEL YANG DITUKAR!)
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

      SpreadsheetApp.flush();

      return ContentService.createTextOutput(JSON.stringify({
        status: (applied.length > 0 && missing.length === 0) ? 'success' : (applied.length > 0 ? 'partial' : 'error'),
        version: SCRIPT_VERSION,
        mode: 'surgical_swap',
        message: 'Tukar jadwal berhasil diterapkan pada ' + applied.length + ' sel di sheet ' + sheet.getName() + '.',
        applied: applied,
        missing: missing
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

      // Jika sheet belum ada, buat sheet baru dengan jumlah kolom sesuai hari di bulan tsb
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

      // ANTI-WIPE GUARD: Tolak jika sheet sudah punya jadwal banyak tapi payload hampir kosong!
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

      // Hanya tulis tepat kolom tanggal yang ada di header (tidak pernah menimpa kolom Count!)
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
            // Update HANYA kolom tanggal valid (tidak pernah menyentuh Kolom A, B, maupun kolom Count!)
            var shiftRange = sheet.getRange(targetRow, startDateCol, 1, validDaysCount);
            shiftRange.setValues([shiftRow]);
            shiftRange.setBackgrounds([bgRow]);
            updatedCount++;
          } else {
            // Karyawan baru -> tambahkan di baris bawah (A..lastDateCol)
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
        // Sheet masih kosong -> tulis batch A4..(2 + validDaysCount)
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
