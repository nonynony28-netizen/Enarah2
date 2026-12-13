// file name: api/get-r2-upload-url.js

import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { v4 as uuidv4 } from "uuid";
import { applySecurityHeaders, verifyAdminPassword } from "../lib/security.js";

// Read environment variables strictly (no hardcoded R2 credentials in repository)
const R2_ACCOUNT_ID = process.env.CLOUDFLARE_R2_ACCOUNT_ID;
const R2_ACCESS_KEY_ID = process.env.CLOUDFLARE_R2_ACCESS_KEY_ID;
const R2_SECRET_ACCESS_KEY = process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY;
const R2_BUCKET_NAME = process.env.CLOUDFLARE_R2_BUCKET_NAME || "enarah-modern";
const R2_PUBLIC_URL = (process.env.CLOUDFLARE_R2_PUBLIC_URL || "").replace(/\/$/, "");

function getR2Client() {
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_PUBLIC_URL) {
    throw new Error("Cloudflare R2 environment variables are missing");
  }
  return new S3Client({
    region: "auto",
    endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
    },
  });
}

export default async function handler(req, res) {
  applySecurityHeaders(res);
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-admin-token, x-admin-password");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      error: "Method Not Allowed",
    });
  }

  try {
    const auth = verifyAdminPassword(req);
    if (!auth.ok) {
      return res.status(auth.status).json({
        success: false,
        error: auth.error,
      });
    }

    const s3Client = getR2Client();

    let body = req.body || {};
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch (e) {}
    }

    const fileType = typeof body.fileType === "string" ? body.fileType.toLowerCase().trim() : "image/webp";
    let ext = "webp";
    let folder = "images";
    if (fileType === "image/webp") ext = "webp";
    else if (fileType === "image/jpeg" || fileType === "image/jpg") ext = "jpg";
    else if (fileType === "image/png") ext = "png";
    else if (fileType === "video/mp4") { ext = "mp4"; folder = "videos"; }
    else if (fileType === "video/webm") { ext = "webm"; folder = "videos"; }
    else {
      return res.status(400).json({ success: false, error: "Unsupported fileType" });
    }

    const fileKey = `${folder}/${uuidv4()}.${ext}`;

    const command = new PutObjectCommand({
      Bucket: R2_BUCKET_NAME,
      Key: fileKey,
      ContentType: fileType,
      CacheControl: "public, max-age=31536000, immutable",
    });

    // Presigned upload URL valid for 15 minutes
    const uploadUrl = await getSignedUrl(s3Client, command, { expiresIn: 900 });
    const publicUrl = `${R2_PUBLIC_URL}/${fileKey}`;

    return res.status(200).json({
      success: true,
      uploadUrl,
      publicUrl,
      fileKey,
    });
  } catch (error) {
    console.error("Presigned URL Error:", error);
    return res.status(500).json({
      success: false,
      error: error.message || "Failed to generate presigned upload URL",
    });
  }
}
