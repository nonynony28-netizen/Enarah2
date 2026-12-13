// file name: api/save-user.js

import { MongoClient } from "mongodb";
import { uploadSingleImage } from "../lib/multer.js";
import { processAndUploadImage, uploadVideoToR2 } from "../lib/r2.js";
import {
  processCommittedWirePriceUpdate,
  handleWireAlertsPost,
} from "../lib/wireAlerts.js";
import { applySecurityHeaders, sanitizeString, verifyAdminPassword } from "../lib/security.js";

// =====================================
// MongoDB Cache
// =====================================
let cachedClient = null;
let cachedDb = null;

const BASELINE_WIRE_PRICES = {
  "1.5": 245,
  "2.5": 375,
  "4.0": 585,
  "6.0": 845,
  "10.0": 1490,
  "16.0": 2320,
  "25.0": 3650,
};

function parseWirePricesFromRecord(doc) {
  if (!doc) return null;
  const candidateStrings = [doc.phone, doc.rawPhone].filter(
    (v) => typeof v === "string" && v.trim()
  );
  for (const str of candidateStrings) {
    try {
      const parsed = JSON.parse(str);
      if (parsed && parsed.prices && typeof parsed.prices === "object") {
        return parsed.prices;
      }
    } catch (_) {
      // ignore invalid JSON
    }
  }
  return null;
}

async function connectToDatabase() {
  if (cachedClient && cachedDb) {
    return {
      client: cachedClient,
      db: cachedDb,
    };
  }

  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error("MONGODB_URI is missing");
  }

  const client = new MongoClient(uri);

  await client.connect();

  const db = client.db("my_app_database");

  cachedClient = client;
  cachedDb = db;

  return {
    client,
    db,
  };
}

function runMiddleware(req, res, fn) {
  return new Promise((resolve, reject) => {
    fn(req, res, (result) => {
      if (result instanceof Error) return reject(result);
      return resolve(result);
    });
  });
}

export const config = {
  api: {
    bodyParser: false, // Disable default bodyParser for multipart FormData support
  },
};

// In-memory rate limiting per IP address (Protects MongoDB Atlas from Spam & Rate-Limit Attacks)
const ipCache = new Map();
const RATE_LIMIT_WINDOW = 60 * 1000; // 1 minute
const MAX_REQUESTS_PER_WINDOW = 30;

function isRateLimited(clientIp) {
  const now = Date.now();
  const userRequests = ipCache.get(clientIp) || [];
  const validRequests = userRequests.filter(
    (timestamp) => now - timestamp < RATE_LIMIT_WINDOW
  );

  if (validRequests.length >= MAX_REQUESTS_PER_WINDOW) {
    return true;
  }

  validRequests.push(now);
  ipCache.set(clientIp, validRequests);
  return false;
}

// =====================================
// API Handler
// =====================================
export default async function handler(req, res) {
  applySecurityHeaders(res);
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, x-admin-token, x-admin-password, x-subscriber-token, X-Idempotency-Key"
  );

  const clientIp =
    req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown";
  if (req.method === "POST" && isRateLimited(clientIp)) {
    return res.status(429).json({
      success: false,
      error: "Too Many Requests. Please wait a minute before trying again.",
    });
  }

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method === "GET") {
    return res.status(200).json({
      success: true,
      message: "API is working. Use POST to save data.",
      endpoint: "/api/save-user",
      method: "POST",
    });
  }

  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      error: "Method Not Allowed",
    });
  }

  try {
    // 1. Run Multer for multipart form data if present
    const contentType = req.headers["content-type"] || "";
    if (contentType.includes("multipart/form-data")) {
      try {
        await runMiddleware(req, res, uploadSingleImage);
      } catch (err) {
        console.warn("Multer notice:", err.message);
      }
    } else if (contentType.includes("application/json")) {
      // Collect raw JSON stream when bodyParser is disabled
      if (
        !req.body ||
        typeof req.body !== "object" ||
        Object.keys(req.body).length === 0
      ) {
        const rawBody = await new Promise((resolve) => {
          let chunks = [];
          req.on("data", (chunk) => chunks.push(chunk));
          req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
          req.on("error", () => resolve("{}"));
        });
        try {
          req.body = JSON.parse(rawBody || "{}");
        } catch (_) {
          req.body = {};
        }
      }
    }

    const body = req.body || {};

    // Route Smart Wire Price Alert POST operations (upsert, delete, test-push)
    if (
      body.type === "wire_alert" ||
      body.action === "upsert" ||
      body.action === "delete" ||
      body.action === "test-push"
    ) {
      return await handleWireAlertsPost(req, res, body, connectToDatabase);
    }

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const email =
      typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const type =
      typeof body.type === "string" ? body.type.trim().toLowerCase() : "user";
    const rawPhone =
      typeof body.phone === "string"
        ? body.phone.trim()
        : body.phone
        ? String(body.phone)
        : "";
    const description =
      typeof body.description === "string" ? body.description.trim() : "";
    const category =
      typeof body.category === "string" ? body.category.trim() : "";
    const videoUrl =
      typeof body.videoUrl === "string" ? body.videoUrl.trim() : "";
    const priceStr = typeof body.price === "string" ? body.price.trim() : "";
    const discountPriceStr =
      typeof body.discountPrice === "string" ? body.discountPrice.trim() : "";

    const price = priceStr ? parseFloat(priceStr) : undefined;
    const discountPrice = discountPriceStr
      ? parseFloat(discountPriceStr)
      : undefined;

    const ALLOWED_PUBLISH_STATUSES = new Set(["published", "draft", "archived"]);
    const rawPublishStatus =
      typeof body.publishStatus === "string"
        ? body.publishStatus.trim().toLowerCase()
        : "";
    const publishStatus = ALLOWED_PUBLISH_STATUSES.has(rawPublishStatus)
      ? rawPublishStatus
      : "published";

    const ALLOWED_WORKFLOW_STATUSES = new Set([
      "NEW",
      "REVIEWED",
      "CONTACTED",
      "WAITING",
      "COMPLETED",
      "ARCHIVED",
      "new",
      "reviewed",
      "contacted",
      "waiting",
      "completed",
      "archived",
    ]);
    const rawWorkflowStatus =
      typeof body.status === "string" ? body.status.trim() : "";
    const workflowStatus = ALLOWED_WORKFLOW_STATUSES.has(rawWorkflowStatus)
      ? rawWorkflowStatus.toUpperCase()
      : "NEW";

    const internalNotes =
      typeof body.internalNotes === "string"
        ? sanitizeString(body.internalNotes).slice(0, 2000)
        : "";
    const verified =
      body.verified === true || body.verified === "true";

    const isWirePriceCommit =
      email === "admin_wire_prices@app.local" || type === "wire_prices";
    const isGameRewardsCommit =
      email === "admin_game_rewards@app.local" || type === "game_rewards";
    const isVideoAssetCommit =
      email === "admin_hero_video@app.local" ||
      email === "admin_secondary_video@app.local" ||
      type === "hero_video" ||
      type === "secondary_video";
    const isCmsAdminEntity =
      type === "media_asset" ||
      type === "brand" ||
      type === "promotion" ||
      type === "activity_log" ||
      type === "seo_config" ||
      type === "admin_settings" ||
      email === "admin_seo_config@app.local" ||
      email === "admin_settings@app.local";
    const isGameLeaderboard =
      email.startsWith("game_hero_") || type === "game_leaderboard";
    const isAdminAction =
      type === "product" ||
      type === "project" ||
      isWirePriceCommit ||
      isGameRewardsCommit ||
      isVideoAssetCommit ||
      isCmsAdminEntity;
    if (isAdminAction) {
      const auth = verifyAdminPassword(req);
      if (!auth.ok) {
        return res.status(auth.status).json({
          success: false,
          error: auth.error,
        });
      }
    }

    if (!name || !email) {
      return res.status(400).json({
        success: false,
        error: "name and email are required",
      });
    }

    // Process and upload files automatically to Cloudflare R2 if attached, or accept Media Center URLs
    let imageUrl = typeof body.imageUrl === "string" ? body.imageUrl.trim() : "";
    let finalVideoUrl = videoUrl;

    if (req.files) {
      if (req.files.image && req.files.image[0]) {
        const uploadedImgUrl = await processAndUploadImage(
          req.files.image[0].buffer,
          type === "brand" ? "brands" : "products"
        );
        if (uploadedImgUrl) {
          imageUrl = imageUrl ? `${imageUrl}, ${uploadedImgUrl}` : uploadedImgUrl;
        }
      }
      if (req.files.video && req.files.video[0]) {
        finalVideoUrl = await uploadVideoToR2(
          req.files.video[0].buffer,
          req.files.video[0].mimetype
        );
      }
    }

    const { db } = await connectToDatabase();

    // في حال رفع فيديو للواجهة أو الفيديو الثاني أو تحديث السيو/الإعدادات: نقوم بحذف السجلات القديمة
    if (
      email === "admin_hero_video@app.local" ||
      email === "admin_secondary_video@app.local" ||
      email === "admin_seo_config@app.local" ||
      email === "admin_settings@app.local" ||
      type === "hero_video" ||
      type === "secondary_video" ||
      type === "seo_config" ||
      type === "admin_settings"
    ) {
      await db.collection("users").deleteMany({
        $or: [{ email }, { type }],
      });
    }

    // Retrieve previous committed wire prices before inserting a new wire price commit
    let previousWirePrices = null;
    if (isWirePriceCommit) {
      const latestWireRecord = await db
        .collection("users")
        .find({ email: "admin_wire_prices@app.local" })
        .sort({ createdAt: -1, _id: -1 })
        .limit(1)
        .next();
      previousWirePrices = parseWirePricesFromRecord(latestWireRecord) || {
        ...BASELINE_WIRE_PRICES,
      };
    }

    let phoneField = rawPhone;
    if (isGameLeaderboard && rawPhone) {
      try {
        const latestRewardDoc = await db
          .collection("users")
          .find({ email: "admin_game_rewards@app.local" })
          .sort({ createdAt: -1, _id: -1 })
          .limit(1)
          .next();
        let couponsActive = false;
        if (latestRewardDoc) {
          const rewardStr = latestRewardDoc.rawPhone || latestRewardDoc.phone || "{}";
          const rewardParsed = JSON.parse(rewardStr);
          const cfg = rewardParsed.config || {};
          couponsActive = cfg.isEnabled === true && cfg.v8AdminConfigured === true;
        }
        const lbParsed = JSON.parse(rawPhone);
        if (!couponsActive && lbParsed && typeof lbParsed === "object") {
          delete lbParsed.rewardClaimed;
          delete lbParsed.couponCode;
        }
        phoneField = JSON.stringify(lbParsed);
      } catch (_) {
        phoneField = rawPhone;
      }
    } else if (
      type !== "contact" &&
      type !== "quote_request" &&
      type !== "activity_log" &&
      !isWirePriceCommit &&
      !isGameRewardsCommit &&
      !email.includes("@analytics.local")
    ) {
      let existingRawJson = {};
      if (rawPhone && rawPhone.startsWith("{")) {
        try { existingRawJson = JSON.parse(rawPhone); } catch {}
      }
      const phoneData = {
        ...existingRawJson,
        imageUrl: imageUrl || existingRawJson.imageUrl || "",
        videoUrl: finalVideoUrl || existingRawJson.videoUrl || "",
        description: description || existingRawJson.description || "",
        type,
        category: category || existingRawJson.category || "",
        price: price !== undefined ? price : existingRawJson.price,
        discountPrice: discountPrice !== undefined ? discountPrice : existingRawJson.discountPrice,
        publishStatus,
        ...(type === "brand" ? { verified, origin: sanitizeString(String(body.origin || existingRawJson.origin || "")).slice(0, 80) } : {}),
        ...(type === "promotion"
          ? {
              active: body.active !== false && body.active !== "false" && existingRawJson.active !== false,
              startDate: sanitizeString(String(body.startDate || existingRawJson.startDate || "")).slice(0, 40),
              endDate: sanitizeString(String(body.endDate || existingRawJson.endDate || "")).slice(0, 40),
              couponCode: sanitizeString(String(body.couponCode || existingRawJson.couponCode || "")).slice(0, 40),
              discountType: sanitizeString(String(body.discountType || existingRawJson.discountType || "percent")).slice(0, 20),
              discountValue: Number(body.discountValue ?? existingRawJson.discountValue) || 0,
              associatedProducts: Array.isArray(body.associatedProducts)
                ? body.associatedProducts
                : Array.isArray(existingRawJson.associatedProducts)
                ? existingRawJson.associatedProducts
                : [],
            }
          : {}),
        ...(type === "media_asset"
          ? {
              mediaKind: finalVideoUrl && !imageUrl ? "video" : "image",
              originalSize: Number(body.originalSize) || undefined,
              compressedSize: Number(body.compressedSize) || undefined,
              width: Number(body.width) || existingRawJson.width || undefined,
              height: Number(body.height) || existingRawJson.height || undefined,
              duration: Number(body.duration) || existingRawJson.duration || undefined,
              mimeType: typeof body.mimeType === "string" ? body.mimeType.slice(0, 60) : undefined,
              alt: typeof body.alt === "string" ? sanitizeString(body.alt).slice(0, 160) : name,
            }
          : {}),
      };
      phoneField = JSON.stringify(phoneData);
    }

    const newUser = {
      type: isWirePriceCommit ? "wire_prices" : type,
      name: sanitizeString(name).slice(0, 120),
      email: sanitizeString(email).slice(0, type === "contact" ? 2500 : 180),
      phone: phoneField,
      rawPhone,
      projectType: sanitizeString(String(body.projectType || "")).slice(0, 100),
      buildingStage: sanitizeString(String(body.buildingStage || "")).slice(0, 100),
      city: sanitizeString(String(body.city || "")).slice(0, 80),
      notes: sanitizeString(String(body.notes || "")).slice(0, 1500),
      internalNotes,
      publishStatus,
      ...(type === "brand" ? { verified } : {}),
      status: workflowStatus,
      createdAt: new Date(),
    };

    const result = await db.collection("users").insertOne(newUser);

    // Trigger Smart Wire Price Alert Evaluation on committed wire price updates
    let alertTriggerSummary = null;
    if (isWirePriceCommit) {
      try {
        const committedPrices = parseWirePricesFromRecord(newUser);
        if (committedPrices) {
          alertTriggerSummary = await processCommittedWirePriceUpdate(
            db,
            previousWirePrices || BASELINE_WIRE_PRICES,
            committedPrices,
            String(result.insertedId)
          );
        }
      } catch (alertErr) {
        console.error("Wire price alert trigger error:", alertErr);
      }
    }

    return res.status(201).json({
      success: true,
      message:
        type === "product"
          ? "Product saved successfully"
          : "User saved successfully",
      insertedId: result.insertedId,
      imageUrl,
      videoUrl: finalVideoUrl,
      ...(alertTriggerSummary ? { alertTriggerSummary } : {}),
    });
  } catch (error) {
    console.error("MongoDB Save Error:", error);
    return res.status(500).json({
      success: false,
      error: "Internal Server Error",
    });
  }
}
