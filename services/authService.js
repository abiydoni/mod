const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const storage = require('./storageService');

const DATA_DIR = path.join(__dirname, '..', 'data');
const SECRET_FILE = path.join(DATA_DIR, '.session_secret');
const COOKIE_NAME = 'mod_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

let cachedSecret = null;

function getSessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return process.env.SESSION_SECRET;
  }
  if (cachedSecret) return cachedSecret;

  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(SECRET_FILE)) {
      const existing = fs.readFileSync(SECRET_FILE, 'utf8').trim();
      if (existing.length >= 32) {
        cachedSecret = existing;
        return cachedSecret;
      }
    }
    const generated = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(SECRET_FILE, generated, { encoding: 'utf8', mode: 0o600 });
    cachedSecret = generated;
    return cachedSecret;
  } catch (err) {
    console.warn('Could not persist session secret, using fallback:', err.message);
    cachedSecret = crypto.createHash('sha256').update(__dirname + '|mod_fallback_secret').digest('hex');
    return cachedSecret;
  }
}

function base64UrlEncode(str) {
  return Buffer.from(str, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(str) {
  let padded = str.replace(/-/g, '+').replace(/_/g, '/');
  while (padded.length % 4) padded += '=';
  return Buffer.from(padded, 'base64').toString('utf8');
}

function sign(data) {
  return crypto.createHmac('sha256', getSessionSecret())
    .update(data)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function createSessionToken(user) {
  const now = Date.now();
  const payload = {
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
    iat: now,
    exp: now + SESSION_TTL_MS
  };
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = sign(encoded);
  return `${encoded}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [encoded, providedSig] = parts;
  const expectedSig = sign(encoded);

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const payload = JSON.parse(base64UrlDecode(encoded));
    if (!payload || !payload.id || !payload.exp || Date.now() > payload.exp) {
      return null;
    }
    // Re-validate against current users list so deleted/demoted users are immediately updated
    const users = storage.getAllUsers();
    const liveUser = users.find(u => Number(u.id) === Number(payload.id));
    if (!liveUser) return null;

    return {
      id: liveUser.id,
      username: liveUser.username,
      name: liveUser.name,
      role: liveUser.role
    };
  } catch (e) {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  cookieHeader.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const key = pair.slice(0, idx).trim();
      const val = pair.slice(idx + 1).trim();
      try {
        cookies[key] = decodeURIComponent(val);
      } catch (e) {
        cookies[key] = val;
      }
    }
  });
  return cookies;
}

function isHttpsRequest(req) {
  return Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
}

function setSessionCookie(req, res, user) {
  const token = createSessionToken(user);
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    `Max-Age=${maxAgeSec}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
  return token;
}

function clearSessionCookie(req, res) {
  const parts = [
    `${COOKIE_NAME}=`,
    'Max-Age=0',
    'Path=/',
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function attachUser(req, res, next) {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[COOKIE_NAME];
    req.user = token ? verifySessionToken(token) : null;
  } catch (e) {
    req.user = null;
  }
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      authRequired: true,
      error: 'Sesi login diperlukan. Silakan login terlebih dahulu.'
    });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      authRequired: true,
      error: 'Sesi login diperlukan. Silakan login terlebih dahulu.'
    });
  }
  if (req.user.role !== 'admin') {
    return res.status(403).json({
      success: false,
      error: 'Akses ditolak. Hanya Administrator yang diizinkan.'
    });
  }
  next();
}

function maskSecret(val) {
  const str = String(val || '').trim();
  if (!str) return '';
  if (str.length <= 6) return '••••••';
  return `••••••••${str.slice(-4)}`;
}

function isMaskedSecret(val) {
  return String(val || '').includes('••••');
}

function sanitizeConfigForClient(config, role) {
  const cfg = JSON.parse(JSON.stringify(config || {}));
  const isAdmin = role === 'admin';

  if (cfg.waGateway) {
    const rawKey = cfg.waGateway.apiKey || '';
    cfg.waGateway.hasApiKey = Boolean(rawKey);
    if (isAdmin) {
      cfg.waGateway.apiKey = rawKey ? maskSecret(rawKey) : '';
    } else {
      delete cfg.waGateway.apiKey;
      delete cfg.waGateway.apiUrl;
      delete cfg.waGateway.sessionId;
    }
  }

  if (cfg.spreadsheet && !isAdmin) {
    delete cfg.spreadsheet.scriptWebhookUrl;
  }

  return cfg;
}

function createRateLimiter({ windowMs = 15 * 60 * 1000, max = 20, message = 'Terlalu banyak permintaan. Coba lagi beberapa menit lagi.' } = {}) {
  const hits = new Map();

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of hits.entries()) {
      if (now > entry.resetAt) hits.delete(k);
    }
  }, Math.min(windowMs, 5 * 60 * 1000));
  if (cleanup.unref) cleanup.unref();

  return (req, res, next) => {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
    const now = Date.now();
    let entry = hits.get(ip);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(ip, entry);
    }
    entry.count++;
    if (entry.count > max) {
      return res.status(429).json({ success: false, error: message });
    }
    next();
  };
}

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
}

module.exports = {
  COOKIE_NAME,
  createSessionToken,
  verifySessionToken,
  setSessionCookie,
  clearSessionCookie,
  attachUser,
  requireAuth,
  requireAdmin,
  maskSecret,
  isMaskedSecret,
  sanitizeConfigForClient,
  createRateLimiter,
  securityHeaders
};
