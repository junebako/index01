import type { Recording } from './types'

export async function insertRecording(db: D1Database, recording: Recording): Promise<void> {
  await db
    .prepare(
      `INSERT INTO recordings (
        id, recorded_at, client, transcription,
        audio_key, audio_size, audio_content_type,
        status, raw_headers, raw_fields, raw_body_key, notify_error, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      recording.id,
      recording.recorded_at,
      recording.client,
      recording.transcription,
      recording.audio_key,
      recording.audio_size,
      recording.audio_content_type,
      recording.status,
      recording.raw_headers,
      recording.raw_fields,
      recording.raw_body_key,
      recording.notify_error,
      recording.created_at,
    )
    .run()
}

export async function listRecordings(db: D1Database, limit: number, offset: number): Promise<Recording[]> {
  const { results } = await db
    .prepare('SELECT * FROM recordings ORDER BY created_at DESC LIMIT ? OFFSET ?')
    .bind(limit, offset)
    .all<Recording>()

  return results
}

export async function getRecording(db: D1Database, id: string): Promise<Recording | null> {
  return await db.prepare('SELECT * FROM recordings WHERE id = ?').bind(id).first<Recording>()
}

export async function setNotifyError(db: D1Database, id: string, message: string): Promise<void> {
  await db.prepare('UPDATE recordings SET notify_error = ? WHERE id = ?').bind(message, id).run()
}
