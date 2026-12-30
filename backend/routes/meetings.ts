import crypto from 'crypto';
import { Router } from 'express';
import { meetingRepo } from '../db/repositories/meeting_repo.js';
import { guardrail } from '../guardrails/index.js';

export const meetingsRouter = Router();

meetingsRouter.get('/rooms', (_req, res) => {
  res.json({ success: true, rooms: meetingRepo.listRooms() });
});

meetingsRouter.post('/room', (req, res) => {
  const b = req.body || {};
  const room = meetingRepo.createRoom({
    id: b.id || `room_${crypto.randomUUID().slice(0, 8)}`,
    roomType: b.roomType || 'conf_call',
    title: b.title || 'Executive Huddle',
    agenda: b.agenda || '',
    hostId: b.hostId || 'emp-ceo-01',
    participantIds: Array.isArray(b.participantIds) ? b.participantIds : [],
    activeSpeakerId: b.activeSpeakerId || null,
    status: b.status || 'active',
    minClearanceRequired: Number(b.minClearanceRequired ?? 1),
    meetingMetadata: b.meetingMetadata || {},
  });
  res.json({ success: true, room });
});

meetingsRouter.get('/room/:id', (req, res) => {
  const room = meetingRepo.getRoom(req.params.id);
  if (!room) return res.status(404).json({ success: false, error: 'Room not found' });
  res.json({ success: true, room });
});

meetingsRouter.post('/room/:id/state', (req, res) => {
  const updated = meetingRepo.updateRoom(req.params.id, req.body || {});
  if (!updated) return res.status(404).json({ success: false, error: 'Room not found' });
  res.json({ success: true, room: updated });
});

meetingsRouter.get('/room/:id/transcripts', (req, res) => {
  res.json({ success: true, transcripts: meetingRepo.getTranscripts(req.params.id) });
});

meetingsRouter.post('/room/:id/transcript', async (req, res) => {
  const b = req.body || {};
  if (!b.speakerId || !b.content) {
    return res.status(400).json({ success: false, error: 'speakerId and content are required.' });
  }
  if (!meetingRepo.getRoom(req.params.id)) {
    return res.status(404).json({ success: false, error: 'Room not found' });
  }
  let masked;
  try {
    masked = await guardrail.mask(String(b.content));
  } catch (err: any) {
    return res.status(err?.statusCode || 503).json({
      success: false,
      error: err?.message || 'PII Guardrail unavailable.',
    });
  }
  const id = meetingRepo.appendTranscript({
    roomId: req.params.id,
    speakerId: b.speakerId,
    speakerName: b.speakerName || b.speakerId,
    turnIndex: Number(b.turnIndex ?? meetingRepo.getTranscripts(req.params.id).length),
    rawContent: String(b.content),
    redactedContent: masked.maskedText,
    piiEntitiesDetected: masked.entities,
    sentiment: b.sentiment || 'neutral',
  });
  res.json({ success: true, id, redactedContent: masked.maskedText });
});

meetingsRouter.get('/room/:id/actions', (req, res) => {
  res.json({ success: true, actions: meetingRepo.listActionItems(req.params.id) });
});

meetingsRouter.post('/room/:id/action', (req, res) => {
  const b = req.body || {};
  if (!b.taskTitle) return res.status(400).json({ success: false, error: 'taskTitle is required.' });
  const id = meetingRepo.createActionItem({
    roomId: req.params.id,
    assignedTo: b.assignedTo || null,
    taskTitle: b.taskTitle,
    taskDescription: b.taskDescription || '',
    priority: b.priority || 'medium',
    status: b.status || 'pending',
  });
  res.json({ success: true, id });
});
