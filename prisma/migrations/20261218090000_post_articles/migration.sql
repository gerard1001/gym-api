-- Posts become articles: rich-text content (clean HTML) and a cover photo.
ALTER TABLE "gym_posts" ADD COLUMN "content" TEXT NOT NULL DEFAULT '',
ADD COLUMN "coverPath" TEXT;

-- The old plain text becomes paragraphs (blank line = new paragraph, line break kept), escaped.
UPDATE "gym_posts" SET "content" = '<p>' || replace(
    regexp_replace(
      replace(replace(replace(btrim(replace(replace("body", E'\r\n', E'\n'), E'\r', E'\n'), E' \n\t'), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'),
      E'\n{2,}', '</p><p>', 'g'),
    E'\n', '<br>') || '</p>'
WHERE btrim("body") <> '';

ALTER TABLE "gym_posts" DROP COLUMN "body";
