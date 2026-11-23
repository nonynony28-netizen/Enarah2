// file path: lib/r2.js
import { S3Client, PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import sharp from "sharp";
import { v4 as uuidv4 } from "uuid";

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

/**
 * Process image buffer: resize max 1600px, convert to WebP 82% quality, and upload to Cloudflare R2
 * @param {Buffer} fileBuffer
 * @param {string} folder - Default 'products'
 * @returns {Promise<string>} Public image URL
 */
export async function processAndUploadImage(fileBuffer, folder = "products") {
  if (!fileBuffer) return null;

  // Compress & resize image using Sharp
  const processedBuffer = await sharp(fileBuffer)
    .resize({
      width: 1600,
      height: 1600,
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({ quality: 82 })
    .toBuffer();

  // Generate unique filename with UUID
  const fileKey = `${folder}/${uuidv4()}.webp`;

  // Upload to R2
  const s3Client = getR2Client();
  const uploadCommand = new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: fileKey,
    Body: processedBuffer,
    ContentType: "image/webp",
    CacheControl: "public, max-age=31536000, immutable",
  });

  await s3Client.send(uploadCommand);

  // Return public URL
  return `${R2_PUBLIC_URL}/${fileKey}`;
}

/**
 * Upload video file buffer directly to Cloudflare R2
 * @param {Buffer} fileBuffer
 * @param {string} mimeType
 * @returns {Promise<string>} Public video URL
 */
export async function uploadVideoToR2(fileBuffer, mimeType) {
  if (!fileBuffer) return null;

  let ext = "mp4";
  if (mimeType.includes("webm")) ext = "webm";
  else if (mimeType.includes("ogg")) ext = "ogg";
  else if (mimeType.includes("quicktime")) ext = "mov";

  const fileKey = `videos/${uuidv4()}.${ext}`;

  const s3Client = getR2Client();
  const uploadCommand = new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: fileKey,
    Body: fileBuffer,
    ContentType: mimeType,
    CacheControl: "public, max-age=31536000, immutable",
  });

  await s3Client.send(uploadCommand);
  return `${R2_PUBLIC_URL}/${fileKey}`;
}

/**
 * Delete image from Cloudflare R2 given its public URL
 * @param {string} imageUrl
 */
export async function deleteImageFromR2(imageUrl) {
  if (!R2_PUBLIC_URL || !imageUrl || !imageUrl.includes(R2_PUBLIC_URL)) return;

  try {
    const s3Client = getR2Client();
    const fileKey = imageUrl.replace(`${R2_PUBLIC_URL}/`, "");

    const deleteCommand = new DeleteObjectCommand({
      Bucket: R2_BUCKET_NAME,
      Key: fileKey,
    });

    await s3Client.send(deleteCommand);
    console.log(`Successfully deleted image from R2: ${fileKey}`);
  } catch (error) {
    console.error("Failed to delete image from Cloudflare R2:", error);
  }
}
