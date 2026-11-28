CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS knowledge_vault (
    id text PRIMARY KEY,
    session_id text NOT NULL,
    stream_type text NOT NULL CHECK (stream_type IN ('framework', 'voice_sample')),
    content text NOT NULL CHECK (length(content) > 0),
    metadata jsonb NOT NULL,
    embedding vector(1024) NOT NULL,
    CHECK (stream_type <> 'voice_sample' OR char_length(content) BETWEEN 400 AND 700)
);

CREATE INDEX IF NOT EXISTS knowledge_vault_cosine_idx
    ON knowledge_vault USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS knowledge_vault_session_idx ON knowledge_vault (session_id);

CREATE TABLE IF NOT EXISTS rejection_archive (
    session_id text PRIMARY KEY,
    title text NOT NULL,
    meeting_type text NOT NULL,
    confidence_score double precision CHECK (confidence_score BETWEEN 0 AND 1),
    summary text NOT NULL,
    reason text NOT NULL,
    archived_at timestamptz NOT NULL DEFAULT now()
);

-- Serialize changes to one session and publish all of its chunks together.
CREATE OR REPLACE FUNCTION apply_ingestion(decision jsonb)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    session_key text := decision->>'session_id';
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(session_key, 0));
    IF decision ? 'chunks' THEN
        INSERT INTO knowledge_vault (id, session_id, stream_type, content, metadata, embedding)
        SELECT session_key || ':' || (chunk->>'key'), session_key,
               chunk->>'stream_type', chunk->>'content', chunk->'metadata',
               (chunk->>'embedding')::vector(1024)
        FROM jsonb_array_elements(decision->'chunks') AS rows(chunk)
        ON CONFLICT (id) DO UPDATE SET
            content = EXCLUDED.content, metadata = EXCLUDED.metadata, embedding = EXCLUDED.embedding;

        DELETE FROM knowledge_vault
        WHERE session_id = session_key AND id NOT IN (
            SELECT session_key || ':' || (chunk->>'key')
            FROM jsonb_array_elements(decision->'chunks') AS rows(chunk)
        );
        DELETE FROM rejection_archive WHERE session_id = session_key;
    ELSE
        INSERT INTO rejection_archive (session_id, title, meeting_type, confidence_score, summary, reason)
        VALUES (session_key, decision->>'title', decision->>'meeting_type',
                (decision->>'confidence_score')::double precision, decision->>'summary', decision->>'reason')
        ON CONFLICT (session_id) DO UPDATE SET
            title = EXCLUDED.title, meeting_type = EXCLUDED.meeting_type,
            confidence_score = EXCLUDED.confidence_score, summary = EXCLUDED.summary,
            reason = EXCLUDED.reason, archived_at = now();
        -- A newly rejected revision must never remain in the searchable store.
        DELETE FROM knowledge_vault WHERE session_id = session_key;
    END IF;
END;
$$;
