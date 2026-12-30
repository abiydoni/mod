const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const SCHEDULES_DIR = path.join(DATA_DIR, 'schedules');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(SCHEDULES_DIR)) {
  fs.mkdirSync(SCHEDULES_DIR, { recursive: true });
}

const CONFIG_FILE = path.join(__dirname, '..', 'config.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const OFFICERS_FILE = path.join(DATA_DIR, 'officers.json');
const LOGS_FILE = path.join(DATA_DIR, 'logs.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SWAPS_FILE = path.join(DATA_DIR, 'schedule_swaps.json');
const DISPATCH_HISTORY_FILE = path.join(DATA_DIR, 'dispatch_history.json');
const LOCKS_DIR = path.join(DATA_DIR, 'locks');

if (!fs.existsSync(LOCKS_DIR)) {
  fs.mkdirSync(LOCKS_DIR, { recursive: true });
}

// In-Memory Cache for ultra-fast (sub-millisecond) response
let cachedConfig = null;
let cachedOfficers = null;
let cachedLogs = null;
let cachedUsers = null;
let cachedSwaps = null;

// Multi-Worker Passenger Dispatch Lock & Master Process Election
function getSlotFilePath(shiftKey, dateStr) {
  const safeDate = dateStr.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeShift = shiftKey.replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(LOCKS_DIR, `dispatch_${safeDate}_${safeShift}.json`);
}

function claimShiftDispatchSlot(shiftKey, dateStr) {
  const slotFile = getSlotFilePath(shiftKey, dateStr);
  try {
    if (fs.existsSync(slotFile)) {
      try {
        const raw = fs.readFileSync(slotFile, 'utf8');
        const info = JSON.parse(raw);
        if (info.status === 'COMPLETED') {
          return { acquired: false, reason: 'ALREADY_COMPLETED', info };
        }
        if (info.status === 'SKIPPED') {
          return { acquired: false, reason: 'ALREADY_SKIPPED', info };
        }
        if (info.status === 'IN_PROGRESS') {
          const age = Date.now() - (info.timestamp || 0);
          // If in progress and less than 5 minutes, another process is currently sending
          if (age < 300000) {
            return { acquired: false, reason: 'IN_PROGRESS', info };
          }
          // Process probably died/crashed mid-send (>5 min ago), remove stale lock
          try { fs.unlinkSync(slotFile); } catch (e) {}
        }
      } catch (parseErr) {
        // Corrupted file, try to unlink
        try { fs.unlinkSync(slotFile); } catch (e) {}
      }
    }

    // Atomic file creation with 'wx' flag
    const fd = fs.openSync(slotFile, 'wx');
    const claimData = JSON.stringify({
      status: 'IN_PROGRESS',
      shiftKey,
      date: dateStr,
      pid: process.pid,
      timestamp: Date.now(),
      startedAt: new Date().toISOString(),
      timeWib: new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })
    }, null, 2);
    fs.writeSync(fd, claimData);
    fs.closeSync(fd);
    return { acquired: true };
  } catch (err) {
    // EEXIST means another process claimed the slot at the exact same millisecond
    return { acquired: false, reason: 'CONCURRENT_CLAIM', error: err.message };
  }
}

function completeShiftDispatchSlot(shiftKey, dateStr, result) {
  const slotFile = getSlotFilePath(shiftKey, dateStr);
  const completedData = {
    status: 'COMPLETED',
    shiftKey,
    date: dateStr,
    pid: process.pid,
    timestamp: Date.now(),
    completedAt: new Date().toISOString(),
    timeWib: new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }),
    success: !!(result && (result.success || result.statusCode === 200 || result.status === 'SUCCESS')),
    result: result?.response || result?.result || null
  };
  try {
    fs.writeFileSync(slotFile, JSON.stringify(completedData, null, 2), 'utf8');
  } catch (err) {
    console.error(`Error completing dispatch slot for ${shiftKey}:`, err);
  }
  // Also persist to consolidated dispatch history
  recordShiftDispatch(shiftKey, dateStr, result);
}

function failShiftDispatchSlot(shiftKey, dateStr, reason = 'FAILED') {
  const slotFile = getSlotFilePath(shiftKey, dateStr);
  const data = {
    status: reason.includes('NO_OFFICERS') ? 'SKIPPED' : 'FAILED',
    shiftKey,
    date: dateStr,
    pid: process.pid,
    timestamp: Date.now(),
    timeWib: new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }),
    reason
  };
  try {
    fs.writeFileSync(slotFile, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {}
}

// Master Scheduler Process Election
function getSchedulerMasterStatus() {
  const masterFile = path.join(LOCKS_DIR, 'scheduler_master.json');
  try {
    if (fs.existsSync(masterFile)) {
      const data = JSON.parse(fs.readFileSync(masterFile, 'utf8'));
      const age = Date.now() - (data.timestamp || 0);
      // Master lease valid for 45 seconds
      if (age < 45000) {
        return {
          isMaster: data.pid === process.pid,
          masterPid: data.pid,
          isAlive: true,
          ageMs: age
        };
      }
    }
  } catch (e) {}
  return { isMaster: false, masterPid: null, isAlive: false, ageMs: 0 };
}

function tryElectMasterScheduler() {
  const masterFile = path.join(LOCKS_DIR, 'scheduler_master.json');
  try {
    const status = getSchedulerMasterStatus();
    if (status.isAlive && !status.isMaster) {
      // Active master is another process
      return false;
    }
    // Claim or renew master lease
    fs.writeFileSync(masterFile, JSON.stringify({
      pid: process.pid,
      timestamp: Date.now(),
      lastHeartbeat: new Date().toISOString()
    }), 'utf8');
    return true;
  } catch (e) {
    return false;
  }
}

function releaseMasterScheduler() {
  const masterFile = path.join(LOCKS_DIR, 'scheduler_master.json');
  try {
    if (fs.existsSync(masterFile)) {
      const data = JSON.parse(fs.readFileSync(masterFile, 'utf8'));
      if (data.pid === process.pid) {
        fs.unlinkSync(masterFile);
      }
    }
  } catch (e) {}
}

// Backward compatibility legacy locks
function acquireDispatchLock(lockKey, ttlMs = 60000) {
  const parts = lockKey.split('_');
  const dateStr = parts[0];
  const shiftKey = parts.slice(1).join('_');
  const claim = claimShiftDispatchSlot(shiftKey, dateStr);
  return claim.acquired;
}

function releaseDispatchLock(lockKey) {
  // Deliberately empty: Daily dispatch locks MUST NOT be released after completion!
  // Completed slots remain permanently on disk for that day so duplicate sending is impossible.
}

function getDispatchHistory() {
  try {
    if (fs.existsSync(DISPATCH_HISTORY_FILE)) {
      return JSON.parse(fs.readFileSync(DISPATCH_HISTORY_FILE, 'utf8'));
    }
  } catch (e) {}
  return {};
}

function isShiftDispatchedToday(shiftKey, dateStr) {
  // Check primary atomic slot file first
  const slotFile = getSlotFilePath(shiftKey, dateStr);
  try {
    if (fs.existsSync(slotFile)) {
      const info = JSON.parse(fs.readFileSync(slotFile, 'utf8'));
      if (info.status === 'COMPLETED') return true;
      if (info.status === 'SKIPPED') return true;
      if (info.status === 'IN_PROGRESS' && (Date.now() - (info.timestamp || 0) < 300000)) return true;
    }
  } catch (e) {}

  // Check consolidated history
  const history = getDispatchHistory();
  const key = `${dateStr}_${shiftKey}`;
  return !!(history[key] && history[key].success);
}

function recordShiftDispatch(shiftKey, dateStr, result) {
  const history = getDispatchHistory();
  const key = `${dateStr}_${shiftKey}`;
  history[key] = {
    timestamp: new Date().toISOString(),
    timeWib: new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }),
    shiftKey,
    date: dateStr,
    success: !!(result && (result.success || result.statusCode === 200 || result.status === 'SUCCESS')),
    pid: process.pid
  };
  try {
    fs.writeFileSync(DISPATCH_HISTORY_FILE, JSON.stringify(history, null, 2), 'utf8');
  } catch (e) {
    console.error('Error writing dispatch_history.json:', e);
  }
}

// Password Hashing using PBKDF2 (Native Node.js crypto, zero dependencies)
function hashPassword(password, salt = null) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, s, 1000, 64, 'sha512').toString('hex');
  return { hash: `${s}:${hash}`, salt: s };
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, originalHash] = storedHash.split(':');
  const hash = crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
  return hash === originalHash;
}

// 0. Initialize Users Table
const DEFAULT_USERS = [
  {
    id: 1,
    username: 'admin',
    name: 'Administrator MOD',
    password: hashPassword('admin123').hash,
    role: 'admin',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }
];

function initUsers() {
  if (!fs.existsSync(USERS_FILE)) {
    try {
      fs.writeFileSync(USERS_FILE, JSON.stringify(DEFAULT_USERS, null, 2), 'utf8');
      cachedUsers = [...DEFAULT_USERS];
    } catch (e) {
      console.error('Error writing initial users:', e);
      cachedUsers = [...DEFAULT_USERS];
    }
  } else {
    try {
      cachedUsers = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
      if (!Array.isArray(cachedUsers) || cachedUsers.length === 0) {
        cachedUsers = [...DEFAULT_USERS];
        fs.writeFileSync(USERS_FILE, JSON.stringify(DEFAULT_USERS, null, 2), 'utf8');
      }
    } catch (e) {
      cachedUsers = [...DEFAULT_USERS];
    }
  }
}
initUsers();

function normalizeLevel(level) {
  if (!level) return 'Supervisor';
  const str = String(level).trim().toLowerCase();
  if (str.includes('asst') || str.includes('ass ') || str.startsWith('ass') || str.includes('assistant')) {
    return 'Asst Manager';
  }
  if (str.includes('manager') || str.includes('chief') || str.includes('mgr')) {
    return 'Manager';
  }
  if (str.includes('supervisor') || str.includes('spv') || str.includes('leader')) {
    return 'Supervisor';
  }
  return 'Supervisor';
}

function getLevelWeight(level) {
  const norm = normalizeLevel(level);
  if (norm === 'Manager') return 1;
  if (norm === 'Asst Manager') return 2;
  if (norm === 'Supervisor') return 3;
  return 4;
}

function sortOfficersByLevel(officers) {
  return [...officers].sort((a, b) => {
    const wA = getLevelWeight(a.level);
    const wB = getLevelWeight(b.level);
    if (wA !== wB) return wA - wB;
    return (a.name || '').localeCompare(b.name || '');
  });
}

// Initial Officers Seed
const INITIAL_OFFICERS = [
  { id: 1, name: 'Doni Abiyantoro', role: 'Chief Accountant', level: 'Manager', phone: '', isActive: 1 },
  { id: 2, name: 'Bekti Utami', role: 'Asst. Sales Marketing Manager', level: 'Asst Manager', phone: '', isActive: 1 },
  { id: 3, name: 'Fajar F', role: 'Chief Engineer', level: 'Manager', phone: '', isActive: 1 },
  { id: 4, name: 'Ardhiny', role: 'HR Manager', level: 'Manager', phone: '', isActive: 1 },
  { id: 5, name: 'Rama', role: 'FO Manager', level: 'Manager', phone: '', isActive: 1 },
  { id: 6, name: 'Sugiartono', role: 'Bookkeeper', level: 'Asst Manager', phone: '', isActive: 1 },
  { id: 7, name: 'Iqbal', role: 'Junior Sous Chef', level: 'Asst Manager', phone: '', isActive: 1 },
  { id: 8, name: 'Agus Budiono Prastyo', role: 'IT Asst Manager', level: 'Asst Manager', phone: '', isActive: 1 },
  { id: 9, name: 'Lukman Prayogo', role: 'R&B Asst. Manager', level: 'Asst Manager', phone: '', isActive: 1 },
  { id: 10, name: 'Ota Setiawan', role: 'Asst EHK', level: 'Asst Manager', phone: '', isActive: 1 },
  { id: 11, name: 'Dian Nurkhasanah', role: 'Sales Executive', level: 'Supervisor', phone: '', isActive: 1 },
  { id: 12, name: 'Ayu', role: 'AR/IA', level: 'Supervisor', phone: '', isActive: 1 },
  { id: 13, name: 'Fajar Kuncoro', role: 'Purchasing', level: 'Supervisor', phone: '', isActive: 1 },
  { id: 14, name: 'Hendri D Prayogo', role: 'AP/GC', level: 'Supervisor', phone: '', isActive: 1 },
  { id: 15, name: 'Septi Fira', role: 'Sales Executive', level: 'Supervisor', phone: '', isActive: 1 },
  { id: 16, name: 'Faizin', role: 'ENG Supervisor', level: 'Supervisor', phone: '', isActive: 1 },
  { id: 17, name: 'Guntur', role: 'HK Shift Leader', level: 'Supervisor', phone: '', isActive: 1 },
  { id: 18, name: 'Hendri', role: 'FBP', level: 'Supervisor', phone: '', isActive: 1 },
  { id: 19, name: 'Syahrul', role: 'FBP', level: 'Supervisor', phone: '', isActive: 1 }
];

// Initialize Officers file if not exists
function initOfficers() {
  if (!fs.existsSync(OFFICERS_FILE)) {
    try {
      fs.writeFileSync(OFFICERS_FILE, JSON.stringify(INITIAL_OFFICERS, null, 2), 'utf8');
      cachedOfficers = [...INITIAL_OFFICERS];
    } catch (e) {
      console.error('Error writing initial officers:', e);
      cachedOfficers = [...INITIAL_OFFICERS];
    }
  } else {
    try {
      cachedOfficers = JSON.parse(fs.readFileSync(OFFICERS_FILE, 'utf8'));
      // Auto migrate missing level field if any
      let modified = false;
      cachedOfficers.forEach(o => {
        if (!o.level) {
          const rLower = (o.role || '').toLowerCase();
          if (rLower.includes('asst') || rLower.includes('assistant')) o.level = 'Asst Manager';
          else if (rLower.includes('manager') || rLower.includes('chief')) o.level = 'Manager';
          else o.level = 'Supervisor';
          modified = true;
        }
      });
      if (modified) {
        fs.writeFileSync(OFFICERS_FILE, JSON.stringify(cachedOfficers, null, 2), 'utf8');
      }
    } catch (e) {
      cachedOfficers = [...INITIAL_OFFICERS];
    }
  }
}
initOfficers();

// 1. Config
const DEFAULT_MOD12_SCHEDULE = {
  time: '09:00',
  cron: '0 9 * * *',
  label: 'Full Day (MOD 1 & 2 - 09:00 - 23:00)',
  enabled: true
};

const DEFAULT_MOD12_TEMPLATE =
  '🏨 *PEMBERITAHUAN JADWAL MOD 1 & 2 (FULL DAY)*\n' +
  '━━━━━━━━━━━━━━━━━━━━━━━━━━\n' +
  '📅 *{hari}, {tanggal} {bulan} {tahun}*\n' +
  '⏰ *Waktu Tugas:* Full Day (MOD 1 & 2 - 09:00 - 23:00 WIB)\n\n' +
  '👥 *Petugas MOD 1 & 2 Hari Ini:*\n{daftar_petugas}\n\n' +
  '⚠️ *Catatan:*\nMohon bertugas tepat waktu dan menjaga kelancaran operasional hotel selama shift penuh.\n\n' +
  '━━━━━━━━━━━━━━━━━━━━━━━━━━\n_Sistem Notifikasi Otomatis MOD_';

function ensureConfigDefaults(data) {
  const cfg = (data && typeof data === 'object') ? data : {};
  if (!cfg.schedules || typeof cfg.schedules !== 'object') cfg.schedules = {};
  if (!cfg.schedules.MOD12) {
    cfg.schedules.MOD12 = { ...DEFAULT_MOD12_SCHEDULE };
  }
  if (!cfg.messageTemplates || typeof cfg.messageTemplates !== 'object') cfg.messageTemplates = {};
  if (!cfg.messageTemplates.MOD12) {
    cfg.messageTemplates.MOD12 = DEFAULT_MOD12_TEMPLATE;
  }
  return cfg;
}

function getConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const data = ensureConfigDefaults(JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')));
      cachedConfig = data;
      return data;
    } else if (fs.existsSync(SETTINGS_FILE)) {
      const data = ensureConfigDefaults(JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')));
      cachedConfig = data;
      return data;
    }
  } catch (err) {
    console.error('Error reading config:', err);
  }
  return ensureConfigDefaults(cachedConfig || {});
}

function saveConfig(config) {
  try {
    cachedConfig = config;
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
    try {
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(config, null, 2), 'utf8');
    } catch (e) {
      console.warn('Could not write backup settings.json:', e.message);
    }
    return true;
  } catch (err) {
    console.error('Error saving config.json:', err);
    return false;
  }
}

// 2. Delivery Logs
function getLogs(limit = 100) {
  try {
    if (fs.existsSync(LOGS_FILE)) {
      const data = JSON.parse(fs.readFileSync(LOGS_FILE, 'utf8'));
      if (Array.isArray(data)) {
        cachedLogs = data;
        return cachedLogs.slice(0, limit);
      }
    }
  } catch (err) {
    console.error('Error reading logs.json:', err);
  }
  return (cachedLogs || []).slice(0, limit);
}

function addLog(entry) {
  const logItem = {
    id: Date.now().toString(),
    timestamp: new Date().toISOString(),
    pid: process.pid,
    ...entry
  };

  let logs = [];
  try {
    if (fs.existsSync(LOGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LOGS_FILE, 'utf8'));
      if (Array.isArray(parsed)) {
        logs = parsed;
      }
    }
  } catch (err) {
    logs = cachedLogs || [];
  }

  logs.unshift(logItem);
  if (logs.length > 500) {
    logs = logs.slice(0, 500);
  }
  cachedLogs = logs;

  try {
    fs.writeFileSync(LOGS_FILE, JSON.stringify(logs, null, 2), 'utf8');
  } catch (err) {
    console.error('Error writing logs.json:', err);
  }

  return logItem;
}

// 3. Schedules Cache
function getCachedSchedule(sheetName = null) {
  if (!sheetName) return null;
  try {
    const filename = `${sheetName.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
    const filePath = path.join(SCHEDULES_DIR, filename);
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const data = JSON.parse(raw);
      if (data && Array.isArray(data.officers)) {
        const activeMasters = getAllOfficers(true);
        if (activeMasters && activeMasters.length > 0) {
          const names = new Set(data.officers.map(o => (o.name || '').toLowerCase().trim()));
          let modified = false;
          activeMasters.forEach(m => {
            if (!names.has((m.name || '').toLowerCase().trim())) {
              data.officers.push({
                name: m.name,
                role: m.role,
                level: m.level || 'Supervisor',
                shifts: {}
              });
              modified = true;
            }
          });
          if (modified) {
            data.officers = sortOfficersByLevel(data.officers);
          }
        }
      }
      return data;
    }
  } catch (err) {
    console.error('Error reading cached schedule:', err);
  }
  return null;
}

function saveCachedSchedule(data) {
  try {
    if (data && data.sheetName) {
      const filename = `${data.sheetName.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
      const filePath = path.join(SCHEDULES_DIR, filename);
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
      return true;
    }
  } catch (err) {
    console.error('Error saving cached schedule:', err);
  }
  return false;
}


function syncOfficerToSchedules(officer) {
  if (!officer || !officer.name) return;
  try {
    if (!fs.existsSync(SCHEDULES_DIR)) return;
    const files = fs.readdirSync(SCHEDULES_DIR).filter(f => f.endsWith('.json'));
    const offName = officer.name.trim();
    const offNameKey = offName.toLowerCase();
    files.forEach(f => {
      const p = path.join(SCHEDULES_DIR, f);
      try {
        const sched = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (sched && Array.isArray(sched.officers)) {
          const exists = sched.officers.some(o => (o.name || '').toLowerCase().trim() === offNameKey);
          if (!exists && (officer.isActive === 1 || officer.isActive === true)) {
            sched.officers.push({
              name: offName,
              role: (officer.role || '').trim(),
              level: normalizeLevel(officer.level || 'Supervisor'),
              shifts: {}
            });
            sched.officers = sortOfficersByLevel(sched.officers);
            sched.lastUpdated = new Date().toISOString();
            fs.writeFileSync(p, JSON.stringify(sched, null, 2), 'utf8');
          }
        }
      } catch (e) {}
    });
  } catch (err) {
    console.error('Error syncing officer to schedules:', err);
  }
}

function updateOfficerInSchedules(oldName, updatedOfficer) {
  if (!updatedOfficer) return;
  try {
    if (!fs.existsSync(SCHEDULES_DIR)) return;
    const files = fs.readdirSync(SCHEDULES_DIR).filter(f => f.endsWith('.json'));
    const oldKey = (oldName || '').toLowerCase().trim();
    files.forEach(f => {
      const p = path.join(SCHEDULES_DIR, f);
      try {
        const sched = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (sched && Array.isArray(sched.officers)) {
          let changed = false;
          sched.officers.forEach(o => {
            if ((o.name || '').toLowerCase().trim() === oldKey) {
              if (updatedOfficer.name) o.name = updatedOfficer.name.trim();
              if (updatedOfficer.role) o.role = updatedOfficer.role.trim();
              if (updatedOfficer.level) o.level = normalizeLevel(updatedOfficer.level);
              changed = true;
            }
          });
          if (changed) {
            sched.officers = sortOfficersByLevel(sched.officers);
            sched.lastUpdated = new Date().toISOString();
            fs.writeFileSync(p, JSON.stringify(sched, null, 2), 'utf8');
          }
        }
      } catch (e) {}
    });
  } catch (err) {
    console.error('Error updating officer in schedules:', err);
  }
}

function removeOfficerFromSchedules(officerName) {
  if (!officerName) return;
  try {
    if (!fs.existsSync(SCHEDULES_DIR)) return;
    const files = fs.readdirSync(SCHEDULES_DIR).filter(f => f.endsWith('.json'));
    const targetKey = officerName.toLowerCase().trim();
    files.forEach(f => {
      const p = path.join(SCHEDULES_DIR, f);
      try {
        const sched = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (sched && Array.isArray(sched.officers)) {
          const idx = sched.officers.findIndex(o => (o.name || '').toLowerCase().trim() === targetKey);
          if (idx !== -1) {
            const hasShifts = sched.officers[idx].shifts && Object.keys(sched.officers[idx].shifts).length > 0;
            if (!hasShifts) {
              sched.officers.splice(idx, 1);
              sched.lastUpdated = new Date().toISOString();
              fs.writeFileSync(p, JSON.stringify(sched, null, 2), 'utf8');
            }
          }
        }
      } catch (e) {}
    });
  } catch (err) {
    console.error('Error removing officer from schedules:', err);
  }
}

// 4. Master Officers
function getAllOfficers(onlyActive = false) {
  try {
    if (fs.existsSync(OFFICERS_FILE)) {
      cachedOfficers = JSON.parse(fs.readFileSync(OFFICERS_FILE, 'utf8'));
    }
  } catch (e) {}
  if (!cachedOfficers) {
    initOfficers();
  }
  let list = cachedOfficers;
  if (onlyActive) {
    list = list.filter(o => o.isActive === 1 || o.isActive === true);
  }
  return sortOfficersByLevel(list);
}

function addOfficer({ name, role, level = 'Supervisor', phone = '', isActive = 1 }) {
  if (!name || !role) {
    return { success: false, error: 'Nama dan Jabatan wajib diisi' };
  }
  try {
    if (fs.existsSync(OFFICERS_FILE)) {
      cachedOfficers = JSON.parse(fs.readFileSync(OFFICERS_FILE, 'utf8'));
    }
  } catch (e) {}
  if (!cachedOfficers) initOfficers();

  const trimmedName = name.trim();
  if (cachedOfficers.some(o => o.name.toLowerCase() === trimmedName.toLowerCase())) {
    return { success: false, error: `Petugas "${trimmedName}" sudah ada dalam data!` };
  }

  const nextId = cachedOfficers.length > 0 ? Math.max(...cachedOfficers.map(o => o.id || 0)) + 1 : 1;
  const newOfficer = {
    id: nextId,
    name: trimmedName,
    role: role.trim(),
    level: normalizeLevel(level),
    phone: (phone || '').trim(),
    isActive: isActive ? 1 : 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  cachedOfficers.push(newOfficer);
  try {
    fs.writeFileSync(OFFICERS_FILE, JSON.stringify(cachedOfficers, null, 2), 'utf8');
    syncOfficerToSchedules(newOfficer);
    return { success: true, message: `Petugas "${trimmedName}" berhasil ditambahkan dan disinkronkan ke jadwal!`, officer: newOfficer };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function updateOfficer(id, { name, role, level, phone = '', isActive = 1 }) {
  try {
    if (fs.existsSync(OFFICERS_FILE)) {
      cachedOfficers = JSON.parse(fs.readFileSync(OFFICERS_FILE, 'utf8'));
    }
  } catch (e) {}
  if (!cachedOfficers) initOfficers();
  const numId = Number(id);
  const index = cachedOfficers.findIndex(o => o.id === numId);
  if (index === -1) {
    return { success: false, error: 'Petugas tidak ditemukan' };
  }

  const oldOfficerName = cachedOfficers[index].name;
  const currentLevel = cachedOfficers[index].level || 'Supervisor';
  const newLevel = level !== undefined ? normalizeLevel(level) : currentLevel;

  cachedOfficers[index] = {
    ...cachedOfficers[index],
    name: name ? name.trim() : cachedOfficers[index].name,
    role: role ? role.trim() : cachedOfficers[index].role,
    level: newLevel,
    phone: phone !== undefined ? String(phone).trim() : cachedOfficers[index].phone,
    isActive: isActive !== undefined ? (isActive ? 1 : 0) : cachedOfficers[index].isActive,
    updatedAt: new Date().toISOString()
  };

  try {
    fs.writeFileSync(OFFICERS_FILE, JSON.stringify(cachedOfficers, null, 2), 'utf8');
    updateOfficerInSchedules(oldOfficerName, cachedOfficers[index]);
    return { success: true, message: 'Data petugas berhasil diperbarui dan disinkronkan ke jadwal!', officer: cachedOfficers[index] };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function deleteOfficer(id) {
  if (!cachedOfficers) initOfficers();
  const numId = Number(id);
  const officerToDelete = cachedOfficers.find(o => o.id === numId);
  const initialLen = cachedOfficers.length;
  cachedOfficers = cachedOfficers.filter(o => o.id !== numId);

  if (cachedOfficers.length === initialLen) {
    return { success: false, error: 'Petugas tidak ditemukan' };
  }

  try {
    fs.writeFileSync(OFFICERS_FILE, JSON.stringify(cachedOfficers, null, 2), 'utf8');
    if (officerToDelete) removeOfficerFromSchedules(officerToDelete.name);
    return { success: true, message: 'Petugas berhasil dihapus dari master data!' };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// 5. Authentication & User Management
function authenticateUser(username, password) {
  if (!cachedUsers) initUsers();
  if (!username || !password) return null;

  const user = cachedUsers.find(u => u.username.toLowerCase() === username.trim().toLowerCase());
  if (!user) return null;

  const isValid = verifyPassword(password, user.password);
  if (!isValid) return null;

  return {
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role
  };
}

function getAllUsers() {
  if (!cachedUsers) initUsers();
  return cachedUsers.map(u => ({
    id: u.id,
    username: u.username,
    name: u.name,
    role: u.role,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt
  }));
}

function addUser({ username, name, password, role = 'operator' }) {
  if (!cachedUsers) initUsers();
  const uTrim = (username || '').trim();
  const nTrim = (name || '').trim();
  const pTrim = (password || '').trim();

  if (!uTrim || !nTrim || !pTrim) {
    return { success: false, error: 'Username, Nama, dan Password wajib diisi.' };
  }
  if (pTrim.length < 4) {
    return { success: false, error: 'Password minimal 4 karakter.' };
  }

  if (cachedUsers.some(u => u.username.toLowerCase() === uTrim.toLowerCase())) {
    return { success: false, error: `Username "${uTrim}" sudah digunakan.` };
  }

  const nextId = cachedUsers.length > 0 ? Math.max(...cachedUsers.map(u => u.id || 0)) + 1 : 1;
  const newUser = {
    id: nextId,
    username: uTrim,
    name: nTrim,
    password: hashPassword(pTrim).hash,
    role: role === 'admin' ? 'admin' : 'operator',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  cachedUsers.push(newUser);
  try {
    fs.writeFileSync(USERS_FILE, JSON.stringify(cachedUsers, null, 2), 'utf8');
    return { success: true, message: `Pengguna "${uTrim}" berhasil ditambahkan!`, user: { id: newUser.id, username: newUser.username, name: newUser.name, role: newUser.role } };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function updateUser(id, { name, role }) {
  if (!cachedUsers) initUsers();
  const numId = Number(id);
  const idx = cachedUsers.findIndex(u => u.id === numId);
  if (idx === -1) {
    return { success: false, error: 'Pengguna tidak ditemukan.' };
  }

  cachedUsers[idx] = {
    ...cachedUsers[idx],
    name: name ? name.trim() : cachedUsers[idx].name,
    role: role !== undefined ? (role === 'admin' ? 'admin' : 'operator') : cachedUsers[idx].role,
    updatedAt: new Date().toISOString()
  };

  try {
    fs.writeFileSync(USERS_FILE, JSON.stringify(cachedUsers, null, 2), 'utf8');
    return { success: true, message: 'Data pengguna berhasil diperbarui!' };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function changePassword(userId, currentPassword, newPassword) {
  if (!cachedUsers) initUsers();
  const numId = Number(userId);
  const user = cachedUsers.find(u => u.id === numId);
  if (!user) {
    return { success: false, error: 'Pengguna tidak ditemukan.' };
  }

  if (!verifyPassword(currentPassword, user.password)) {
    return { success: false, error: 'Password saat ini salah!' };
  }

  if (!newPassword || newPassword.trim().length < 4) {
    return { success: false, error: 'Password baru minimal 4 karakter.' };
  }

  user.password = hashPassword(newPassword.trim()).hash;
  user.updatedAt = new Date().toISOString();

  try {
    fs.writeFileSync(USERS_FILE, JSON.stringify(cachedUsers, null, 2), 'utf8');
    return { success: true, message: 'Password berhasil diubah!' };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function resetUserPassword(userId, newPassword) {
  if (!cachedUsers) initUsers();
  const numId = Number(userId);
  const user = cachedUsers.find(u => u.id === numId);
  if (!user) {
    return { success: false, error: 'Pengguna tidak ditemukan.' };
  }

  if (!newPassword || newPassword.trim().length < 4) {
    return { success: false, error: 'Password baru minimal 4 karakter.' };
  }

  user.password = hashPassword(newPassword.trim()).hash;
  user.updatedAt = new Date().toISOString();

  try {
    fs.writeFileSync(USERS_FILE, JSON.stringify(cachedUsers, null, 2), 'utf8');
    return { success: true, message: `Password pengguna "${user.username}" berhasil direset!` };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function deleteUser(userId) {
  if (!cachedUsers) initUsers();
  const numId = Number(userId);
  const user = cachedUsers.find(u => u.id === numId);
  if (!user) {
    return { success: false, error: 'Pengguna tidak ditemukan.' };
  }

  const adminCount = cachedUsers.filter(u => u.role === 'admin').length;
  if (user.role === 'admin' && adminCount <= 1) {
    return { success: false, error: 'Tidak dapat menghapus admin utama satu-satunya.' };
  }

  cachedUsers = cachedUsers.filter(u => u.id !== numId);
  try {
    fs.writeFileSync(USERS_FILE, JSON.stringify(cachedUsers, null, 2), 'utf8');
    return { success: true, message: `Pengguna "${user.username}" berhasil dihapus.` };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function getScheduleSwaps() {
  try {
    if (fs.existsSync(SWAPS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SWAPS_FILE, 'utf8'));
      if (Array.isArray(parsed)) {
        cachedSwaps = parsed;
        return cachedSwaps;
      }
    }
  } catch (e) {
    console.error('Error reading schedule_swaps.json:', e);
  }
  return Array.isArray(cachedSwaps) ? cachedSwaps : [];
}

function saveScheduleSwap(swapRecord) {
  const swaps = getScheduleSwaps();
  // Prevent duplicate id and prepend latest record
  const filtered = swaps.filter(s => s && s.id !== swapRecord.id);
  filtered.unshift(swapRecord);
  cachedSwaps = filtered;
  const tmpFile = `${SWAPS_FILE}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(filtered, null, 2), 'utf8');
    fs.renameSync(tmpFile, SWAPS_FILE);
    return true;
  } catch (e) {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) {}
    console.error('Error saving schedule swap record:', e);
    return false;
  }
}

function normalizeSwapDateStr(val) {
  if (!val) return '';
  const str = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const d = new Date(str);
  if (!isNaN(d.getTime())) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(d);
  }
  return str;
}

function normalizeSwapSheetName(val) {
  if (!val) return '';
  const str = String(val).trim();
  if (/^[A-Za-z]+\s+\d{4}$/.test(str)) return str;
  const d = new Date(str);
  if (!isNaN(d.getTime())) {
    return new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jakarta', month: 'long', year: 'numeric' }).format(d);
  }
  return str.replace(/_/g, ' ');
}

function normalizeSwapRecord(rec) {
  if (!rec || typeof rec !== 'object') return rec;
  const splitPipe = (v) => (typeof v === 'string' && v.includes('|')) ? v.split('|').map(x => x.trim()) : [v];
  const appDateParts = splitPipe(rec.applicantDate);
  const appShiftParts = splitPipe(rec.applicantShift);
  const tgtDateParts = splitPipe(rec.targetDate || rec.applicantDate);
  const tgtShiftParts = splitPipe(rec.targetShift);

  const appDate = normalizeSwapDateStr(appDateParts[0]);
  const appDate2 = rec.applicantDate2 ? normalizeSwapDateStr(rec.applicantDate2) : (appDateParts[1] ? normalizeSwapDateStr(appDateParts[1]) : null);
  const tgtDate = normalizeSwapDateStr(tgtDateParts[0]);
  const tgtDate2 = rec.targetDate2 ? normalizeSwapDateStr(rec.targetDate2) : (tgtDateParts[1] ? normalizeSwapDateStr(tgtDateParts[1]) : null);

  const parseDay = (ds) => {
    if (!ds) return 0;
    const p = String(ds).split('-');
    return p.length === 3 ? parseInt(p[2], 10) : (parseInt(ds, 10) || 0);
  };
  return {
    ...rec,
    sheetName: normalizeSwapSheetName(rec.sheetName),
    applicantDate: appDate,
    applicantDay: rec.applicantDay || parseDay(appDate),
    applicantShift: appShiftParts[0] || rec.applicantShift,
    applicantDate2: appDate2 || null,
    applicantDay2: appDate2 ? (rec.applicantDay2 || parseDay(appDate2)) : null,
    applicantShift2: rec.applicantShift2 || appShiftParts[1] || null,
    targetDate: tgtDate,
    targetDay: rec.targetDay || parseDay(tgtDate),
    targetShift: tgtShiftParts[0] || rec.targetShift,
    targetDate2: tgtDate2 || null,
    targetDay2: tgtDate2 ? (rec.targetDay2 || parseDay(tgtDate2)) : null,
    targetShift2: rec.targetShift2 || tgtShiftParts[1] || null
  };
}

function mergeScheduleSwaps(remoteSwaps = []) {
  if (!Array.isArray(remoteSwaps) || remoteSwaps.length === 0) {
    return getScheduleSwaps();
  }
  const localSwaps = getScheduleSwaps();
  const byId = new Map();

  // Local records first (may have extra local metadata)
  localSwaps.forEach(s => {
    if (s && s.id) byId.set(String(s.id), normalizeSwapRecord(s));
  });

  // Merge remote records from Google Sheets (fill missing records or missing signatures)
  let changed = false;
  remoteSwaps.forEach(rawR => {
    const r = normalizeSwapRecord(rawR);
    if (!r || !r.id) return;
    const key = String(r.id);
    if (!byId.has(key)) {
      byId.set(key, r);
      changed = true;
    } else {
      const existing = byId.get(key);
      if ((!existing.signatures || !existing.signatures.p1) && r.signatures && r.signatures.p1) {
        existing.signatures = r.signatures;
        changed = true;
      }
      if ((!existing.applicantDay || !/^\d{4}-\d{2}-\d{2}$/.test(existing.applicantDate || '')) && r.applicantDate) {
        existing.applicantDate = r.applicantDate;
        existing.applicantDay = r.applicantDay;
        existing.targetDate = r.targetDate;
        existing.targetDay = r.targetDay;
        changed = true;
      }
    }
  });

  const merged = Array.from(byId.values()).sort((a, b) => {
    const ta = Date.parse(a.timestamp || 0) || 0;
    const tb = Date.parse(b.timestamp || 0) || 0;
    return tb - ta;
  });

  if (changed) {
    cachedSwaps = merged;
    const tmpFile = `${SWAPS_FILE}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmpFile, JSON.stringify(merged, null, 2), 'utf8');
      fs.renameSync(tmpFile, SWAPS_FILE);
    } catch (e) {
      try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) {}
      console.error('Error merging schedule swaps:', e);
    }
  }
  return merged;
}

async function getDb() {
  return null;
}

module.exports = {
  getDb,
  getConfig,
  saveConfig,
  getLogs,
  addLog,
  getCachedSchedule,
  saveCachedSchedule,
  getAllOfficers,
  addOfficer,
  updateOfficer,
  deleteOfficer,
  syncOfficerToSchedules,
  updateOfficerInSchedules,
  removeOfficerFromSchedules,
  authenticateUser,
  getAllUsers,
  addUser,
  updateUser,
  changePassword,
  resetUserPassword,
  sortOfficersByLevel,
  getLevelWeight,
  deleteUser,
  getScheduleSwaps,
  saveScheduleSwap,
  mergeScheduleSwaps,
  acquireDispatchLock,
  releaseDispatchLock,
  isShiftDispatchedToday,
  recordShiftDispatch,
  getDispatchHistory,
  claimShiftDispatchSlot,
  completeShiftDispatchSlot,
  failShiftDispatchSlot,
  getSchedulerMasterStatus,
  tryElectMasterScheduler,
  releaseMasterScheduler
};
