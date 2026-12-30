import { Router } from 'express';
import { employeeRepo } from '../db/repositories/employee_repo.js';
import { ALLOWED_KOKORO_VOICES } from '../voice/kokoro_guard.js';

export const orgRouter = Router();

const MAX_PHOTO_CHARS = 2_500_000; // ~1.8 MB decoded image limit
const ALLOWED_IMAGE_URI = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const ALLOWED_URL = /^(https?:\/\/|\/assets\/|\/avatar\/)/i;

orgRouter.get('/employees', (_req, res) => {
  const employees = employeeRepo.getMap();
  res.json({
    success: true,
    count: Object.keys(employees).length,
    employees,
    allowedVoices: ALLOWED_KOKORO_VOICES,
  });
});

orgRouter.get('/employees/:id', (req, res) => {
  const emp = employeeRepo.getById(req.params.id);
  if (!emp) return res.status(404).json({ success: false, error: 'Employee not found' });
  res.json({ success: true, employee: emp });
});

orgRouter.post('/employee', (req, res) => {
  const payload = req.body || {};
  if (!payload.id || !payload.name) {
    return res.status(400).json({ success: false, error: 'Fields "id" and "name" are required.' });
  }
  const saved = employeeRepo.upsert(payload);
  res.json({ success: true, employee: saved });
});

/**
 * Add or update a real employee photo (supports base64 data URI upload or safe URL/path).
 * Pass photo: null to clear customPhoto and fall back to default/initials.
 */
orgRouter.post('/employee/:id/photo', (req, res) => {
  const existing = employeeRepo.getById(req.params.id);
  if (!existing) {
    return res.status(404).json({ success: false, error: 'Employee not found.' });
  }

  const { photo } = req.body || {};
  if (photo === null || photo === '') {
    const saved = employeeRepo.upsert({ id: existing.id, name: existing.name, customPhoto: null });
    return res.json({ success: true, employee: saved });
  }

  if (typeof photo !== 'string') {
    return res.status(400).json({ success: false, error: 'Field "photo" must be a data URI, URL, or null.' });
  }

  const trimmed = photo.trim();
  if (trimmed.length > MAX_PHOTO_CHARS) {
    return res.status(413).json({ success: false, error: 'Image is too large (max ~1.8 MB).' });
  }

  if (!ALLOWED_IMAGE_URI.test(trimmed) && !ALLOWED_URL.test(trimmed)) {
    return res.status(400).json({
      success: false,
      error: 'Invalid image format. Upload PNG, JPG, WebP, or GIF, or provide an http(s) URL.',
    });
  }

  const saved = employeeRepo.upsert({
    id: existing.id,
    name: existing.name,
    customPhoto: trimmed,
  });

  return res.json({ success: true, employee: saved });
});

orgRouter.post('/employee/:id/capabilities', (req, res) => {
  const existing = employeeRepo.getById(req.params.id);
  if (!existing) {
    return res.status(404).json({ success: false, error: 'Employee not found.' });
  }
  const { tools, kbScopes, voice, clearanceLevel } = req.body || {};
  const saved = employeeRepo.upsert({
    id: existing.id,
    name: existing.name,
    tools: Array.isArray(tools) ? tools.map(String) : existing.tools,
    kbScopes: Array.isArray(kbScopes) ? kbScopes.map(String) : existing.kbScopes,
    voice: typeof voice === 'string' && voice.trim() ? voice.trim() : existing.voice,
    clearanceLevel: clearanceLevel !== undefined ? Number(clearanceLevel) : existing.clearanceLevel,
  });
  res.json({ success: true, employee: saved });
});

orgRouter.delete('/employee/:id', (req, res) => {
  const deleted = employeeRepo.delete(req.params.id);
  if (!deleted) return res.status(404).json({ success: false, error: 'Employee not found' });
  res.json({ success: true, deletedId: req.params.id });
});

orgRouter.get('/hierarchy', (req, res) => {
  const rootId = typeof req.query.rootId === 'string' ? req.query.rootId : 'emp-ceo-01';
  res.json({ success: true, hierarchy: employeeRepo.getHierarchy(rootId) });
});
