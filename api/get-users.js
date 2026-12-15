// file name: api/get-users.js

import { MongoClient } from "mongodb";
import { handleWireAlertsGet } from "../lib/wireAlerts.js";
import {
  applySecurityHeaders,
  checkRateLimit,
  issueAdminSessionToken,
  verifyAdminPassword,
} from "../lib/security.js";
import { ensureDatabaseIndexes } from "../lib/dbIndexes.js";

// =====================================
// MongoDB Connection Cache
// =====================================
let cachedClient = null;
let cachedDb = null;

async function connectToDatabase() {
  // إعادة استخدام الاتصال إذا كان موجود
  if (cachedClient && cachedDb) {
    return {
      client: cachedClient,
      db: cachedDb,
    };
  }

  // التحقق من متغير البيئة
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error("MONGODB_URI is missing");
  }

  // إنشاء الاتصال
  const client = new MongoClient(uri);

  await client.connect();

  // اسم قاعدة البيانات
  const db = client.db("my_app_database");

  // تخزين الاتصال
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
  // =====================================
  // CORS
  // =====================================
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, x-admin-token, x-admin-password, x-subscriber-token"
  );

  // Preflight
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  // GET فقط
  if (req.method !== "GET") {
    return res.status(405).json({
      success: false,
      error: "Method Not Allowed",
    });
  }

  try {
    // Route Wire Alert GET actions (?action=vapid-public-key or ?action=my-subscriptions)
    const urlObj = new URL(req.url, "http://localhost");
    const action = urlObj.searchParams.get("action");
    if (action === "vapid-public-key" || action === "my-subscriptions") {
      return await handleWireAlertsGet(req, res, connectToDatabase);
    }

    const scope = urlObj.searchParams.get("scope") || "";

    // التحقق من صلاحية كلمة مرور المسؤول أو التوكن الموقع مع حماية ضد هجمات التخمين
    const auth = verifyAdminPassword(req);
    const isAuthenticated = auth.ok;
    const rawPasswordHeader = req.headers["x-admin-password"];
    const clientIp = String(
      req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown"
    )
      .split(",")[0]
      .trim();

    if (rawPasswordHeader && !isAuthenticated) {
      const allowed = checkRateLimit(`admin_login:${clientIp}`, 10, 15 * 60 * 1000);
      if (!allowed) {
        res.setHeader("Vary", "x-admin-password, Authorization, x-admin-token");
        res.setHeader("Cache-Control", "private, no-store");
        return res.status(429).json({
          success: false,
          isAdmin: false,
          error: "Too many failed login attempts. Please wait 15 minutes.",
        });
      }
    }

    res.setHeader("Vary", "x-admin-password, Authorization, x-admin-token");

    // الفصل التام بين واجهة الإدارة والواجهة العامة:
    // أي طلب بدون scope=public ودون توثيق مسؤول يرد بـ 401 Unauthorized ولا يكشف أي سجلات
    if (!isAuthenticated && scope !== "public") {
      res.setHeader("Cache-Control", "private, no-store");
      return res.status(auth.status === 500 ? 500 : 401).json({
        success: false,
        isAdmin: false,
        error: auth.error || "Unauthorized: Admin authentication required",
      });
    }

    // الاتصال بقاعدة البيانات بعد اجتياز التحقق أو عند طلب النطاق العام المفلتر
    const { db } = await connectToDatabase();
    void ensureDatabaseIndexes(db);

    if (!isAuthenticated && scope === "public") {
      const typeParam = urlObj.searchParams.get("type") || "";
      const isSettingsOnly = typeParam === "admin_settings";
      res.setHeader(
        "Cache-Control",
        isSettingsOnly
          ? "public, s-maxage=5, stale-while-revalidate=15"
          : "public, s-maxage=30, stale-while-revalidate=60"
      );

      const SYSTEM_SENTINEL_EMAILS = new Set([
        "admin_wire_prices@app.local",
        "admin_game_rewards@app.local",
        "admin_hero_video@app.local",
        "admin_secondary_video@app.local",
        "admin_settings@app.local",
        "admin_seo_config@app.local",
      ]);

      const queryFilter = isSettingsOnly
        ? {
            $or: [
              { type: "admin_settings" },
              { email: "admin_settings@app.local" },
            ],
          }
        : {
            $or: [
              {
                type: {
                  $in: [
                    "product",
                    "project",
                    "wire_prices",
                    "game_rewards",
                    "hero_video",
                    "secondary_video",
                    "brand",
                    "promotion",
                    "admin_settings",
                    "seo_config",
                    null,
                  ],
                },
              },
              { type: { $exists: false } },
            ],
            publishStatus: { $nin: ["draft", "archived"] },
            email: { $not: /@analytics\.local$/i },
          };

      const users = await db
        .collection("users")
        .find(queryFilter)
        .sort({ createdAt: -1 })
        .limit(isSettingsOnly ? 1 : 300)
        .toArray();

      let latestGameRewardSeen = false;
      const sanitizedPublicData = [];

      for (const item of users) {
        const email = typeof item.email === "string" ? item.email.trim().toLowerCase() : "";
        const isSentinel = SYSTEM_SENTINEL_EMAILS.has(email);

        // استبعاد السجلات الخاصة أو القديمة التي لا تحمل type صريحاً وليست JSON عاماً
        if (!item.type && !isSentinel) {
          const phoneStr = typeof item.phone === "string" ? item.phone.trim() : "";
          if (!phoneStr.startsWith("{")) continue;
        }

        // استبعاد السجلات المخفية أو المؤرشفة داخل JSON
        let parsedPhone = null;
        const rawPhoneStr = typeof item.rawPhone === "string" && item.rawPhone.trim()
          ? item.rawPhone
          : typeof item.phone === "string"
          ? item.phone
          : "";
        if (rawPhoneStr.trim().startsWith("{")) {
          try {
            parsedPhone = JSON.parse(rawPhoneStr);
          } catch {}
        }

        if (
          parsedPhone &&
          (parsedPhone.publishStatus === "draft" || parsedPhone.publishStatus === "archived")
        ) {
          continue;
        }
        if (parsedPhone && parsedPhone.type === "promotion" && parsedPhone.active === false) {
          continue;
        }

        if (email === "admin_game_rewards@app.local" || item.type === "game_rewards") {
          if (latestGameRewardSeen) continue;
          latestGameRewardSeen = true;
        }

        let cleanPhone = item.phone;
        if (email === "admin_game_rewards@app.local" || item.type === "game_rewards") {
          const cfg = (parsedPhone && parsedPhone.config) || {};
          const enabled = cfg.isEnabled === true && cfg.v8AdminConfigured === true;
          cleanPhone = JSON.stringify({
            type: "game_rewards",
            config: enabled
              ? cfg
              : {
                  isEnabled: false,
                  rewardType: "no_reward",
                  couponCode: "",
                  discountTitle: "",
                  discountDetails: "",
                  giftItemName: "",
                  giftInstructions: "",
                  victoryMsg:
                    cfg.victoryMsg ||
                    "أنت بطل أسطوري حقيقي للإنارة! لقد عبرت المراحل الخمس وهزمت ملك الظلام الكهربائي بنجاح تام.",
                },
          });
        }

        let normalizedType = item.type;
        if (!normalizedType) {
          if (email === "admin_wire_prices@app.local") normalizedType = "wire_prices";
          else if (email === "admin_game_rewards@app.local") normalizedType = "game_rewards";
          else if (email === "admin_hero_video@app.local") normalizedType = "hero_video";
          else if (email === "admin_secondary_video@app.local") normalizedType = "secondary_video";
          else if (email === "admin_settings@app.local") normalizedType = "admin_settings";
          else if (email === "admin_seo_config@app.local") normalizedType = "seo_config";
          else if (parsedPhone && parsedPhone.type) normalizedType = parsedPhone.type;
          else normalizedType = "product";
        }

        sanitizedPublicData.push({
          _id: item._id,
          type: normalizedType,
          name: item.name,
          ...(isSentinel ? { email } : {}),
          phone: cleanPhone,
          publishStatus: item.publishStatus || (parsedPhone && parsedPhone.publishStatus) || "published",
          verified: typeof item.verified === "boolean" ? item.verified : undefined,
          createdAt: item.createdAt,
        });
      }

      return res.status(200).json({
        success: true,
        scope: "public",
        count: sanitizedPublicData.length,
        data: sanitizedPublicData,
        isAdmin: false,
      });
    }

    // استجابة المسؤول الموثق بالكامل
    res.setHeader("Cache-Control", "private, no-store");
    const users = await db
      .collection("users")
      .find({})
      .sort({ createdAt: -1 })
      .limit(1000)
      .toArray();

    const formattedUsers = users.map((item) => ({
      ...item,
      type: item.type || "product",
    }));

    const sessionInfo = issueAdminSessionToken();

    return res.status(200).json({
      success: true,
      count: formattedUsers.length,
      data: formattedUsers,
      isAdmin: true,
      ...(sessionInfo ? { adminToken: sessionInfo.token, tokenExpiresAt: sessionInfo.expiresAt } : {}),
    });
  } catch (error) {
    console.error("MongoDB Fetch Error:", error);

    return res.status(500).json({
      success: false,
      error: "Internal Server Error",
    });
  }
}
