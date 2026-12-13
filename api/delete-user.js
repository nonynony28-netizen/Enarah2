// file name: api/delete-user.js

import { MongoClient, ObjectId } from "mongodb";
import { deleteImageFromR2 } from "../lib/r2.js";
import { applySecurityHeaders, verifyAdminPassword } from "../lib/security.js";

// =====================================
// MongoDB Cache
// =====================================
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

// =====================================
// API Handler
// =====================================
export default async function handler(req, res) {
  applySecurityHeaders(res);
  // CORS
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, DELETE, OPTIONS"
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
      message:
        "Delete API is working. Use DELETE method with MongoDB item ID.",
      endpoint: "/api/delete-user",
      method: "DELETE",
      required_body: {
        id: "MongoDB document _id",
      },
    });
  }

  if (req.method !== "DELETE") {
    return res.status(405).json({
      success: false,
      error: "Method Not Allowed",
    });
  }

  // Strict Server-Side Admin Password Check (constant-time, no bypass when omitted)
  const auth = verifyAdminPassword(req);
  if (!auth.ok) {
    return res.status(auth.status).json({
      success: false,
      error: auth.error,
    });
  }

  try {
    const { db } = await connectToDatabase();
    const { id } = req.body || {};

    if (!id || !ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        error: "Valid MongoDB ID is required",
      });
    }

    // 1. Retrieve the item first to get its image URL
    const itemToDelete = await db.collection("users").findOne({ _id: new ObjectId(id) });
    if (!itemToDelete) {
      return res.status(404).json({
        success: false,
        error: "Item not found",
      });
    }

    // 2. Delete associated R2 media ONLY if no other document still references that URL
    try {
      const phoneData = JSON.parse(itemToDelete.phone || "{}");
      const candidateUrls = [
        ...(typeof phoneData.imageUrl === "string"
          ? phoneData.imageUrl.split(",").map((u) => u.trim()).filter(Boolean)
          : []),
        ...(typeof phoneData.videoUrl === "string" && phoneData.videoUrl.trim()
          ? [phoneData.videoUrl.trim()]
          : []),
      ];

      for (const url of candidateUrls) {
        const escaped = url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const stillReferenced = await db.collection("users").findOne({
          _id: { $ne: itemToDelete._id },
          phone: { $regex: escaped },
        });
        if (!stillReferenced) {
          await deleteImageFromR2(url);
        }
      }
    } catch (e) {
      console.warn("Could not parse image URL for R2 cleanup:", e);
    }

    // 3. Delete item from MongoDB
    const result = await db.collection("users").deleteOne({
      _id: new ObjectId(id),
    });

    return res.status(200).json({
      success: true,
      message: "Item and associated Cloudflare R2 image deleted successfully",
      deletedId: id,
    });
  } catch (error) {
    console.error("MongoDB Delete Error:", error);

    return res.status(500).json({
      success: false,
      error: "Internal Server Error",
    });
  }
}
