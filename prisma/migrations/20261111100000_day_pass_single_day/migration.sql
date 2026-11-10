-- A day pass always starts and ends on the same day.
ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_day_pass_chk" CHECK ("pricingKind" <> 'DAY_PASS' OR "endDate" = "startDate");
