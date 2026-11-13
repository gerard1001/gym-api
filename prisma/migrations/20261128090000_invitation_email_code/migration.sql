-- AlterTable
ALTER TABLE "invitations" ADD COLUMN     "codeAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "codeExpiresAt" TIMESTAMPTZ(3),
ADD COLUMN     "codeHash" TEXT,
ADD COLUMN     "codeSends" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "codeSentAt" TIMESTAMPTZ(3);

