-- AlterTable (WP2.9): scrypt hash written by the users hooks and the "Set password" action;
-- never selected by the users resource.
ALTER TABLE "User" ADD COLUMN     "passwordHash" TEXT;
