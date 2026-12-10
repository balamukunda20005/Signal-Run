-- When the game last sent the moves of a run still being played (POST /api/runs/:id/checkpoint).
-- A run that is never finished then counts as far as it got, instead of scoring 0.
ALTER TABLE runs ADD COLUMN checkpoint_at INTEGER;
