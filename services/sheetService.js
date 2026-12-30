const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const storage = require('./storageService');

const SCHEDULES_DIR = path.join(__dirname, '..', 'data', 'schedules');
if (!fs.existsSync(SCHEDULES_DIR)) {
  fs.mkdirSync(SCHEDULES_DIR, { recursive: true });
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const HARI_INDONESIA = {
  0: 'Minggu',
  1: 'Senin',
  2: 'Selasa',
  3: 'Rabu',
  4: 'Kamis',
  5: 'Jumat',
  6: 'Sabtu'
};

const BULAN_INDONESIA = {
  0: 'Januari',
  1: 'Februari',
  2: 'Maret',
  3: 'April',
  4: 'Mei',
  5: 'Juni',
  6: 'Juli',
  7: 'Agustus',
  8: 'September',
  9: 'Oktober',
  10: 'November',
  11: 'Desember'
};

// Built-in initial sample data from user's October 2026 sheet
const SEED_OFFICERS = [
  { name: 'Doni Abiyantoro', role: 'Chief Accountant', level: 'Manager', shifts: {} },
  { name: 'Bekti Utami', role: 'Asst. Sales Marketing Manager', level: 'Asst Manager', shifts: {} },
  { name: 'Fajar F', role: 'Chief Engineer', level: 'Manager', shifts: {} },
  { name: 'Ardhiny', role: 'HR Manager', level: 'Manager', shifts: {} },
  { name: 'Rama', role: 'FO Manager', level: 'Manager', shifts: {} },
  { name: 'Sugiartono', role: 'Bookkeeper', level: 'Asst Manager', shifts: {} },
  { name: 'Iqbal', role: 'Junior Sous Chef', level: 'Asst Manager', shifts: {} },
  { name: 'Agus Budiono Prastyo', role: 'IT Asst Manager', level: 'Asst Manager', shifts: {} },
  { name: 'Lukman Prayogo', role: 'R&B Asst. Manager', level: 'Asst Manager', shifts: {} },
  { name: 'Ota Setiawan', role: 'Asst EHK', level: 'Asst Manager', shifts: {} },
  { name: 'Dian Nurkhasanah', role: 'Sales Executive', level: 'Supervisor', shifts: {} },
  { name: 'Ayu', role: 'AR/IA', level: 'Supervisor', shifts: {} },
  { name: 'Fajar Kuncoro', role: 'Purchasing', level: 'Supervisor', shifts: {} },
  { name: 'Hendri D Prayogo', role: 'AP/GC', level: 'Supervisor', shifts: {} },
  { name: 'Septi Fira', role: 'Sales Executive', level: 'Supervisor', shifts: {} },
  { name: 'Faizin', role: 'ENG Supervisor', level: 'Supervisor', shifts: {} },
  { name: 'Guntur', role: 'HK Shift Leader', level: 'Supervisor', shifts: {} },
  { name: 'Hendri', role: 'FBP', level: 'Supervisor', shifts: {} },
  { name: 'Syahrul', role: 'FBP', level: 'Supervisor', shifts: {} }
];

function extractSpreadsheetId(input) {
  if (!input) return '';
  const match = input.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (match && match[1]) {
    return match[1];
  }
  return input.trim();
}

function extractGid(input) {
  if (!input) return null;
  const match = input.match(/gid=([0-9]+)/);
  if (match && match[1]) {
    return match[1];
  }
  return null;
}

function fetchUrl(url) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    const req = client.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      // Handle redirect
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetchUrl(res.headers.location).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`HTTP Status ${res.statusCode}: ${res.statusMessage}`));
      }
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.setTimeout(20000, () => {
      req.destroy();
      reject(new Error('Request timeout (20s)'));
    });
  });
}

function parseCsv(csvText) {
  const rows = [];
  let currentRow = [];
  let currentVal = '';
  let insideQuote = false;

  for (let i = 0; i < csvText.length; i++) {
    const char = csvText[i];
    const nextChar = csvText[i + 1];

    if (char === '"') {
      if (insideQuote && nextChar === '"') {
        currentVal += '"';
        i++;
      } else {
        insideQuote = !insideQuote;
      }
    } else if (char === ',' && !insideQuote) {
      currentRow.push(currentVal.trim());
      currentVal = '';
    } else if ((char === '\r' || char === '\n') && !insideQuote) {
      if (char === '\r' && nextChar === '\n') i++;
      currentRow.push(currentVal.trim());
      if (currentRow.some(c => c !== '')) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentVal = '';
    } else {
      currentVal += char;
    }
  }
  if (currentVal || currentRow.length > 0) {
    currentRow.push(currentVal.trim());
    if (currentRow.some(c => c !== '')) {
      rows.push(currentRow);
    }
  }
  return rows;
}


function enrichScheduleWithActiveMasters(scheduleData, existingSchedule = null) {
  if (!scheduleData || !Array.isArray(scheduleData.officers)) return scheduleData;
  const activeMasters = storage.getAllOfficers(true);
  if (!activeMasters || activeMasters.length === 0) return scheduleData;

  const officers = [...scheduleData.officers];
  const existingMap = new Map();
  officers.forEach((o, idx) => {
    existingMap.set((o.name || '').toLowerCase().trim(), idx);
  });

  // Map of shifts from existing schedule to preserve local shifts if officer not in Google Sheet CSV
  const prevShiftsMap = new Map();
  if (existingSchedule && Array.isArray(existingSchedule.officers)) {
    existingSchedule.officers.forEach(po => {
      if (po.shifts && Object.keys(po.shifts).length > 0) {
        prevShiftsMap.set((po.name || '').toLowerCase().trim(), po.shifts);
      }
    });
  }

  let modified = false;

  activeMasters.forEach(master => {
    const masterName = (master.name || '').toLowerCase().trim();
    if (existingMap.has(masterName)) {
      const idx = existingMap.get(masterName);
      if (officers[idx].role !== master.role || officers[idx].level !== master.level) {
        officers[idx].role = master.role;
        officers[idx].level = master.level || 'Supervisor';
        modified = true;
      }
    } else {
      const preservedShifts = prevShiftsMap.get(masterName) || {};
      officers.push({
        name: master.name,
        role: master.role,
        level: master.level || 'Supervisor',
        shifts: preservedShifts
      });
      existingMap.set(masterName, officers.length - 1);
      modified = true;
    }
  });

  if (modified) {
    scheduleData.officers = storage.sortOfficersByLevel(officers);
  }

  return scheduleData;
}

function isMod1And2(shift) {
  const norm = String(shift || '').replace(/\s+/g, ' ').trim().toUpperCase();
  return /^MOD\s*1\s*[&\/+]\s*2$/.test(norm) || /^MOD\s*1\s+DAN\s+2$/.test(norm);
}

function normalizeShiftValue(rawVal) {
  const norm = String(rawVal || '').replace(/\s+/g, ' ').trim().toUpperCase();
  if (!norm) return '';
  if (isMod1And2(norm)) return 'MOD 1 & 2';
  if (norm === 'MOD1' || norm === 'MOD 1') return 'MOD1';
  if (norm === 'MOD2' || norm === 'MOD 2') return 'MOD2';
  if (norm === 'MOD') return 'MOD';
  return '';
}

function isNonOfficerNoteRow(name, role) {
  const n = String(name || '').trim().toLowerCase();
  const r = String(role || '').trim();
  if (!n) return true;
  if (n.includes('total') || n.includes('count') || n.includes('jumlah')) return true;
  if (/^(for\s+back\s+office|for\s+operational|mod\s+weekday|mod\s+weekend|outing|catatan|keterangan|note\b)/i.test(n)) {
    return true;
  }
  if (r.length > 65) return true;
  return false;
}

function parseSpreadsheetRows(rows, sheetName = null) {
  sheetName = sheetName || getCurrentCalendarSheetName();
  let dateRowIndex = -1;
  let nameCol = 0;
  let roleCol = 1;
  let dateCols = {}; // { colIndex: dayNumber }

  for (let r = 0; r < Math.min(rows.length, 6); r++) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;
    let numMatches = 0;
    row.forEach((cell) => {
      const trimmed = String(cell ?? '').trim().replace(/^0+/, '');
      const num = parseInt(trimmed, 10);
      if (!isNaN(num) && num >= 1 && num <= 31 && String(num) === trimmed) {
        numMatches++;
      }
    });
    if (numMatches >= 10) {
      dateRowIndex = r;
      row.forEach((cell, idx) => {
        const trimmed = String(cell ?? '').trim().replace(/^0+/, '');
        const num = parseInt(trimmed, 10);
        if (!isNaN(num) && num >= 1 && num <= 31 && String(num) === trimmed) {
          dateCols[idx] = num;
        }
      });
      break;
    }
  }

  const officers = [];
  const masterMap = {};
  const allMasters = storage.getAllOfficers();
  allMasters.forEach(m => {
    masterMap[(m.name || '').toLowerCase().trim()] = m.level || 'Supervisor';
  });

  if (dateRowIndex !== -1) {
    for (let r = dateRowIndex + 1; r < rows.length; r++) {
      const row = rows[r];
      if (!Array.isArray(row) || row.length < 2) continue;
      const name = String(row[nameCol] ?? '').trim();
      const role = String(row[roleCol] ?? '').trim();

      if (isNonOfficerNoteRow(name, role)) {
        continue;
      }

      const shifts = {};
      Object.keys(dateCols).forEach(colIdx => {
        const day = dateCols[colIdx];
        const normalized = normalizeShiftValue(row[colIdx]);
        if (normalized) {
          shifts[day] = normalized;
        }
      });

      const isKnownMaster = Object.prototype.hasOwnProperty.call(masterMap, name.toLowerCase());
      if (Object.keys(shifts).length === 0 && !isKnownMaster) {
        continue;
      }

      officers.push({
        name,
        role,
        level: masterMap[name.toLowerCase()] || 'Supervisor',
        shifts
      });
    }
  }

  const finalOfficers = officers.length > 0 ? storage.sortOfficersByLevel(officers) : [];

  return {
    sheetName,
    officers: finalOfficers,
    lastUpdated: new Date().toISOString()
  };
}

function getLocalSchedulePath(sheetName) {
  const safeName = (sheetName || getCurrentCalendarSheetName()).replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(SCHEDULES_DIR, `${safeName}.json`);
}

function loadLocalMonthSchedule(sheetName) {
  const filePath = getLocalSchedulePath(sheetName);
  if (fs.existsSync(filePath)) {
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (e) {
      console.error('Error reading local schedule file:', e);
    }
  }
  return null;
}

function sendHttpsPost(url, payload) {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify(payload);
    const urlObj = new URL(url);

    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData)
      },
      timeout: 30000
    };

    const client = urlObj.protocol === 'https:' ? https : http;
    const req = client.request(options, (res) => {
      // Handle Google Apps Script 302 redirect
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetchUrl(res.headers.location).then(body => {
          let parsedBody = body;
          try { parsedBody = JSON.parse(body); } catch (e) {}
          resolve({ statusCode: 200, body: parsedBody });
        }).catch(reject);
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve({ statusCode: res.statusCode, body: JSON.parse(data) });
        } catch (e) {
          resolve({ statusCode: res.statusCode, body: data });
        }
      });
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Google Apps Script request timeout'));
    });

    req.write(postData);
    req.end();
  });
}

async function syncToGoogleAppsScript(sheetName, officers, options = {}) {
  const config = storage.getConfig();
  const scriptUrl = config.spreadsheet && config.spreadsheet.scriptWebhookUrl;

  if (!scriptUrl) {
    return { success: false, reason: 'Script Webhook URL belum diatur di Pengaturan.' };
  }

  const totalShifts = countScheduleShifts({ officers });
  if (totalShifts === 0 && !options.forceOverwrite) {
    console.warn(`[SYNC GUARD] Blocked syncToGoogleAppsScript for "${sheetName}": 0 shifts in payload.`);
    return { success: false, reason: 'Sinkronisasi dibatalkan demi keamanan: data shift kosong.' };
  }

  try {
    const payload = {
      action: 'save_schedule',
      sheetName,
      officers,
      forceOverwrite: Boolean(options.forceOverwrite),
      timestamp: new Date().toISOString()
    };
    const res = await sendHttpsPost(scriptUrl, payload);
    const body = res && res.body;
    const isOk = Boolean(body && typeof body === 'object' && body.status === 'success');
    const errText = isOk
      ? null
      : (body && typeof body === 'object' && body.message
          ? body.message
          : (typeof body === 'string' && body.trim() ? body.trim().slice(0, 200) : 'Google Apps Script gagal memproses permintaan.'));

    if (!isOk) {
      console.warn(`[SYNC] Google Apps Script returned non-success for "${sheetName}":`, errText);
    }
    return {
      success: isOk,
      response: body,
      error: errText
    };
  } catch (err) {
    console.error('Error syncing to Google Apps Script:', err);
    return { success: false, error: err.message };
  }
}

async function syncSwapToGoogleAppsScript(sheetName, cellUpdates, fallbackOfficers = null, swapLog = null) {
  const config = storage.getConfig();
  const scriptUrl = config.spreadsheet && config.spreadsheet.scriptWebhookUrl;

  if (!scriptUrl) {
    return { success: false, reason: 'Script Webhook URL belum diatur di Pengaturan.' };
  }

  if (!Array.isArray(cellUpdates) || cellUpdates.length === 0) {
    return { success: false, reason: 'Tidak ada perubahan sel untuk disinkronkan.' };
  }

  // Only include fallbackOfficers if it has a healthy number of shifts (anti-wipe guard for older Apps Script)
  const safeFallbackOfficers = (Array.isArray(fallbackOfficers) && countScheduleShifts({ officers: fallbackOfficers }) >= 10)
    ? fallbackOfficers
    : undefined;

  try {
    const payload = {
      action: 'swap_schedule',
      sheetName,
      cellUpdates,
      swapLog,
      officers: safeFallbackOfficers,
      timestamp: new Date().toISOString()
    };
    const res = await sendHttpsPost(scriptUrl, payload);
    const body = res && res.body;

    // If deployed Apps Script is v1 (returned "Unknown action" / ignored), safely fallback to save_schedule ONLY if safeFallbackOfficers is valid
    if (body && typeof body === 'object' && body.status === 'ignored' && safeFallbackOfficers) {
      console.warn('[SYNC] Deployed Apps Script does not support surgical swap_schedule yet; falling back to guarded save_schedule.');
      return await syncToGoogleAppsScript(sheetName, safeFallbackOfficers, { forceOverwrite: false });
    }

    const isOk = Boolean(body && typeof body === 'object' && body.status === 'success');
    const errText = isOk
      ? null
      : (body && typeof body === 'object' && body.message
          ? body.message
          : (typeof body === 'string' && body.trim() ? body.trim().slice(0, 200) : 'Google Apps Script belum diperbarui atau gagal memproses tukar jadwal.'));

    if (!isOk) {
      console.warn(`[SYNC SWAP] Google Apps Script warning for "${sheetName}":`, errText);
    }

    return {
      success: isOk,
      mode: (body && typeof body === 'object' && body.mode) || 'swap_schedule',
      response: body,
      error: errText
    };
  } catch (err) {
    console.error('Error syncing swap to Google Apps Script:', err);
    return { success: false, error: err.message };
  }
}

function saveLocalMonthSchedule(sheetName, data) {
  const filePath = getLocalSchedulePath(sheetName);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    const existing = loadLocalMonthSchedule(sheetName);
    const enriched = enrichScheduleWithActiveMasters(data, existing);
    fs.writeFileSync(tmpPath, JSON.stringify(enriched, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
    storage.saveCachedSchedule(enriched);
    return true;
  } catch (e) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
    console.error('Error saving local schedule file:', e);
    return false;
  }
}

function getCandidateSheetNames(targetSheet) {
  const candidates = new Set();
  candidates.add(targetSheet);

  const monthEnToId = {
    'January': 'Januari', 'February': 'Februari', 'March': 'Maret', 'April': 'April',
    'May': 'Mei', 'June': 'Juni', 'July': 'Juli', 'August': 'Agustus',
    'September': 'September', 'October': 'Oktober', 'November': 'November', 'December': 'Desember'
  };

  const monthIdToEn = {};
  Object.entries(monthEnToId).forEach(([en, id]) => { monthIdToEn[id] = en; });

  const parts = targetSheet.split(' ');
  if (parts.length >= 2) {
    const m = parts[0];
    const y = parts[1];
    if (monthEnToId[m]) {
      candidates.add(`${monthEnToId[m]} ${y}`);
      candidates.add(m);
      candidates.add(monthEnToId[m]);
    }
    if (monthIdToEn[m]) {
      candidates.add(`${monthIdToEn[m]} ${y}`);
      candidates.add(m);
      candidates.add(monthIdToEn[m]);
    }
  } else if (parts.length === 1) {
    const m = parts[0];
    if (monthEnToId[m]) candidates.add(monthEnToId[m]);
    if (monthIdToEn[m]) candidates.add(monthIdToEn[m]);
  }

  return Array.from(candidates);
}

function countScheduleShifts(schedule) {
  if (!schedule || !Array.isArray(schedule.officers)) return 0;
  let count = 0;
  schedule.officers.forEach(o => {
    if (o.shifts && typeof o.shifts === 'object') {
      count += Object.keys(o.shifts).length;
    }
  });
  return count;
}

function hasSavedSchedule(sheetName) {
  if (!sheetName) return false;
  const sched = storage.getCachedSchedule(sheetName) || loadLocalMonthSchedule(sheetName);
  if (!sched || !Array.isArray(sched.officers)) return false;
  return countScheduleShifts(sched) > 0;
}

function getSavedScheduleSheets() {
  const result = [];
  try {
    if (fs.existsSync(SCHEDULES_DIR)) {
      const files = fs.readdirSync(SCHEDULES_DIR);
      files.forEach(f => {
        if (f.endsWith('.json')) {
          try {
            const raw = fs.readFileSync(path.join(SCHEDULES_DIR, f), 'utf8');
            const data = JSON.parse(raw);
            if (data && data.sheetName && countScheduleShifts(data) > 0) {
              result.push(data.sheetName);
            }
          } catch (e) {}
        }
      });
    }
  } catch (err) {
    console.error('Error getting saved schedule sheets:', err);
  }
  return result;
}

function getCurrentCalendarSheetName() {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jakarta',
    month: 'long',
    year: 'numeric'
  });
  return formatter.format(new Date());
}

function getNextCalendarSheetName() {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() + 1);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jakarta',
    month: 'long',
    year: 'numeric'
  });
  return formatter.format(d);
}

function getSheetNameForDate(targetDate = new Date()) {
  try {
    const dObj = typeof targetDate === 'string'
      ? (targetDate.includes('T') || targetDate.length > 10 ? new Date(targetDate) : new Date(`${targetDate}T00:00:00`))
      : targetDate;
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jakarta',
      month: 'long',
      year: 'numeric'
    });
    return formatter.format(dObj);
  } catch (e) {
    return getCurrentCalendarSheetName();
  }
}

let cachedTabsMap = { id: null, tabs: {}, lastFetched: 0 };

async function getSpreadsheetTabsMap(spreadsheetId, force = false) {
  const now = Date.now();
  if (!force && cachedTabsMap.id === spreadsheetId && (now - cachedTabsMap.lastFetched) < 120000 && Object.keys(cachedTabsMap.tabs).length > 0) {
    return cachedTabsMap.tabs;
  }

  const map = {};
  try {
    const html = await fetchUrl(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/htmlview`);
    const regex = /items\.push\(\{name:\s*"([^"]+)",\s*pageUrl:[^}]+gid:\s*"([0-9]+)"/g;
    let m;
    while ((m = regex.exec(html)) !== null) {
      const name = m[1].trim();
      const gid = m[2].trim();
      map[name.toLowerCase()] = gid;
    }
    if (Object.keys(map).length > 0) {
      cachedTabsMap = { id: spreadsheetId, tabs: map, lastFetched: now };
    }
  } catch (e) {
    console.warn('Could not discover sheet tabs map from htmlview:', e.message);
  }
  return map;
}

function csvMatchesTargetSheet(csv, targetSheet) {
  if (!csv || !targetSheet) return true;
  const firstRows = csv.split('\n').slice(0, 5).join(' ').toLowerCase();
  const targetMonth = targetSheet.trim().toLowerCase().split(' ')[0];
  
  const allMonths = [
    'january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december',
    'januari', 'februari', 'maret', 'april', 'mei', 'juni',
    'juli', 'agustus', 'september', 'oktober', 'november', 'desember'
  ];

  const mentionsTarget = firstRows.includes(targetMonth);
  if (!mentionsTarget) {
    const mentionsOtherMonth = allMonths.some(m => m !== targetMonth && firstRows.includes(m));
    if (mentionsOtherMonth) {
      return false;
    }
  }
  return true;
}

async function fetchScheduleFromGoogle(sheetName = null, forceLive = false) {
  const config = storage.getConfig();
  const currentCalSheet = getCurrentCalendarSheetName();
  const targetSheet = sheetName || currentCalSheet;

  // 1. Check local cache (SQLite or local JSON file)
  const cachedSqlite = storage.getCachedSchedule(targetSheet);
  const localSaved = loadLocalMonthSchedule(targetSheet);
  const existingLocal = (cachedSqlite && countScheduleShifts(cachedSqlite) > 0)
    ? cachedSqlite
    : ((localSaved && countScheduleShifts(localSaved) > 0) ? localSaved : null);

  // If NOT forceLive and we already have a populated local schedule with shifts, return immediately
  if (!forceLive && existingLocal) {
    return {
      ...existingLocal,
      source: existingLocal.source || 'sqlite_db',
      sheetName: targetSheet
    };
  }

  // 2. Fetch live from Google Sheets if forceLive OR if local schedule has no shifts yet
  const rawInput = (config.spreadsheet && (config.spreadsheet.sheetUrl || config.spreadsheet.spreadsheetId)) || '';
  const spreadsheetId = extractSpreadsheetId(rawInput);
  const gid = extractGid(rawInput);
  let errorMsg = null;

  if (spreadsheetId) {
    const candidateNames = getCandidateSheetNames(targetSheet);
    const tabsMap = await getSpreadsheetTabsMap(spreadsheetId, forceLive);
    const urlsToTry = [];

    // 1. First priority: Exact GID matched from discovered spreadsheet tabs (100% reliable CSV export)
    for (const cName of candidateNames) {
      const matchedGid = tabsMap[cName.toLowerCase()];
      if (matchedGid) {
        urlsToTry.push(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?format=csv&gid=${matchedGid}`);
      }
    }

    // 2. Second priority: GID in user config URL if targetSheet matches activeSheetName
    if (gid && (!sheetName || targetSheet === config.spreadsheet?.activeSheetName)) {
      // Skipped blind gid fallback to avoid cross-month contamination
    }

    // 3. Fallback: GViz query URLs
    candidateNames.forEach(cName => {
      urlsToTry.push(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(cName)}`);
    });

    for (const url of urlsToTry) {
      try {
        const csv = await fetchUrl(url);
        if (csv && csv.length > 50 && !csv.includes('<!DOCTYPE html>') && csvMatchesTargetSheet(csv, targetSheet)) {
          const rows = parseCsv(csv);
          const parsed = parseSpreadsheetRows(rows, targetSheet);
          if (parsed && parsed.officers && parsed.officers.length > 0 && countScheduleShifts(parsed) > 0) {
            const incomingShiftCount = countScheduleShifts(parsed);
            const existingShiftCount = existingLocal ? countScheduleShifts(existingLocal) : 0;

            // ANTI-WIPE GUARD: Jangan timpa jadwal lokal yang lengkap jika Google Sheet tiba-tiba kosong/hampir kosong!
            if (existingShiftCount >= 15 && incomingShiftCount < Math.max(5, Math.floor(existingShiftCount * 0.35))) {
              console.warn(`[FETCH GUARD] Ignored suspicious Google Sheet drop for "${targetSheet}": local=${existingShiftCount} shifts, remote=${incomingShiftCount} shifts.`);
              return {
                ...existingLocal,
                sheetName: targetSheet,
                syncWarning: `Perlindungan Anti-Hapus aktif: Google Sheet hanya terbaca ${incomingShiftCount} shift (lokal memiliki ${existingShiftCount} shift). Data lokal tetap dipertahankan.`
              };
            }

            // ANTI-LAG GUARD: Jika baru saja ada tukar jadwal lokal (< 3 menit lalu) atau masih ada swap lokal yang belum tersinkron ke Google, jangan langsung ditimpa balik!
            const lastSwapMs = existingLocal && existingLocal.lastSwapAt ? Date.parse(existingLocal.lastSwapAt) : 0;
            if (lastSwapMs && (Date.now() - lastSwapMs) < 180000) {
              console.log(`[FETCH GUARD] Preserving recent local swap for "${targetSheet}" (swapped ${Math.round((Date.now() - lastSwapMs) / 1000)}s ago) against Google CSV cache lag.`);
              return {
                ...existingLocal,
                sheetName: targetSheet
              };
            }
            if (existingLocal && existingLocal.pendingGoogleSync && !forceLive) {
              return {
                ...existingLocal,
                sheetName: targetSheet,
                syncWarning: 'Terdapat perubahan jadwal lokal yang belum tersinkronisasi ke Google Sheet.'
              };
            }

            parsed.source = 'live_google_sheet';
            const enriched = enrichScheduleWithActiveMasters(parsed, existingLocal);
            saveLocalMonthSchedule(targetSheet, enriched);
            return enriched;
          }
        }
      } catch (err) {
        errorMsg = err.message;
      }
    }
  }

  // 2b. Fallback via Google Apps Script Webhook (get_schedule) — bypasses GViz mixed-type column drop & htmlview throttling
  const scriptUrl = config.spreadsheet && config.spreadsheet.scriptWebhookUrl;
  if (scriptUrl) {
    try {
      const candidateNames = getCandidateSheetNames(targetSheet);
      for (const cName of candidateNames) {
        const res = await sendHttpsPost(scriptUrl, { action: 'get_schedule', sheetName: cName });
        const body = res && res.body;
        if (body && typeof body === 'object' && body.status === 'success' && Array.isArray(body.data) && body.data.length > 3) {
          const parsed = parseSpreadsheetRows(body.data, targetSheet);
          if (parsed && parsed.officers && parsed.officers.length > 0 && countScheduleShifts(parsed) > 0) {
            const incomingShiftCount = countScheduleShifts(parsed);
            const existingShiftCount = existingLocal ? countScheduleShifts(existingLocal) : 0;
            if (existingShiftCount >= 15 && incomingShiftCount < Math.max(5, Math.floor(existingShiftCount * 0.35))) {
              return {
                ...existingLocal,
                sheetName: targetSheet,
                syncWarning: `Perlindungan Anti-Hapus aktif: Google Sheet hanya terbaca ${incomingShiftCount} shift (lokal memiliki ${existingShiftCount} shift).`
              };
            }
            const lastSwapMs = existingLocal && existingLocal.lastSwapAt ? Date.parse(existingLocal.lastSwapAt) : 0;
            if (lastSwapMs && (Date.now() - lastSwapMs) < 180000) {
              return { ...existingLocal, sheetName: targetSheet };
            }
            parsed.source = 'live_google_sheet';
            const enriched = enrichScheduleWithActiveMasters(parsed, existingLocal);
            saveLocalMonthSchedule(targetSheet, enriched);
            return enriched;
          }
        }
      }
    } catch (webhookErr) {
      errorMsg = errorMsg || webhookErr.message;
    }
  }

  // 3. Fallback: if Google Sheet fetch was not successful, use existing local or initialize
  if (existingLocal) {
    existingLocal.syncWarning = errorMsg ? `Google Sheet belum dapat dijangkau (${errorMsg}). Menggunakan data lokal.` : null;
    return existingLocal;
  }

  if (localSaved && localSaved.officers && localSaved.officers.length > 0) {
    return { ...localSaved, source: 'sqlite_db', sheetName: targetSheet };
  }

  const activeMasters = storage.getAllOfficers(true);
  if (activeMasters && activeMasters.length > 0) {
    const initialFromMasters = {
      sheetName: targetSheet,
      officers: storage.sortOfficersByLevel(activeMasters.map(o => ({
        name: o.name,
        role: o.role,
        level: o.level || 'Supervisor',
        shifts: {}
      }))),
      lastUpdated: new Date().toISOString(),
      source: 'sqlite_db'
    };
    saveLocalMonthSchedule(targetSheet, initialFromMasters);
    return initialFromMasters;
  }

  const seedData = {
    sheetName: targetSheet,
    officers: SEED_OFFICERS,
    lastUpdated: new Date().toISOString(),
    source: 'seed_initial'
  };
  saveLocalMonthSchedule(targetSheet, seedData);
  return seedData;
}

function generateSmartSchedule(officersList, monthName = null, year = null) {
  const now = new Date();
  if (!monthName) monthName = MONTH_NAMES[now.getMonth()];
  if (!year) year = now.getFullYear();
  const monthIdx = MONTH_NAMES.indexOf(monthName) !== -1 ? MONTH_NAMES.indexOf(monthName) : 9;
  const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();

  // 1. Determine Previous Month & Year to read previous duty spacing
  let prevMonthIdx = monthIdx - 1;
  let prevYear = year;
  if (prevMonthIdx < 0) {
    prevMonthIdx = 11;
    prevYear = year - 1;
  }
  const prevMonthName = MONTH_NAMES[prevMonthIdx];
  const prevSheetName = `${prevMonthName} ${prevYear}`;
  const prevDaysInMonth = new Date(prevYear, prevMonthIdx + 1, 0).getDate();

  // 2. Fetch previous month schedule (from cache / sqlite / disk)
  let prevSchedule = storage.getCachedSchedule(prevSheetName);
  if (!prevSchedule || !prevSchedule.officers || prevSchedule.officers.length === 0) {
    prevSchedule = loadLocalMonthSchedule(prevSheetName);
  }

  // Build map of last duty in previous month: { officerNameLower: relativeTimelineIndex }
  const prevDutyMap = {};
  if (prevSchedule && Array.isArray(prevSchedule.officers)) {
    prevSchedule.officers.forEach(po => {
      const nameKey = (po.name || '').toLowerCase().trim();
      let maxD = -1;
      if (po.shifts) {
        Object.keys(po.shifts).forEach(d => {
          const num = parseInt(d, 10);
          if (num > maxD) maxD = num;
        });
      }
      if (maxD > 0) {
        // relative timeline index (e.g. Day 31 in 31-day month = 0, Day 30 = -1, Day 10 = -21)
        prevDutyMap[nameKey] = maxD - prevDaysInMonth;
      }
    });
  }

  // Master level map
  const masterLevelMap = {};
  const allMasters = storage.getAllOfficers();
  allMasters.forEach(m => {
    masterLevelMap[(m.name || '').toLowerCase().trim()] = m.level || 'Supervisor';
  });

  // 3. Prepare base officers with hierarchy sorting
  const baseOfficers = (officersList && officersList.length > 0) ? officersList.map(o => ({
    name: o.name,
    role: o.role || 'Officer',
    level: masterLevelMap[(o.name || '').toLowerCase().trim()] || o.level || 'Supervisor',
    shifts: {}
  })) : allMasters.filter(m => m.isActive === 1 || m.isActive === true).map(o => ({
    name: o.name,
    role: o.role,
    level: o.level || 'Supervisor',
    shifts: {}
  }));

  const sortedBase = storage.sortOfficersByLevel(baseOfficers);

  // 4. Initialize scheduling state for each officer
  const schedulingState = sortedBase.map((o, idx) => {
    const nameKey = (o.name || '').toLowerCase().trim();
    // If found in prev month, use actual gap. Otherwise initialize based on hierarchy order
    const initialTimeline = prevDutyMap[nameKey] !== undefined ? prevDutyMap[nameKey] : (-100 - idx);
    const weight = storage.getLevelWeight ? storage.getLevelWeight(o.level) : 3;

    return {
      name: o.name,
      role: o.role,
      level: o.level || 'Supervisor',
      levelWeight: weight,
      lastTimeline: initialTimeline,
      shifts: {},
      totalCount: 0,
      weekendCount: 0,
      weekdayCount: 0
    };
  });

  // 5. Day-by-day Fair Spacing Assignment
  for (let d = 1; d <= daysInMonth; d++) {
    const dateObj = new Date(year, monthIdx, d);
    const dayOfWeek = dateObj.getDay();
    const isWeekend = (dayOfWeek === 0 || dayOfWeek === 6);

    // Shifts required today
    const requiredShifts = isWeekend ? ['MOD1', 'MOD2'] : ['MOD'];
    const assignedToday = new Set();

    for (const shiftName of requiredShifts) {
      // Filter candidates who haven't worked today and didn't work on consecutive previous day (d - 1)
      let candidates = schedulingState.filter(s => {
        if (assignedToday.has(s.name)) return false;
        if (s.lastTimeline === d - 1) return false; // Prevent back-to-back consecutive duty days
        return true;
      });

      // If all candidates worked yesterday (only in extreme cases with tiny team), relax constraint
      if (candidates.length === 0) {
        candidates = schedulingState.filter(s => !assignedToday.has(s.name));
      }

      // Sort candidates by fairness and rest distance (spacing)
      candidates.sort((a, b) => {
        // 1. Total shift count in current month (lowest count first -> equal workload)
        if (a.totalCount !== b.totalCount) {
          return a.totalCount - b.totalCount;
        }

        // 2. Rest gap since last duty (longest rest first -> fair spacing across month border)
        const gapA = d - a.lastTimeline;
        const gapB = d - b.lastTimeline;
        if (gapA !== gapB) {
          return gapB - gapA;
        }

        // 3. Shift type balance (Weekend vs Weekday balance)
        if (isWeekend && a.weekendCount !== b.weekendCount) {
          return a.weekendCount - b.weekendCount;
        }
        if (!isWeekend && a.weekdayCount !== b.weekdayCount) {
          return a.weekdayCount - b.weekdayCount;
        }

        // 4. Hierarchy level weight (Manager -> Asst Manager -> Supervisor)
        if (a.levelWeight !== b.levelWeight) {
          return a.levelWeight - b.levelWeight;
        }

        return a.name.localeCompare(b.name);
      });

      const chosen = candidates[0];
      if (chosen) {
        chosen.shifts[d] = shiftName;
        chosen.lastTimeline = d;
        chosen.totalCount++;
        if (isWeekend) chosen.weekendCount++; else chosen.weekdayCount++;
        assignedToday.add(chosen.name);
      }
    }
  }

  // 6. Map back to clean officer objects sorted by level
  const finalOfficers = sortedBase.map(b => {
    const found = schedulingState.find(s => s.name.toLowerCase() === b.name.toLowerCase());
    return {
      name: b.name,
      role: b.role,
      level: b.level || 'Supervisor',
      shifts: found ? found.shifts : {}
    };
  });

  return {
    sheetName: `${monthName} ${year}`,
    officers: storage.sortOfficersByLevel(finalOfficers),
    lastUpdated: new Date().toISOString(),
    source: 'app_database'
  };
}

function exportScheduleToCsv(scheduleData) {
  const officers = scheduleData.officers || [];
  let csv = `Schedule MOD ${scheduleData.sheetName || getCurrentCalendarSheetName()}\n`;

  let row1 = ['Name', 'Role'];
  let row2 = ['Day', 'Position'];

  for (let d = 1; d <= 31; d++) {
    row1.push(`Day`);
    row2.push(String(d).padStart(2, '0'));
  }
  row2.push('Count');

  csv += row1.join(',') + '\n';
  csv += row2.join(',') + '\n';

  officers.forEach(o => {
    let row = [`"${o.name}"`, `"${o.role}"`];
    let count = 0;
    for (let d = 1; d <= 31; d++) {
      const s = (o.shifts && o.shifts[d]) || '';
      if (s) count++;
      row.push(s);
    }
    row.push(count);
    csv += row.join(',') + '\n';
  });

  return csv;
}

function getDutyForDate(scheduleData, targetDate = new Date()) {
  let day, dayOfWeek, monthIdx, year;

  if (typeof targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(targetDate.trim())) {
    const [y, m, d] = targetDate.trim().split('-').map(Number);
    year = y;
    monthIdx = m - 1;
    day = d;
    dayOfWeek = new Date(Date.UTC(year, monthIdx, day)).getUTCDay();
  } else {
    const dObj = typeof targetDate === 'string' ? new Date(targetDate) : targetDate;
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric'
    });
    const parts = formatter.formatToParts(dObj);
    const map = {};
    parts.forEach(p => map[p.type] = p.value);
    day = parseInt(map.day, 10);
    monthIdx = parseInt(map.month, 10) - 1;
    year = parseInt(map.year, 10);
    dayOfWeek = new Date(Date.UTC(year, monthIdx, day)).getUTCDay();
  }

  const hari = HARI_INDONESIA[dayOfWeek] || 'Hari';
  const bulan = BULAN_INDONESIA[monthIdx] || 'Bulan';

  const duty = {
    date: `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    day,
    hari,
    bulan,
    tahun: year,
    MOD1: [],
    MOD2: [],
    MOD12: [],
    MOD: [],
    all: []
  };

  const officers = (scheduleData && scheduleData.officers) || [];

  officers.forEach(officer => {
    const rawShift = officer.shifts ? officer.shifts[day] : null;
    const shift = normalizeShiftValue(rawShift) || (rawShift ? String(rawShift).trim().toUpperCase() : '');
    if (shift && officer.name && officer.name.trim() !== '') {
      const officerInfo = {
        name: officer.name.trim(),
        role: (officer.role || '').trim(),
        shift
      };

      if (isMod1And2(shift)) {
        duty.MOD1.push(officerInfo);
        duty.MOD2.push(officerInfo);
        duty.MOD12.push(officerInfo);
      } else if (shift === 'MOD1') {
        duty.MOD1.push(officerInfo);
      } else if (shift === 'MOD2') {
        duty.MOD2.push(officerInfo);
      } else if (shift === 'MOD') {
        duty.MOD.push(officerInfo);
      } else {
        duty.MOD.push(officerInfo);
      }
      duty.all.push(officerInfo);
    }
  });

  return duty;
}

async function testSheetConnection({ sheetUrl, scriptWebhookUrl, sheetName = null }) {
  if (!sheetName) sheetName = getCurrentCalendarSheetName();
  const targetSheet = sheetName;
  const urlToUse = sheetUrl || (storage.getConfig().spreadsheet && storage.getConfig().spreadsheet.sheetUrl) || '';
  const spreadsheetId = extractSpreadsheetId(urlToUse);
  const gid = extractGid(urlToUse);

  if (!spreadsheetId && !scriptWebhookUrl) {
    return {
      success: false,
      connected: false,
      error: 'URL Spreadsheet atau Webhook belum dimasukkan.'
    };
  }

  // 1. Test Direct CSV Fetch from GDrive
  if (spreadsheetId) {
    const urlsToTry = [];
    if (gid) {
      // Skipped blind gid fallback to avoid cross-month contamination
    }
    urlsToTry.push(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheetName)}`);

    for (const url of urlsToTry) {
      try {
        const csv = await fetchUrl(url);
        if (csv && csv.length > 50 && !csv.includes('<!DOCTYPE html>') && csvMatchesTargetSheet(csv, targetSheet)) {
          const rows = parseCsv(csv);
          const parsed = parseSpreadsheetRows(rows, sheetName);
          const parsedShifts = countScheduleShifts(parsed);
          const existingLocal = storage.getCachedSchedule(sheetName) || loadLocalMonthSchedule(sheetName);
          const existingShifts = countScheduleShifts(existingLocal);
          // Hanya simpan jika lokal belum punya shift & remote valid (jangan pernah menimpa jadwal lokal saat sekadar tes koneksi!)
          if (parsedShifts > 0 && existingShifts === 0) {
            parsed.source = 'live_google_sheet';
            saveLocalMonthSchedule(sheetName, parsed);
          }
          return {
            success: true,
            connected: true,
            method: 'Direct Google Drive Link',
            sheetName,
            spreadsheetId,
            officersCount: parsed.officers.length,
            shiftsCount: parsedShifts,
            message: `Koneksi Google Sheets Berhasil! Terbaca ${parsed.officers.length} petugas MOD (${parsedShifts} shift).`
          };
        }
      } catch (err) {}
    }
  }

  // 2. Test Google Apps Script Webhook (for Private Sheets)
  const webhook = scriptWebhookUrl || (storage.getConfig().spreadsheet && storage.getConfig().spreadsheet.scriptWebhookUrl);
  if (webhook) {
    try {
      const res = await sendHttpsPost(webhook, { action: 'ping', sheetName });
      if (res && (res.statusCode === 200 || res.statusCode === 302)) {
        return {
          success: true,
          connected: true,
          method: 'Google Apps Script Webhook (Spreadsheet Privat)',
          sheetName,
          officersCount: 0,
          message: 'Koneksi ke Webhook Apps Script Berhasil!'
        };
      }
    } catch (e) {
      console.warn('Webhook test failed:', e.message);
    }
  }

  return {
    success: false,
    connected: false,
    error: 'Google Sheet saat ini berstatus Dibatasi (Restricted). Agar web dapat membaca data tanpa error 404, ubah Akses Umum di menu Bagikan menjadi "Siapa saja yang memiliki link" (Anyone with the link), atau pasang Google Apps Script Webhook (Opsi B).',
    spreadsheetId,
    sheetName
  };
}

const swapQueueBySheet = new Map();

function withSheetSwapLock(sheetName, fn) {
  const key = String(sheetName || 'default').trim().toLowerCase();
  const prev = swapQueueBySheet.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => fn());
  swapQueueBySheet.set(key, next);
  const cleanup = () => {
    if (swapQueueBySheet.get(key) === next) {
      swapQueueBySheet.delete(key);
    }
  };
  next.then(cleanup, cleanup);
  return next;
}

async function applyScheduleChangeRequest(params) {
  const targetSheetName = params && params.sheetName ? params.sheetName : getCurrentCalendarSheetName();
  return withSheetSwapLock(targetSheetName, () => applyScheduleChangeRequestLocked({
    ...params,
    sheetName: targetSheetName
  }));
}

function toAtomicShifts(val) {
  const norm = normalizeShiftValue(val);
  if (!norm) return [];
  if (isMod1And2(norm)) return ['MOD1', 'MOD2'];
  return [norm];
}

function fromAtomicShifts(arr, officerName = '', day = '') {
  if (!arr || arr.length === 0) return '';
  if (arr.length === 1) return arr[0];
  if (arr.length === 2) {
    const has1 = arr.includes('MOD1');
    const has2 = arr.includes('MOD2');
    if (has1 && has2) return 'MOD 1 & 2';
  }
  throw new Error(`Bentrok jadwal pada ${officerName || 'petugas'} tanggal ${day}: tidak bisa menggabungkan shift (${arr.join(' + ')}).`);
}

function countAtomicScheduleShifts(schedule) {
  if (!schedule || !Array.isArray(schedule.officers)) return 0;
  let total = 0;
  schedule.officers.forEach(o => {
    if (o.shifts && typeof o.shifts === 'object') {
      Object.values(o.shifts).forEach(v => {
        total += toAtomicShifts(v).length;
      });
    }
  });
  return total;
}

async function applyScheduleChangeRequestLocked({
  sheetName = null,
  applicant,
  applicantDate,
  applicantShift = 'MOD',
  applicantDate2 = null,
  applicantShift2 = null,
  target,
  targetDate,
  targetShift = 'MOD',
  targetDate2 = null,
  targetShift2 = null,
  reason = 'Tukar jadwal MOD',
  signatures = {},
  submittedBy = 'Paperless Digital Approval'
}) {
  if (!sheetName) sheetName = getCurrentCalendarSheetName();
  const targetSheet = sheetName;
  if (!signatures || !signatures.p1 || !signatures.p2 || !signatures.hrm || !signatures.gm) {
    throw new Error('Semua 4 tanda tangan digital (Pihak 1, Pihak 2, HRM, dan GM) wajib dibubuhkan secara lengkap.');
  }

  if (!applicant || !target) {
    throw new Error('Nama petugas pemohon dan petugas pengganti wajib dipilih.');
  }

  if (applicant.trim().toLowerCase() === target.trim().toLowerCase()) {
    throw new Error('Petugas pemohon dan petugas pengganti tidak boleh orang yang sama.');
  }

  const monthNamesEn = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const sheetParts = String(targetSheet || '').trim().split(/\s+/);
  const expectedMonthNum = sheetParts.length >= 2 ? (monthNamesEn.indexOf(sheetParts[0]) + 1) : 0;
  const expectedYearNum = sheetParts.length >= 2 ? parseInt(sheetParts[1], 10) : 0;

  const parseDay = (d, label = 'Tanggal') => {
    if (typeof d === 'number') return d;
    if (!d) return 0;
    if (typeof d === 'string' && d.includes('-')) {
      const parts = d.trim().split('-');
      const yr = parseInt(parts[0], 10);
      const mo = parseInt(parts[1], 10);
      const dy = parseInt(parts[2], 10);
      if (expectedYearNum && expectedMonthNum && (yr !== expectedYearNum || mo !== expectedMonthNum)) {
        throw new Error(`${label} (${d}) tidak sesuai dengan periode jadwal ${targetSheet}. Silakan pilih tanggal resmi dari jadwal bulan aktif.`);
      }
      return dy;
    }
    return parseInt(d, 10);
  };

  const dayFrom = parseDay(applicantDate, 'Tanggal shift asal');
  const dayFrom2 = applicantDate2 ? parseDay(applicantDate2, 'Tanggal shift asal ke-2') : 0;
  const dayTo = parseDay(targetDate || applicantDate, 'Tanggal shift pengganti');
  const dayTo2 = targetDate2 ? parseDay(targetDate2, 'Tanggal shift pengganti ke-2') : 0;

  if (!dayFrom || dayFrom < 1 || dayFrom > 31) {
    throw new Error('Tanggal shift asal tidak valid.');
  }
  if (!dayTo || dayTo < 1 || dayTo > 31) {
    throw new Error('Tanggal shift pengganti tidak valid.');
  }
  if (dayFrom2 && (dayFrom2 < 1 || dayFrom2 > 31 || dayFrom2 === dayFrom)) {
    throw new Error('Tanggal shift asal ke-2 tidak valid atau sama dengan tanggal pertama.');
  }
  if (dayTo2 && (dayTo2 < 1 || dayTo2 > 31 || dayTo2 === dayTo)) {
    throw new Error('Tanggal shift pengganti ke-2 tidak valid atau sama dengan tanggal pertama.');
  }

  // Load freshest valid schedule (check local first, then live Google Sheet with anti-wipe guard)
  const localBefore = storage.getCachedSchedule(sheetName) || loadLocalMonthSchedule(sheetName);
  const localShiftCount = countScheduleShifts(localBefore);

  let schedule = null;
  try {
    const liveSchedule = await fetchScheduleFromGoogle(sheetName, true);
    if (liveSchedule && countScheduleShifts(liveSchedule) >= Math.max(5, Math.floor(localShiftCount * 0.5))) {
      schedule = liveSchedule;
    }
  } catch (e) {
    console.warn('[SWAP] Live fetch failed, using local schedule:', e.message);
  }

  if (!schedule || countScheduleShifts(schedule) === 0) {
    schedule = localBefore;
  }

  const atomicBeforeSwap = countAtomicScheduleShifts(schedule);
  if (!schedule || !Array.isArray(schedule.officers) || atomicBeforeSwap < 2) {
    throw new Error(`Data jadwal untuk "${sheetName}" belum tersedia atau kosong (${atomicBeforeSwap} shift). Penukaran dibatalkan demi mencegah kerusakan data di Web & Google Sheet.`);
  }

  // Deep clone officers so we don't mutate cached references until validated
  const officers = schedule.officers.map(o => ({
    ...o,
    shifts: { ...(o.shifts || {}) }
  }));

  const normName = (n) => String(n || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const officerApplicant = officers.find(o => normName(o.name) === normName(applicant));
  const officerTarget = officers.find(o => normName(o.name) === normName(target));

  if (!officerApplicant) {
    throw new Error(`Petugas pemohon "${applicant}" tidak ditemukan dalam jadwal ${sheetName}.`);
  }
  if (!officerTarget) {
    throw new Error(`Petugas pengganti "${target}" tidak ditemukan dalam jadwal ${sheetName}.`);
  }

  // Resolve requested atomic shifts to move from each side (supports full MOD 1 & 2, split MOD1/MOD2, and 2-date swaps!)
  const resolveSideItem = (officer, day, requestedShift, sideLabel) => {
    const actualCell = officer.shifts[day];
    const actualAtoms = toAtomicShifts(actualCell);
    if (actualAtoms.length === 0) {
      throw new Error(`Jadwal ${officer.name} (${sideLabel}) pada tanggal ${day} tidak ditemukan atau sudah berubah. Silakan muat ulang (refresh) halaman jadwal terlebih dahulu.`);
    }
    const reqNorm = normalizeShiftValue(requestedShift);
    let moveAtoms = actualAtoms;
    // Allow splitting MOD 1 & 2 if user specifically requested only MOD1 or only MOD2
    if (actualAtoms.length === 2 && (reqNorm === 'MOD1' || reqNorm === 'MOD2') && actualAtoms.includes(reqNorm)) {
      moveAtoms = [reqNorm];
    }
    return {
      day,
      moveAtoms,
      resolvedShift: fromAtomicShifts(moveAtoms, officer.name, day)
    };
  };

  const p1Items = [resolveSideItem(officerApplicant, dayFrom, applicantShift, 'Pemohon')];
  if (dayFrom2) {
    p1Items.push(resolveSideItem(officerApplicant, dayFrom2, applicantShift2, 'Pemohon ke-2'));
  }

  const p2Items = [resolveSideItem(officerTarget, dayTo, targetShift, 'Pengganti')];
  if (dayTo2) {
    p2Items.push(resolveSideItem(officerTarget, dayTo2, targetShift2, 'Pengganti ke-2'));
  }

  const touchedCells = new Map(); // key: "officerKey|day" -> { officer, day }
  const markTouched = (officer, day) => {
    touchedCells.set(`${normName(officer.name)}|${day}`, { officer, day });
  };

  // Phase 1: Remove moved atomic shifts from both sides first (so same-day swaps & cross-swaps never collide with themselves)
  const removeAtoms = (officer, item) => {
    const cur = [...toAtomicShifts(officer.shifts[item.day])];
    for (const atom of item.moveAtoms) {
      const idx = cur.indexOf(atom);
      if (idx === -1) {
        throw new Error(`Shift ${atom} milik ${officer.name} pada tanggal ${item.day} tidak ditemukan.`);
      }
      cur.splice(idx, 1);
    }
    const remaining = fromAtomicShifts(cur, officer.name, item.day);
    if (remaining) {
      officer.shifts[item.day] = remaining;
    } else {
      delete officer.shifts[item.day];
    }
    markTouched(officer, item.day);
  };

  p1Items.forEach(item => removeAtoms(officerApplicant, item));
  p2Items.forEach(item => removeAtoms(officerTarget, item));

  // Phase 2: Add incoming atomic shifts to the opposite side (auto-merges MOD1 + MOD2 -> MOD 1 & 2, blocks invalid collisions!)
  const addAtoms = (officer, item) => {
    const cur = [...toAtomicShifts(officer.shifts[item.day])];
    const combined = cur.concat(item.moveAtoms);
    const merged = fromAtomicShifts(combined, officer.name, item.day);
    officer.shifts[item.day] = merged;
    markTouched(officer, item.day);
  };

  p1Items.forEach(item => addAtoms(officerTarget, item));
  p2Items.forEach(item => addAtoms(officerApplicant, item));

  // Build exact minimal surgical cellUpdates (2 to 6 cells)
  const cellUpdates = [];
  for (const { officer, day } of touchedCells.values()) {
    cellUpdates.push({
      officerName: officer.name,
      day,
      shift: officer.shifts[day] || ''
    });
  }

  const updatedSchedule = {
    ...schedule,
    sheetName,
    officers,
    lastUpdated: new Date().toISOString(),
    lastSwapAt: new Date().toISOString(),
    source: 'app_database'
  };

  // Sanity check: total atomic shift count across the entire month MUST remain 100% identical!
  const atomicAfterSwap = countAtomicScheduleShifts(updatedSchedule);
  if (atomicAfterSwap !== atomicBeforeSwap) {
    throw new Error(`Validasi keamanan gagal: total bobot shift berubah (${atomicBeforeSwap} -> ${atomicAfterSwap}). Penukaran dibatalkan demi menjaga keutuhan jadwal.`);
  }

  const swapId = `CHG-${Date.now()}`;
  const swapTimestamp = new Date().toISOString();
  const swapLogPayload = {
    id: swapId,
    sheetName,
    applicant: officerApplicant.name,
    applicantDate,
    applicantDay: dayFrom,
    applicantShift: p1Items[0].resolvedShift,
    applicantDate2: dayFrom2 ? applicantDate2 : null,
    applicantDay2: dayFrom2 || null,
    applicantShift2: p1Items[1] ? p1Items[1].resolvedShift : null,
    target: officerTarget.name,
    targetDate: targetDate || applicantDate,
    targetDay: dayTo,
    targetShift: p2Items[0].resolvedShift,
    targetDate2: dayTo2 ? targetDate2 : null,
    targetDay2: dayTo2 || null,
    targetShift2: p2Items[1] ? p2Items[1].resolvedShift : null,
    reason,
    signatures: {
      p1: signatures.p1,
      p2: signatures.p2,
      hrm: signatures.hrm,
      gm: signatures.gm
    },
    submittedBy,
    timestamp: swapTimestamp,
    status: 'APPROVED_AND_SYNCED'
  };

  // Surgical sync to Google Sheets (+ auto append to "Riwayat Tukar Jadwal" table!) with 1x automatic retry
  let syncResult = null;
  try {
    syncResult = await syncSwapToGoogleAppsScript(sheetName, cellUpdates, officers, swapLogPayload);
    if (!syncResult || !syncResult.success) {
      await new Promise(r => setTimeout(r, 1500));
      syncResult = await syncSwapToGoogleAppsScript(sheetName, cellUpdates, officers, swapLogPayload);
    }
  } catch (e) {
    console.warn('Sync swap to Google Apps Script warning:', e.message);
    syncResult = { success: false, error: e.message };
  }

  updatedSchedule.pendingGoogleSync = !(syncResult && syncResult.success);
  saveLocalMonthSchedule(sheetName, updatedSchedule);

  const swapRecord = {
    ...swapLogPayload,
    googleSync: Boolean(syncResult && syncResult.success),
    googleSyncDetail: syncResult ? (syncResult.error || syncResult.mode || 'ok') : 'skipped'
  };

  storage.saveScheduleSwap(swapRecord);
  storage.addLog({
    type: 'SWAP',
    shift: 'ALL',
    status: 'SUCCESS',
    target: sheetName,
    message: `Perubahan jadwal MOD #${swapRecord.id} (${officerApplicant.name} Tgl ${dayFrom} ⇄ ${officerTarget.name} Tgl ${dayTo || dayFrom}) disetujui 4 Pihak.`
  });

  const gSynced = Boolean(syncResult && syncResult.success);
  const msg = gSynced
    ? `Perubahan jadwal #${swapRecord.id} berhasil disetujui (4 Pihak) dan langsung diperbarui di Web & Google Drive!`
    : `Perubahan jadwal #${swapRecord.id} tersimpan di Web, tetapi gagal sinkron ke Google Sheet (${(syncResult && (syncResult.error || syncResult.reason)) || 'Periksa Apps Script Webhook'}).`;

  return {
    success: true,
    googleSynced: gSynced,
    message: msg,
    swapRecord,
    schedule: updatedSchedule,
    googleSync: syncResult
  };
}

async function fetchSwapsFromGoogleAppsScript() {
  const config = storage.getConfig();
  const scriptUrl = config.spreadsheet && config.spreadsheet.scriptWebhookUrl;
  if (!scriptUrl) return [];

  try {
    const res = await sendHttpsPost(scriptUrl, { action: 'get_swaps' });
    const body = res && res.body;
    if (body && typeof body === 'object' && body.status === 'success' && Array.isArray(body.swaps)) {
      return body.swaps;
    }
  } catch (e) {
    console.warn('Could not fetch swaps from Google Sheets:', e.message);
  }
  return [];
}

module.exports = {
  fetchScheduleFromGoogle,
  fetchSwapsFromGoogleAppsScript,
  saveLocalMonthSchedule,
  loadLocalMonthSchedule,
  generateSmartSchedule,
  exportScheduleToCsv,
  syncToGoogleAppsScript,
  syncSwapToGoogleAppsScript,
  getDutyForDate,
  testSheetConnection,
  extractSpreadsheetId,
  extractGid,
  applyScheduleChangeRequest,
  hasSavedSchedule,
  getSavedScheduleSheets,
  getCurrentCalendarSheetName,
  getNextCalendarSheetName,
  getSheetNameForDate,
  countScheduleShifts,
  isMod1And2,
  normalizeShiftValue,
  toAtomicShifts,
  fromAtomicShifts,
  countAtomicScheduleShifts,
  MONTH_NAMES,
  HARI_INDONESIA,
  BULAN_INDONESIA,
  SEED_OFFICERS
};
