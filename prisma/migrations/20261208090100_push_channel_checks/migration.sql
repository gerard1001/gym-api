-- PUSH is only for sent messages: reminder rules and consents stay WhatsApp / SMS.
-- (Separate migration: a new enum value can't be used in the transaction that adds it.)
ALTER TABLE "reminder_rules" ADD CONSTRAINT "reminder_rules_channel_not_push" CHECK ("channel" <> 'PUSH');
ALTER TABLE "member_consents" ADD CONSTRAINT "member_consents_channel_not_push" CHECK ("channel" <> 'PUSH');
