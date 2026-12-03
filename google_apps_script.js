/**
 * =========================================================================
 * GOOGLE APPS SCRIPT: SAFE SURGICAL MOD SCHEDULE SYNC (v2.0)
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
 * FITUR KEAMANAN v2.0:
 * 1. action === 'swap_schedule': HANYA mengubah 2-4 sel yang ditukar
 *    berdasarkan Nama Karyawan (Kolom A) & Tanggal (Baris 3).
 *    TIDAK PERNAH menyentuh baris karyawan lain atau tanggal lain!
 * 2. action === 'save_schedule': Mencocokkan baris berdasarkan Nama Karyawan
 *    sehingga urutan baris tidak pernah bergeser, dan menolak penimpaan
 *    jika data shift yang dikirim kosong/terlalu sedikit (Anti-Wipe Guard).
 * 3. TIDAK PERNAH memanggil sheet.clear() dan TIDAK PERNAH menghapus rumus Count.
 * =========================================================================
 */

function getShiftBgColor(shift) {
  if (shift === 'MOD1') return '#e0e7ff'; // Soft Indigo
  if (shift === 'MOD2') return '#fef3c7'; // Soft Amber
  if (shift === 'MOD') return '#d1fae5';  // Soft Emerald
  return '#ffffff';
}

function findDateColumnMap(sheet) {
  var lastCol = Math.max(sheet.getLastColumn(), 35);
  var headerRows = sheet.getRange(1, 1, Math.min(5, Math.max(sheet.getLastRow(), 3)), lastCol).getValues();
  var dateColMap = {}; // { dayNum: 1-based col index }

  for (var r = 0; r < headerRows.length; r++) {
    var row = headerRows[r];
    var matches = 0;
    var tempMap = {};
    for (var c = 0; c < row.length; c++) {
      var raw = String(row[c] || '').trim().replace(/^0+/, '');
      var num = parseInt(raw, 10);
      if (!isNaN(num) && num >= 1 && num <= 31 && String(num) === raw) {
        matches++;
        tempMap[num] = c + 1;
      }
    }
    if (matches >= 10) {
      dateColMap = tempMap;
      return { dateRow: r + 1, dateColMap: dateColMap };
    }
  }

  // Fallback standar: Kolom C (3) = Tanggal 1 ... Kolom AG (33) = Tanggal 31
  for (var d = 1; d <= 31; d++) {
    dateColMap[d] = d + 2;
  }
  return { dateRow: 3, dateColMap: dateColMap };
}

function findOfficerRowMap(sheet, startRow) {
  var lastRow = sheet.getLastRow();
  var rowMap = {}; // { lowerName: 1-based row index }
  if (lastRow < startRow) return rowMap;

  var nameValues = sheet.getRange(startRow, 1, lastRow - startRow + 1, 1).getValues();
  for (var i = 0; i < nameValues.length; i++) {
    var name = String(nameValues[i][0] || '').trim();
    if (name) {
      var lower = name.toLowerCase();
      if (lower.indexOf('total') === -1 && lower.indexOf('count') === -1 && lower.indexOf('jumlah') === -1) {
        rowMap[lower] = startRow + i;
      }
    }
  }
  return rowMap;
}

function countExistingShifts(sheet, startRow, dateColMap) {
  var lastRow = sheet.getLastRow();
  if (lastRow < startRow) return 0;
  var vals = sheet.getRange(startRow, 3, lastRow - startRow + 1, 31).getValues();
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
        message: 'No payload received'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    var data = JSON.parse(e.postData.contents);
    var action = data.action || 'save_schedule';
    var now = new Date();
    var monthNamesDefault = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    var sheetName = data.sheetName || (monthNamesDefault[now.getMonth()] + ' ' + now.getFullYear());

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(sheetName);

    // 1. Tangani PING / CEK KONEKSI
    if (action === 'ping') {
      return ContentService.createTextOutput(JSON.stringify({
        status: 'success',
        version: '2.0-safe-surgical',
        message: 'Webhook connected successfully!'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 2. Tangani GET / BACA DATA (Hanya membaca, tanpa merubah)
    if (action === 'get_schedule') {
      if (!sheet) {
        return ContentService.createTextOutput(JSON.stringify({
          status: 'error',
          message: 'Sheet ' + sheetName + ' not found'
        })).setMimeType(ContentService.MimeType.JSON);
      }
      var values = sheet.getDataRange().getValues();
      return ContentService.createTextOutput(JSON.stringify({
        status: 'success',
        data: values
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 3. Tangani SWAP SCHEDULE (SURGICAL UPDATE - HANYA 2-4 SEL YANG DITUKAR!)
    if (action === 'swap_schedule') {
      if (!sheet) {
        return ContentService.createTextOutput(JSON.stringify({
          status: 'error',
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
          message: 'Tidak ada cellUpdates untuk ditukar.'
        })).setMimeType(ContentService.MimeType.JSON);
      }

      var applied = [];
      var missing = [];

      for (var u = 0; u < updates.length; u++) {
        var upd = updates[u];
        var officerKey = String(upd.officerName || '').trim().toLowerCase();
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
        status: applied.length > 0 ? 'success' : 'error',
        version: '2.0-safe-surgical',
        mode: 'surgical_swap',
        message: 'Tukar jadwal berhasil diterapkan pada ' + applied.length + ' sel di sheet ' + sheetName + '.',
        applied: applied,
        missing: missing
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 4. Tangani SIMPAN JADWAL PENUH (DENGAN ANTI-WIPE & PRESERVE ROW ORDER)
    if (action === 'save_schedule') {
      var officers = data.officers;
      if (!officers || !Array.isArray(officers) || officers.length === 0) {
        return ContentService.createTextOutput(JSON.stringify({
          status: 'warning',
          message: 'Data petugas kosong, update dibatalkan demi keamanan sheet.'
        })).setMimeType(ContentService.MimeType.JSON);
      }

      var incomingShifts = countPayloadShifts(officers);

      // Jika sheet belum ada, buat sheet baru dengan header standar
      if (!sheet) {
        sheet = ss.insertSheet(sheetName);
        var parts = sheetName.split(' ');
        var monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        var monthIdx = monthNames.indexOf(parts[0]) !== -1 ? monthNames.indexOf(parts[0]) : now.getMonth();
        var year = parseInt(parts[1], 10) || now.getFullYear();
        var daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
        var dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

        var h2 = ['Day', ''];
        var h3 = ['', ''];
        for (var dInit = 1; dInit <= 31; dInit++) {
          if (dInit <= daysInMonth) {
            var dt = new Date(year, monthIdx, dInit);
            h2.push(dayNames[dt.getDay()]);
            h3.push(dInit < 10 ? '0' + dInit : String(dInit));
          } else {
            h2.push('');
            h3.push('');
          }
        }
        h2.push('Count');
        h3.push('');
        sheet.getRange(1, 1).setValue('Schedule MOD ' + sheetName).setFontWeight('bold');
        sheet.getRange(2, 1, 1, h2.length).setValues([h2]).setFontWeight('bold');
        sheet.getRange(3, 1, 1, h3.length).setValues([h3]).setFontWeight('bold');
      }

      var hInfo = findDateColumnMap(sheet);
      var dataStartRow = hInfo.dateRow + 1;
      var existingShifts = countExistingShifts(sheet, dataStartRow, hInfo.dateColMap);

      // ANTI-WIPE GUARD: Tolak jika sheet sudah punya jadwal banyak tapi payload hampir kosong!
      if (!data.forceOverwrite && existingShifts >= 15 && incomingShifts < Math.floor(existingShifts * 0.4)) {
        return ContentService.createTextOutput(JSON.stringify({
          status: 'error',
          message: 'DIBATALKAN (Anti-Wipe Guard): Sheet memiliki ' + existingShifts + ' shift, tetapi payload hanya memiliki ' + incomingShifts + ' shift.'
        })).setMimeType(ContentService.MimeType.JSON);
      }

      if (incomingShifts === 0 && !data.forceOverwrite) {
        return ContentService.createTextOutput(JSON.stringify({
          status: 'warning',
          message: 'DIBATALKAN: Payload tidak memiliki jadwal shift sama sekali.'
        })).setMimeType(ContentService.MimeType.JSON);
      }

      // PRESERVE ROW ORDER: Cocokkan baris berdasarkan Nama Karyawan agar tidak pernah menggeser baris!
      var existingRowMap = findOfficerRowMap(sheet, dataStartRow);
      var hasExistingOfficers = Object.keys(existingRowMap).length > 0;

      if (hasExistingOfficers) {
        var nextAppendRow = Math.max(sheet.getLastRow() + 1, dataStartRow);
        var updatedCount = 0;

        for (var i = 0; i < officers.length; i++) {
          var off = officers[i];
          var nameStr = String(off.name || '').trim();
          if (!nameStr) continue;
          var key = nameStr.toLowerCase();
          var targetRow = existingRowMap[key];

          var shiftRow = [];
          var bgRow = [];
          for (var d = 1; d <= 31; d++) {
            var sh = (off.shifts && off.shifts[d]) ? String(off.shifts[d]).trim().toUpperCase() : '';
            shiftRow.push(sh);
            bgRow.push(getShiftBgColor(sh));
          }

          if (targetRow) {
            // Update HANYA kolom tanggal C..AG (kolom 3..33) pada baris karyawan yang cocok!
            var shiftRange = sheet.getRange(targetRow, 3, 1, 31);
            shiftRange.setValues([shiftRow]);
            shiftRange.setBackgrounds([bgRow]);
            updatedCount++;
          } else {
            // Karyawan baru yang belum ada di sheet -> tambahkan di baris bawah
            var fullRow = [nameStr, off.role || ''].concat(shiftRow);
            var fullBg = ['#ffffff', '#ffffff'].concat(bgRow);
            var appendRange = sheet.getRange(nextAppendRow, 1, 1, 33);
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
          version: '2.0-safe-surgical',
          mode: 'row_matched_save',
          message: 'Jadwal ' + sheetName + ' berhasil diperbarui secara aman (' + updatedCount + ' Petugas, urutan baris dipertahankan)!',
          officersCount: updatedCount
        })).setMimeType(ContentService.MimeType.JSON);
      } else {
        // Sheet masih kosong (belum ada karyawan) -> tulis batch A4:AG
        var gridValues = [];
        var bgColors = [];

        for (var j = 0; j < officers.length; j++) {
          var offNew = officers[j];
          var rowVal = [offNew.name || '', offNew.role || ''];
          var rowBg = ['#ffffff', '#ffffff'];

          for (var dn = 1; dn <= 31; dn++) {
            var shiftVal = (offNew.shifts && offNew.shifts[dn]) ? String(offNew.shifts[dn]).trim().toUpperCase() : '';
            rowVal.push(shiftVal);
            rowBg.push(getShiftBgColor(shiftVal));
          }
          gridValues.push(rowVal);
          bgColors.push(rowBg);
        }

        var targetRange = sheet.getRange(dataStartRow, 1, gridValues.length, 33);
        targetRange.setValues(gridValues);
        targetRange.setBackgrounds(bgColors);
        SpreadsheetApp.flush();

        return ContentService.createTextOutput(JSON.stringify({
          status: 'success',
          version: '2.0-safe-surgical',
          mode: 'initial_batch_save',
          message: 'Jadwal ' + sheetName + ' berhasil disimpan (' + officers.length + ' Petugas)!',
          officersCount: officers.length
        })).setMimeType(ContentService.MimeType.JSON);
      }
    }

    return ContentService.createTextOutput(JSON.stringify({
      status: 'ignored',
      message: 'Unknown action: ' + action
    })).setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      status: 'error',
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
    version: '2.0-safe-surgical',
    availableSheets: sheetNames
  })).setMimeType(ContentService.MimeType.JSON);
}
