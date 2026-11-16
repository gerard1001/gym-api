-- A built-in message now has one row per language (was: one per gym).
DROP INDEX "message_templates_builtin_once";
CREATE UNIQUE INDEX "message_templates_builtin_once" ON "message_templates" ("tenantId", "key", "language") WHERE "key" <> 'CUSTOM';
