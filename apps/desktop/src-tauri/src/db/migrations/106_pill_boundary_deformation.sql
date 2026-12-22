-- Whether the native pill deforms against the window edges it meets.
--
-- On by default: the feature is the new behaviour, so every existing row and every
-- row written by a client that does not know this column keeps it. Turning it off
-- returns the pill to its pre-feature shape, which is a visual change only -- the
-- pill still drags, still clamps at the monitor edge, and still clicks.
--
-- The monitor-seam squish is a separate, older effect and is not covered by this.
ALTER TABLE user_preferences
ADD COLUMN pill_boundary_deformation BOOLEAN NOT NULL DEFAULT TRUE;
