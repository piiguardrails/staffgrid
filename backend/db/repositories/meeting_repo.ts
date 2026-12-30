import crypto from 'crypto';
import { db } from '../client.js';
import {
  MeetingActionItemRecord,
  MeetingRoomRecord,
  MeetingTranscriptRecord,
} from '../../types/domain.js';

function safeParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return (raw as T) ?? fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class MeetingRepository {
  public createRoom(room: MeetingRoomRecord): MeetingRoomRecord {
    db.getSqlite()
      .prepare(
        `INSERT INTO meeting_rooms (
          id, room_type, title, agenda, host_id,
          participant_ids_json, active_speaker_id, status,
          min_clearance_required, metadata_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          agenda = excluded.agenda,
          participant_ids_json = excluded.participant_ids_json,
          active_speaker_id = excluded.active_speaker_id,
          status = excluded.status,
          metadata_json = excluded.metadata_json;`
      )
      .run(
        room.id,
        room.roomType,
        room.title,
        room.agenda,
        room.hostId,
        JSON.stringify(room.participantIds),
        room.activeSpeakerId,
        room.status,
        room.minClearanceRequired,
        JSON.stringify(room.meetingMetadata || {})
      );
    return this.getRoom(room.id)!;
  }

  public getRoom(roomId: string): MeetingRoomRecord | null {
    const r = db.getSqlite().prepare('SELECT * FROM meeting_rooms WHERE id = ?;').get(roomId) as any;
    if (!r) return null;
    return {
      id: r.id,
      roomType: r.room_type,
      title: r.title,
      agenda: r.agenda,
      hostId: r.host_id,
      participantIds: safeParse<string[]>(r.participant_ids_json, []),
      activeSpeakerId: r.active_speaker_id,
      status: r.status,
      minClearanceRequired: Number(r.min_clearance_required),
      meetingMetadata: safeParse<Record<string, unknown>>(r.metadata_json, {}),
      createdAt: r.created_at,
      concludedAt: r.concluded_at,
    };
  }

  public listRooms(): MeetingRoomRecord[] {
    const rows = db.getSqlite().prepare('SELECT * FROM meeting_rooms ORDER BY created_at DESC LIMIT 50;').all() as any[];
    return rows.map(r => ({
      id: r.id,
      roomType: r.room_type,
      title: r.title,
      agenda: r.agenda,
      hostId: r.host_id,
      participantIds: safeParse<string[]>(r.participant_ids_json, []),
      activeSpeakerId: r.active_speaker_id,
      status: r.status,
      minClearanceRequired: Number(r.min_clearance_required),
      meetingMetadata: safeParse<Record<string, unknown>>(r.metadata_json, {}),
      createdAt: r.created_at,
      concludedAt: r.concluded_at,
    }));
  }

  public updateRoom(roomId: string, updates: Partial<MeetingRoomRecord>): MeetingRoomRecord | null {
    const existing = this.getRoom(roomId);
    if (!existing) return null;
    const merged: MeetingRoomRecord = { ...existing, ...updates };
    const concludedAt = merged.status === 'concluded' ? new Date().toISOString() : merged.concludedAt || null;

    db.getSqlite()
      .prepare(
        `UPDATE meeting_rooms
         SET active_speaker_id = ?, status = ?, participant_ids_json = ?, concluded_at = ?
         WHERE id = ?;`
      )
      .run(
        merged.activeSpeakerId,
        merged.status,
        JSON.stringify(merged.participantIds),
        concludedAt,
        roomId
      );
    return this.getRoom(roomId);
  }

  public appendTranscript(turn: MeetingTranscriptRecord): string {
    const id = turn.id || `trn_${crypto.randomUUID()}`;
    db.getSqlite()
      .prepare(
        `INSERT INTO meeting_transcripts (
          id, room_id, speaker_id, speaker_name, turn_index,
          raw_content, redacted_content, pii_entities_json, sentiment
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        turn.roomId,
        turn.speakerId,
        turn.speakerName,
        turn.turnIndex,
        turn.rawContent,
        turn.redactedContent,
        JSON.stringify(turn.piiEntitiesDetected || []),
        turn.sentiment || 'neutral'
      );
    return id;
  }

  public getTranscripts(roomId: string): MeetingTranscriptRecord[] {
    const rows = db
      .getSqlite()
      .prepare('SELECT * FROM meeting_transcripts WHERE room_id = ? ORDER BY turn_index ASC;')
      .all(roomId) as any[];
    return rows.map(r => ({
      id: r.id,
      roomId: r.room_id,
      speakerId: r.speaker_id,
      speakerName: r.speaker_name,
      turnIndex: Number(r.turn_index),
      rawContent: r.raw_content,
      redactedContent: r.redacted_content,
      piiEntitiesDetected: safeParse(r.pii_entities_json, []),
      sentiment: r.sentiment,
      createdAt: r.created_at,
    }));
  }

  public createActionItem(item: MeetingActionItemRecord): string {
    const id = item.id || `act_${crypto.randomUUID()}`;
    db.getSqlite()
      .prepare(
        `INSERT INTO meeting_action_items (
          id, room_id, assigned_to, task_title, task_description, priority, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        item.roomId,
        item.assignedTo,
        item.taskTitle,
        item.taskDescription,
        item.priority,
        item.status
      );
    return id;
  }

  public listActionItems(roomId?: string): MeetingActionItemRecord[] {
    const rows = (roomId
      ? db.getSqlite().prepare('SELECT * FROM meeting_action_items WHERE room_id = ? ORDER BY created_at DESC;').all(roomId)
      : db.getSqlite().prepare('SELECT * FROM meeting_action_items ORDER BY created_at DESC;').all()) as any[];

    return rows.map(r => ({
      id: r.id,
      roomId: r.room_id,
      assignedTo: r.assigned_to,
      taskTitle: r.task_title,
      taskDescription: r.task_description,
      priority: r.priority,
      status: r.status,
      createdAt: r.created_at,
      completedAt: r.completed_at,
    }));
  }
}

export const meetingRepo = new MeetingRepository();
