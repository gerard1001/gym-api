-- Fuzzy search: typos ("Mugisa" → Mugisha), word order, accents ("Herve" → Hervé).
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- unaccent() is not IMMUTABLE (it depends on a dictionary setting), so it cannot be indexed
-- directly; this wrapper pins the dictionary.
CREATE OR REPLACE FUNCTION gympin_search_text(t text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT lower(public.unaccent('public.unaccent'::regdictionary, t)) $$;

CREATE INDEX IF NOT EXISTS "members_fullName_trgm" ON "members" USING gin (gympin_search_text("fullName") gin_trgm_ops);
