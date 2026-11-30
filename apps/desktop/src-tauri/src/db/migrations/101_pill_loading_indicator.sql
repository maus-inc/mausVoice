-- Loading indicator for the native pill: `verbatim` (the sweeping bar, the
-- default for every existing user) or `circular` (issue #412).
--
-- The column default keeps every row that predates this step valid without a
-- rewrite. Values outside the accept-list are normalised on write and on read.
ALTER TABLE user_preferences
ADD COLUMN pill_loading_indicator TEXT NOT NULL DEFAULT 'verbatim';
