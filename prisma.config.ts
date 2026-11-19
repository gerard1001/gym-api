import "dotenv/config";
import { defineConfig, env } from "prisma/config";

// Only the Prisma CLI (migrate, studio, db pull) uses this URL; the app connects through
// DATABASE_URL in src/prisma/client-factory.ts. Migrations need a real session, so behind a
// transaction pooler (e.g. Supabase port 6543) set DIRECT_URL to the direct / session-mode URL.
export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    url: process.env.DIRECT_URL || env("DATABASE_URL"),
  },
});
