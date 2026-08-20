CREATE TABLE recordings (
  id TEXT PRIMARY KEY,
  recorded_at INTEGER,
  client TEXT,
  transcription TEXT,
  audio_key TEXT,
  audio_size INTEGER,
  audio_content_type TEXT,
  status TEXT NOT NULL,
  raw_headers TEXT NOT NULL,
  raw_fields TEXT NOT NULL,
  raw_body_key TEXT,
  notify_error TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_recordings_created_at ON recordings (created_at DESC);
