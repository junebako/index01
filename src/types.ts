export type Env = {
  DB: D1Database
  BUCKET: R2Bucket
  WEBHOOK_TOKEN: string
  DASHBOARD_USER: string
  DASHBOARD_PASSWORD: string
  SLACK_WEBHOOK_URL?: string
  PUBLIC_BASE_URL: string
}

export type RecordingStatus = 'ok' | 'unparsed'

export type Recording = {
  id: string
  recorded_at: number | null
  client: string | null
  transcription: string | null
  audio_key: string | null
  audio_size: number | null
  audio_content_type: string | null
  status: RecordingStatus
  raw_headers: string
  raw_fields: string
  raw_body_key: string | null
  notify_error: string | null
  created_at: number
}
