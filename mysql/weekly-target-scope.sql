ALTER TABLE weekly_targets
  DROP INDEX uq_weekly_targets_scope,
  ADD UNIQUE INDEX uq_weekly_targets_scope
    (_uq_weekly_targets_scope_0, product_id, _uq_weekly_targets_scope_2, year, month, week_number);
