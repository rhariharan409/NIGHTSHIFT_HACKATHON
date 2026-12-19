import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";

export interface AuditEventInput {
  executionId: string;
  agentId: string;
  scenario?: string;
  actionType: string;
  actionName: string;
  targetPath?: string;
  status: "success" | "failure" | "pending" | "warning" | "info" | "error";
  durationMs?: number;
  evidenceHash?: string;
  exitCode?: number;
  error?: string | Error;
  metadata?: Record<string, any>;
}

export interface AuditEventRecord extends AuditEventInput {
  eventId: string;
  timestamp: string;
  error?: string;
  metadata?: Record<string, any>;
}

const SECRET_PATTERNS = /token|secret|password|auth|credential|api[-_]?key/i;

function sanitizeValue(key: string, value: any): any {
  if (typeof key === "string" && SECRET_PATTERNS.test(key)) {
    return "[REDACTED]";
  }
  if (value && typeof value === "object") {
    if (Array.isArray(value)) {
      return value.map((item, idx) => sanitizeValue(String(idx), item));
    }
    const sanitized: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      sanitized[k] = sanitizeValue(k, v);
    }
    return sanitized;
  }
  return value;
}

export class AuditLogger {
  private static instance: AuditLogger;
  private logFilePath: string;
  private writeQueue: Promise<void> = Promise.resolve();

  private constructor(logDirPath = ".omega/audit", logFileName = "audit-events.jsonl") {
    const resolvedDir = path.resolve(process.cwd(), logDirPath);
    if (!fs.existsSync(resolvedDir)) {
      fs.mkdirSync(resolvedDir, { recursive: true });
    }
    this.logFilePath = path.join(resolvedDir, logFileName);
  }

  public static getInstance(logDirPath?: string, logFileName?: string): AuditLogger {
    if (!AuditLogger.instance) {
      AuditLogger.instance = new AuditLogger(logDirPath, logFileName);
    }
    return AuditLogger.instance;
  }

  public async log(input: AuditEventInput): Promise<AuditEventRecord> {
    const eventId = crypto.randomUUID();
    const timestamp = new Date().toISOString();

    let serializedError: string | undefined;
    if (input.error instanceof Error) {
      serializedError = input.error.stack || input.error.message;
    } else if (typeof input.error === "string") {
      serializedError = input.error;
    }

    const sanitizedMetadata = input.metadata ? sanitizeValue("metadata", input.metadata) : undefined;

    const record: AuditEventRecord = {
      eventId,
      timestamp,
      executionId: input.executionId,
      agentId: input.agentId,
      scenario: input.scenario,
      actionType: input.actionType,
      actionName: input.actionName,
      targetPath: input.targetPath,
      status: input.status,
      durationMs: input.durationMs,
      evidenceHash: input.evidenceHash,
      exitCode: input.exitCode,
      error: serializedError,
      metadata: sanitizedMetadata
    };

    const line = JSON.stringify(record) + "\n";

    // Chain writes to ensure thread-safe / sequence-safe appending without interleaving
    const writeOperation = this.writeQueue.then(async () => {
  await fs.promises.appendFile(this.logFilePath, line, "utf8");
});

this.writeQueue = writeOperation.catch(() => {});

await writeOperation;

    await this.writeQueue;
    return record;
  }

  public logFilePathProperty(): string {
    return this.logFilePath;
  }
}

export async function emitAuditEvent(input: AuditEventInput): Promise<AuditEventRecord> {
  const logger = AuditLogger.getInstance();
  return logger.log(input);
}


