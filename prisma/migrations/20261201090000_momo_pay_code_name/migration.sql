-- MoMo Pay (merchant code) gets its own registered name; momoName stays for the MoMo number.
-- Data only: copy the old shared name where a pay code is set.

-- Gyms' details for members (Tenant.paymentDetails).
UPDATE "tenants"
SET "paymentDetails" = "paymentDetails" || jsonb_build_object(
  'momoPayCodeName',
  CASE WHEN COALESCE("paymentDetails"->>'momoPayCode', '') <> '' THEN "paymentDetails"->'momoName' ELSE 'null'::jsonb END)
WHERE "paymentDetails" IS NOT NULL AND jsonb_typeof("paymentDetails") = 'object' AND NOT ("paymentDetails" ? 'momoPayCodeName');

-- How gyms pay GymPin (platform setting "saas", value.payTo).
UPDATE "platform_settings"
SET "value" = jsonb_set("value", '{payTo,momoPayCodeName}',
  CASE WHEN COALESCE("value"#>>'{payTo,momoPayCode}', '') <> '' THEN COALESCE("value"#>'{payTo,momoName}', 'null'::jsonb) ELSE 'null'::jsonb END)
WHERE "key" = 'saas' AND jsonb_typeof("value"->'payTo') = 'object' AND NOT ("value"->'payTo' ? 'momoPayCodeName');
