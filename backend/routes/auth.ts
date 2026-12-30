import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import { config } from '../config.js';

const revokedTokens = new Set<string>();

export function generateSessionToken(username: string): string {
  const payload = `${username}:${Date.now()}:${crypto.randomBytes(16).toString('hex')}`;
  const sig = crypto.createHmac('sha256', config.authSecret).update(payload).digest('hex');
  return Buffer.from(`${payload}:${sig}`).toString('base64url');
}

export function verifySessionToken(token?: string): boolean {
  if (!config.authEnabled) return true;
  if (!token || revokedTokens.has(token)) return false;
  try {
    const raw = Buffer.from(token, 'base64url').toString('utf8');
    const parts = raw.split(':');
    if (parts.length !== 4) return false;
    const [user, tsStr, salt, sig] = parts;
    const expected = crypto.createHmac('sha256', config.authSecret).update(`${user}:${tsStr}:${salt}`).digest('hex');
    if (sig.length !== expected.length) return false;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
    const ageMs = Date.now() - parseInt(tsStr, 10);
    return ageMs >= 0 && ageMs < 30 * 24 * 3600 * 1000;
  } catch {
    return false;
  }
}

export function extractToken(req: Request): string | undefined {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookieHeader = req.headers.cookie || '';
  const match = cookieHeader.match(/(?:^|;\s*)vd_session=([^;]+)/);
  if (match) return decodeURIComponent(match[1]);
  if (typeof req.query.token === 'string') return req.query.token;
  return undefined;
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!config.authEnabled) return next();
  if (verifySessionToken(extractToken(req))) return next();
  return res.status(401).json({ success: false, error: 'Unauthorized' });
}

export const authRouter = Router();

authRouter.get('/status', (_req, res) => {
  res.json({ authEnabled: config.authEnabled });
});

authRouter.post('/login', (req, res) => {
  if (!config.authEnabled) {
    return res.json({ success: true, authEnabled: false, token: 'dev-open' });
  }
  const { username, password } = req.body || {};
  if (username === config.authUsername && config.authPassword && password === config.authPassword) {
    const token = generateSessionToken(username);
    res.setHeader(
      'Set-Cookie',
      `vd_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 3600}`
    );
    return res.json({ success: true, token });
  }
  return res.status(401).json({ success: false, error: 'Invalid credentials' });
});

authRouter.get('/verify', (req, res) => {
  const ok = verifySessionToken(extractToken(req));
  res.json({ valid: ok, authEnabled: config.authEnabled });
});

authRouter.post('/logout', (req, res) => {
  const token = extractToken(req);
  if (token) revokedTokens.add(token);
  res.setHeader('Set-Cookie', 'vd_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  res.json({ success: true });
});
