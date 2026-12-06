/*
  Warnings:

  - Added the required column `conversationId` to the `AgentMessage` table without a default value. This is not possible if the table is not empty.

*/
-- CreateTable
CREATE TABLE "AgentConversation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '새 대화',
    "summary" TEXT,
    "summarizedUntilMessageId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastMessageAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentConversation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AgentToolLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "messageId" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "argsJson" TEXT NOT NULL DEFAULT '{}',
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "ms" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentToolLog_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "AgentMessage" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AgentMemory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT,
    "userId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "searchText" TEXT NOT NULL DEFAULT '',
    "sourceConversationId" TEXT,
    "sourceMessageId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "lastUsedAt" DATETIME
);

-- CreateTable
CREATE TABLE "SearchConfig" (
    "workspaceId" TEXT NOT NULL PRIMARY KEY,
    "qdrantUrl" TEXT,
    "qdrantApiKeyEnc" TEXT,
    "qdrantApiKeyLast4" TEXT,
    "collection" TEXT NOT NULL DEFAULT 'mento_tasks',
    "defaultMode" TEXT NOT NULL DEFAULT 'hybrid',
    "sourceTask" BOOLEAN NOT NULL DEFAULT true,
    "sourceChecklist" BOOLEAN NOT NULL DEFAULT true,
    "sourceComment" BOOLEAN NOT NULL DEFAULT true,
    "tokenizer" TEXT NOT NULL DEFAULT 'ko_bigram',
    "candidates" INTEGER NOT NULL DEFAULT 50,
    "tasksVersion" INTEGER NOT NULL DEFAULT 0,
    "memoriesVersion" INTEGER NOT NULL DEFAULT 0,
    "denseDimension" INTEGER,
    "denseModel" TEXT,
    "lastIndexedAt" DATETIME,
    "lastError" TEXT,
    "updatedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SearchConfig_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SearchOutbox" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "kind" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "op" TEXT NOT NULL,
    "taskId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" DATETIME
);

-- CreateTable
CREATE TABLE "SearchIndexState" (
    "pointId" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "taskId" TEXT,
    "textHash" TEXT NOT NULL,
    "hasDense" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" DATETIME NOT NULL
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AgentMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "conversationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "model" TEXT,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "AgentConversation" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AgentMessage_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_AgentMessage" ("content", "createdAt", "id", "model", "projectId", "role", "userId") SELECT "content", "createdAt", "id", "model", "projectId", "role", "userId" FROM "AgentMessage";
DROP TABLE "AgentMessage";
ALTER TABLE "new_AgentMessage" RENAME TO "AgentMessage";
CREATE INDEX "AgentMessage_conversationId_createdAt_idx" ON "AgentMessage"("conversationId", "createdAt");
CREATE INDEX "AgentMessage_projectId_userId_createdAt_idx" ON "AgentMessage"("projectId", "userId", "createdAt");
CREATE TABLE "new_ReindexJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "reason" TEXT NOT NULL DEFAULT 'manual',
    "error" TEXT,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "processed" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL DEFAULT 0,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_ReindexJob" ("createdAt", "finishedAt", "id", "processed", "startedAt", "status", "total") SELECT "createdAt", "finishedAt", "id", "processed", "startedAt", "status", "total" FROM "ReindexJob";
DROP TABLE "ReindexJob";
ALTER TABLE "new_ReindexJob" RENAME TO "ReindexJob";
CREATE TABLE "new_Workspace" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "memoryEnabled" BOOLEAN NOT NULL DEFAULT true,
    "agentSettingsUpdatedAt" DATETIME,
    "agentSettingsUpdatedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Workspace" ("createdAt", "id", "name", "updatedAt") SELECT "createdAt", "id", "name", "updatedAt" FROM "Workspace";
DROP TABLE "Workspace";
ALTER TABLE "new_Workspace" RENAME TO "Workspace";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "AgentConversation_projectId_userId_lastMessageAt_idx" ON "AgentConversation"("projectId", "userId", "lastMessageAt");

-- CreateIndex
CREATE INDEX "AgentToolLog_messageId_idx" ON "AgentToolLog"("messageId");

-- CreateIndex
CREATE INDEX "AgentMemory_workspaceId_userId_scope_idx" ON "AgentMemory"("workspaceId", "userId", "scope");

-- CreateIndex
CREATE INDEX "AgentMemory_projectId_scope_idx" ON "AgentMemory"("projectId", "scope");

-- CreateIndex
CREATE INDEX "SearchOutbox_processedAt_id_idx" ON "SearchOutbox"("processedAt", "id");

-- CreateIndex
CREATE INDEX "SearchIndexState_kind_refId_idx" ON "SearchIndexState"("kind", "refId");

-- CreateIndex
CREATE INDEX "SearchIndexState_hasDense_idx" ON "SearchIndexState"("hasDense");
