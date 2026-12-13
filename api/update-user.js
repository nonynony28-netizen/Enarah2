// file name: api/update-user.js

import { MongoClient, ObjectId } from "mongodb";
import { uploadSingleImage } from "../lib/multer.js";
import { processAndUploadImage, deleteImageFromR2 } from "../lib/r2.js";
import { applySecurityHeaders, sanitizeString, verifyAdminPassword } from "../lib/security.js";

let cachedClient = null;
let cachedDb = null;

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
    bodyParser: false,
  },
};

export default async function handler(req, res) {
  applySecurityHeaders(res);
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, POST, PUT, OPTIONS"
  );
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, x-admin-token, x-admin-password"
  );

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method === "GET") {
    return res.status(200).json({
      success: true,
      message: "Update API is working. Use POST or PUT to update data.",
      endpoint: "/api/update-user",
      method: "POST",
      required_fields: ["id", "name"],
    });
  }

  if (req.method !== "POST" && req.method !== "PUT") {
    return res.status(405).json({
      success: false,
      error: "Method Not Allowed",
    });
  }

  const auth = verifyAdminPassword(req);
  if (!auth.ok) {
    return res.status(auth.status).json({
      success: false,
      error: auth.error,
    });
  }

  try {
    const contentType = req.headers["content-type"] || "";
    if (contentType.includes("application/json")) {
      if (!req.body || typeof req.body !== "object" || Object.keys(req.body).length === 0) {
        const rawBody = await new Promise((resolve) => {
          let chunks = [];
          req.on("data", (chunk) => chunks.push(chunk));
          req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
          req.on("error", () => resolve("{}"));
        });
        try {
          req.body = JSON.parse(rawBody || "{}");
        } catch {
          req.body = {};
        }
      }
    } else {
      try {
        await runMiddleware(req, res, uploadSingleImage);
      } catch (err) {
        console.warn("Multer notice:", err.message);
      }
    }

    const body = req.body || {};

    const id = typeof body.id === "string" ? body.id.trim() : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";

    const phone = typeof body.phone === "string" ? body.phone.trim() : "";
    let incomingPhoneData = {};
    if (phone) {
      try {
        incomingPhoneData = JSON.parse(phone);
      } catch {}
    }

    const description = incomingPhoneData.description || (typeof body.description === "string" ? body.description.trim() : "");
    const category = incomingPhoneData.category || (typeof body.category === "string" ? body.category.trim() : "");
    const videoUrl = incomingPhoneData.videoUrl || (typeof body.videoUrl === "string" ? body.videoUrl.trim() : "");
    
    // Parse numeric values for pricing (without inventory/stock fields)
    const priceRaw = incomingPhoneData.price !== undefined ? incomingPhoneData.price : body.price;
    const discountPriceRaw = incomingPhoneData.discountPrice !== undefined ? incomingPhoneData.discountPrice : body.discountPrice;

    const price = priceRaw !== "" && priceRaw !== undefined ? parseFloat(priceRaw) : undefined;
    const discountPrice = discountPriceRaw !== "" && discountPriceRaw !== undefined ? parseFloat(discountPriceRaw) : undefined;

    const ALLOWED_PUBLISH = new Set(["published", "draft", "archived"]);
    const rawPublishStatus =
      typeof (incomingPhoneData.publishStatus ?? body.publishStatus) === "string"
        ? String(incomingPhoneData.publishStatus ?? body.publishStatus).trim().toLowerCase()
        : "";
    const publishStatus = ALLOWED_PUBLISH.has(rawPublishStatus) ? rawPublishStatus : undefined;

    const ALLOWED_WORKFLOW = new Set(["NEW", "REVIEWED", "CONTACTED", "WAITING", "COMPLETED", "ARCHIVED"]);
    const rawStatus = typeof body.status === "string" ? body.status.trim().toUpperCase() : "";
    const status = ALLOWED_WORKFLOW.has(rawStatus) ? rawStatus : undefined;

    const internalNotes =
      body.internalNotes !== undefined
        ? sanitizeString(String(body.internalNotes)).slice(0, 2000)
        : undefined;
    const verified =
      body.verified !== undefined
        ? body.verified === true || body.verified === "true"
        : incomingPhoneData.verified !== undefined
        ? Boolean(incomingPhoneData.verified)
        : undefined;

    if (!id || !ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        error: "Valid MongoDB ID is required",
      });
    }

    const { db } = await connectToDatabase();
    const existingItem = await db.collection("users").findOne({ _id: new ObjectId(id) });
    if (!existingItem) {
      return res.status(404).json({
        success: false,
        error: "Item not found",
      });
    }

    let existingPhoneData = {};
    try {
      existingPhoneData = JSON.parse(existingItem.phone || "{}");
    } catch {}

    let imageUrl =
      incomingPhoneData.imageUrl !== undefined
        ? incomingPhoneData.imageUrl
        : typeof body.imageUrl === "string"
        ? body.imageUrl.trim()
        : existingPhoneData.imageUrl || "";

    const uploadedFile = req.file || (req.files && req.files.image && req.files.image[0]);
    // If a new image file is provided in update form:
    if (uploadedFile) {
      // 1. Delete old image from R2
      if (existingPhoneData.imageUrl) {
        await deleteImageFromR2(existingPhoneData.imageUrl);
      }
      // 2. Process and upload new image to R2
      imageUrl = await processAndUploadImage(uploadedFile.buffer, "products");
    }

    const existingType = (existingItem.type || "").toLowerCase();
    const isInquiryOrQuote = existingType === "contact" || existingType === "quote_request";

    const updateData = {
      updatedAt: new Date(),
    };
    if (name) updateData.name = sanitizeString(name).slice(0, 120);
    if (publishStatus !== undefined) updateData.publishStatus = publishStatus;
    if (status !== undefined) updateData.status = status;
    if (internalNotes !== undefined) updateData.internalNotes = internalNotes;
    if (verified !== undefined) updateData.verified = verified;

    if (!isInquiryOrQuote) {
      const updatedPhoneData = {
        ...existingPhoneData,
        ...(incomingPhoneData && typeof incomingPhoneData === "object" ? incomingPhoneData : {}),
        imageUrl,
        description: incomingPhoneData.description !== undefined ? incomingPhoneData.description : description || existingPhoneData.description,
        category: incomingPhoneData.category !== undefined ? incomingPhoneData.category : category || existingPhoneData.category,
        videoUrl: incomingPhoneData.videoUrl !== undefined ? incomingPhoneData.videoUrl : videoUrl || existingPhoneData.videoUrl,
        alt: incomingPhoneData.alt !== undefined ? incomingPhoneData.alt : existingPhoneData.alt,
        price: price !== undefined ? price : existingPhoneData.price,
        discountPrice: discountPrice !== undefined ? discountPrice : existingPhoneData.discountPrice,
        ...(publishStatus !== undefined ? { publishStatus } : {}),
        ...(verified !== undefined ? { verified } : {}),
      };
      delete updatedPhoneData.stockStatus;
      delete updatedPhoneData.stockQty;

      const serializedPhone = JSON.stringify(updatedPhoneData);
      updateData.phone = serializedPhone;
      if (existingItem.rawPhone) updateData.rawPhone = serializedPhone;
    }

    await db.collection("users").updateOne(
      { _id: new ObjectId(id) },
      { $set: updateData }
    );

    return res.status(200).json({
      success: true,
      message: "Item updated successfully",
      updatedId: id,
      imageUrl,
    });
  } catch (error) {
    console.error("MongoDB Update Error:", error);
    return res.status(500).json({
      success: false,
      error: "Internal Server Error",
    });
  }
}
