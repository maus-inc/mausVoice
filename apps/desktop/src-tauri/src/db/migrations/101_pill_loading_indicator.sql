-- Loading indicator for the native pill. The accepted values are listed in
-- `PILL_LOADING_INDICATOR_VALUES` (domain/preferences.rs). `verbatim`, the
-- sweeping bar, is the default for every existing user.
--
-- The column default keeps every row that predates this step valid without a
-- rewrite. Values outside the accept-list are normalised on write and on read.
ALTER TABLE user_preferences
ADD COLUMN pill_loading_indicator TEXT NOT NULL DEFAULT 'verbatim';
