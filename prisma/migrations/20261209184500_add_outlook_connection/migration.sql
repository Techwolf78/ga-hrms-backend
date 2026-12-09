-- CreateTable
CREATE TABLE IF NOT EXISTS "OutlookConnection" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "userId" TEXT,
    "email" TEXT NOT NULL,
    "displayName" TEXT,
    "accessToken" TEXT NOT NULL,
    "refreshToken" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "scope" TEXT,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OutlookConnection_pkey" PRIMARY KEY ("id")
);

