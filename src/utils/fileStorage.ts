import crypto from "crypto";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { Request } from "express";
import { env } from "../config/env";
import { prisma } from "../config/prisma";

function isR2Configured(): boolean {
  return Boolean(
    env.R2_ACCOUNT_ID.trim() &&
      env.R2_ACCESS_KEY_ID.trim() &&
      env.R2_SECRET_ACCESS_KEY.trim() &&
      env.R2_BUCKET_NAME.trim()
  );
}

function getSupabaseStorageConfig(): { url: string; key: string; bucket: string } | null {
  const url = env.SUPABASE_URL.trim().replace(/\/+$/, "");
  const key = (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY).trim();
  const bucket = (env.SUPABASE_STORAGE_BUCKET || "ga-hrms-files").trim();
  if (!url || !key || !bucket) return null;
  return { url, key, bucket };
}

function createR2Client(): S3Client {
  return new S3Client({
    region: "auto",
    endpoint: `https://${env.R2_ACCOUNT_ID.trim()}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env.R2_ACCESS_KEY_ID.trim(),
      secretAccessKey: env.R2_SECRET_ACCESS_KEY.trim(),
    },
  });
}

export function signFileId(fileId: string, expUnixSeconds?: number): string {
  const payload = expUnixSeconds
    ? `ga-hrms-file:${fileId}:${expUnixSeconds}`
    : `ga-hrms-file:${fileId}`;
  return crypto
    .createHmac("sha256", env.JWT_SECRET)
    .update(payload)
    .digest("hex")
    .slice(0, 24);
}

export function verifyFileSignature(fileId: string, sig: string, expParam?: string): boolean {
  if (!sig || !expParam) return false;
  const exp = Number(expParam);
  if (!Number.isFinite(exp) || Math.floor(Date.now() / 1000) > exp) {
    return false;
  }
  const expected = signFileId(fileId, exp);
  if (expected.length !== sig.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig));
}

export function buildPublicApiFileUrl(req: Request, fileId: string, ttlSeconds = 3600): string {
  const proto = req.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.protocol || "http";
  const host = req.get("x-forwarded-host")?.split(",")[0]?.trim() || req.get("host") || `localhost:${env.PORT}`;
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = signFileId(fileId, exp);
  return `${proto}://${host}/api/onboarding/files/${fileId}?exp=${exp}&sig=${sig}`;
}

export async function saveUploadedOnboardingFile(params: {
  req: Request;
  employeeId: string;
  fileName: string;
  mimeType: string;
  dataUrl: string;
  folderPrefix?: string;
}): Promise<{ id: string; url: string; r2Key: string | null; sizeBytes: number }> {
  const base64Match = /^data:([^;]+);base64,(.+)$/i.exec(params.dataUrl.trim());
  const rawBase64 = base64Match ? base64Match[2] : params.dataUrl.trim();
  const detectedMime = base64Match?.[1] || params.mimeType || "application/octet-stream";

  const buffer = Buffer.from(rawBase64, "base64");
  const maxBytes = 5 * 1024 * 1024;
  if (buffer.byteLength === 0) {
    throw new Error("Uploaded file is empty.");
  }
  if (buffer.byteLength > maxBytes) {
    throw new Error("File exceeds the 5 MB limit.");
  }

  let r2Key: string | null = null;
  let storedBase64 = rawBase64;

  const supabaseCfg = !isR2Configured() ? getSupabaseStorageConfig() : null;
  if (isR2Configured()) {
    const safeName = params.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const prefix = params.folderPrefix || "onboarding";
    r2Key = `${prefix}/${params.employeeId}/${Date.now()}-${safeName}`;
    const s3 = createR2Client();
    await s3.send(
      new PutObjectCommand({
        Bucket: env.R2_BUCKET_NAME.trim(),
        Key: r2Key,
        Body: buffer,
        ContentType: detectedMime,
      })
    );
    storedBase64 = "";
  } else if (supabaseCfg) {
    const safeName = params.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const prefix = params.folderPrefix || "onboarding";
    r2Key = `${prefix}/${params.employeeId}/${Date.now()}-${safeName}`;
    const uploadRes = await fetch(
      `${supabaseCfg.url}/storage/v1/object/${encodeURIComponent(supabaseCfg.bucket)}/${r2Key}`,
      {
        method: "POST",
        headers: {
          apikey: supabaseCfg.key,
          Authorization: `Bearer ${supabaseCfg.key}`,
          "Content-Type": detectedMime,
          "x-upsert": "true",
        },
        signal: AbortSignal.timeout(15000),
        body: buffer,
      }
    );
    if (!uploadRes.ok) {
      const errText = await uploadRes.text().catch(() => "");
      throw new Error(`Supabase Storage upload failed (${uploadRes.status}): ${errText || uploadRes.statusText}`);
    }
    storedBase64 = "";
  }

  const stored = await prisma.storedFile.create({
    data: {
      employeeId: params.employeeId,
      fileName: params.fileName,
      mimeType: detectedMime,
      sizeBytes: buffer.byteLength,
      dataBase64: storedBase64,
      r2Key,
    },
  });

  const url =
    r2Key && env.R2_PUBLIC_URL.trim()
      ? `${env.R2_PUBLIC_URL.trim().replace(/\/+$/, "")}/${r2Key}`
      : buildPublicApiFileUrl(params.req, stored.id);

  return {
    id: stored.id,
    url,
    r2Key,
    sizeBytes: buffer.byteLength,
  };
}

export async function readStoredOnboardingFile(fileId: string): Promise<{
  employeeId: string | null;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
} | null> {
  const file = await prisma.storedFile.findUnique({ where: { id: fileId } });
  if (!file) return null;

  if (file.dataBase64) {
    return {
      employeeId: file.employeeId,
      fileName: file.fileName,
      mimeType: file.mimeType,
      buffer: Buffer.from(file.dataBase64, "base64"),
    };
  }

  if (file.r2Key && isR2Configured()) {
    const s3 = createR2Client();
    const res = await s3.send(
      new GetObjectCommand({
        Bucket: env.R2_BUCKET_NAME.trim(),
        Key: file.r2Key,
      })
    );
    if (!res.Body) return null;
    const chunks: Buffer[] = [];
    for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
      chunks.push(Buffer.from(chunk));
    }
    return {
      employeeId: file.employeeId,
      fileName: file.fileName,
      mimeType: file.mimeType,
      buffer: Buffer.concat(chunks),
    };
  }

  const supabaseCfg = !isR2Configured() ? getSupabaseStorageConfig() : null;
  if (file.r2Key && supabaseCfg) {
    const downloadRes = await fetch(
      `${supabaseCfg.url}/storage/v1/object/authenticated/${encodeURIComponent(supabaseCfg.bucket)}/${file.r2Key}`,
      {
        headers: {
          apikey: supabaseCfg.key,
          Authorization: `Bearer ${supabaseCfg.key}`,
        },
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!downloadRes.ok) return null;
    const arrayBuf = await downloadRes.arrayBuffer();
    return {
      employeeId: file.employeeId,
      fileName: file.fileName,
      mimeType: file.mimeType,
      buffer: Buffer.from(arrayBuf),
    };
  }

  return null;
}

