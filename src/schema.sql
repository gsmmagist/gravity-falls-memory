CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY,
  login text NOT NULL UNIQUE CHECK (login ~ '^[a-z0-9_]{3,20}$'),
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_id uuid NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE TABLE IF NOT EXISTS games (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  board text[] NOT NULL CHECK (cardinality(board) = 12),
  matched int[] NOT NULL DEFAULT '{}',
  first_card int CHECK (first_card BETWEEN 0 AND 11),
  attempts int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 15),
  revision int NOT NULL DEFAULT 0 CHECK (revision >= 0),
  score int NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 690),
  status text NOT NULL DEFAULT 'playing' CHECK (status IN ('playing', 'won', 'lost', 'abandoned')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE UNIQUE INDEX IF NOT EXISTS games_one_active ON games(user_id) WHERE status = 'playing';
CREATE INDEX IF NOT EXISTS games_user_latest ON games(user_id, created_at DESC);
