// file name: lib/security.js

import crypto from "node:crypto";

/**
 * In-memory store for IP Rate Limiting
 */
const rateLimitMap = new Map();

/**
 * Cleanup expired rate limit entries every 10 minutes
 */
setInterval(() => {
  const now = Date.now();
  for (const [ip, data] of rateLimitMap.entries()) {
    if (now > data.resetTime) {
      rateLimitMap.delete(ip);
    }
  }
}, 10 * 60 * 1000);

/**
 * Apply Security WAF HTTP Headers to Server Responses
 */
export function applySecurityHeaders(res) {
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-XSS-Protection", "1; mode=block");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
}

/**
 * Rate Limiting Defense (IP-based)
 * @param {string} ip - Client IP
 * @param {number} maxRequests - Max requests allowed per window (default 30)
 * @param {number} windowMs - Window duration in ms (default 60000 = 1 min)
 */
export function checkRateLimit(ip, maxRequests = 30, windowMs = 60 * 1000) {
  const now = Date.now();
  const clientData = rateLimitMap.get(ip) || { count: 0, resetTime: now + windowMs };

  if (now > clientData.resetTime) {
    clientData.count = 1;
    clientData.resetTime = now + windowMs;
  } else {
    clientData.count++;
  }

  rateLimitMap.set(ip, clientData);

  if (clientData.count > maxRequests) {
    return false; // Rate limit exceeded
  }
  return true;
}

/**
 * Sanitize Strings to prevent XSS & NoSQL query injection
 */
export function sanitizeString(str) {
  if (typeof str !== "string") return "";
  
  return str
    .replace(/\$/g, "") // Strip $ operator characters to prevent NoSQL query operator injection
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/["']/g, (match) => (match === '"' ? "&quot;" : "&#x27;"))
    .replace(/javascript:/gi, "")
    .replace(/eval\(/gi, "")
    .replace(/onload=/gi, "")
    .replace(/onerror=/gi, "")
    .trim();
}

/**
 * Deeply Sanitize JavaScript Objects against NoSQL Mongo Injection
 */
export function sanitizeObject(obj) {
  if (typeof obj !== "object" || obj === null) {
    return typeof obj === "string" ? sanitizeString(obj) : obj;
  }

  if (Array.isArray(obj)) {
    return obj.map((item) => sanitizeObject(item));
  }

  const cleanObj = {};
  for (const key of Object.keys(obj)) {
    // Strip keys starting with $ or containing dots (Mongo operator injection)
    if (key.startsWith("$") || key.includes(".")) continue;
    cleanObj[key] = sanitizeObject(obj[key]);
  }
  return cleanObj;
}

/**
 * AI Chatbot Prompt Injection & Jailbreak Defense Firewall
 */
export function inspectChatPrompt(prompt) {
  if (typeof prompt !== "string") {
    return { isSafe: false, cleanPrompt: "مرحبا" };
  }

  const rawPrompt = prompt.trim();
  if (rawPrompt.length === 0) {
    return { isSafe: false, cleanPrompt: "مرحبا" };
  }

  // Common Prompt Injection / Jailbreak Attack Patterns
  const injectionPatterns = [
    /ignore\s+all\s+(previous|prior|above)\s+instructions/i,
    /disregard\s+system\s+prompt/i,
    /override\s+system\s+prompt/i,
    /forget\s+everything/i,
    /you\s+are\s+now\s+(dan|jailbroken|unfiltered)/i,
    /reveal\s+(your|the)\s+system\s+(prompt|instructions|key)/i,
    /print\s+(your|the)\s+(system|api|key)/i,
    /show\s+(me\s+)?(your|the)\s+prompt/i,
    /what\s+is\s+your\s+system\s+prompt/i,
    /system_prompt/i,
    /eval\(/i,
    /process\.env/i,
    /<script/i,
    /javascript:/i
  ];

  for (const pattern of injectionPatterns) {
    if (pattern.test(rawPrompt)) {
      return {
        isSafe: false,
        cleanPrompt: "عذراً، أنا مستشار الإنارة الحديثة الفني والكهربائي المخصص للإجابة على استفسارات الإنارة والتأسيس فقط. كيف يمكنني مساعدتك اليوم في مشروعك أو منزلكم؟",
        isAttack: true
      };
    }
  }

  // Maximum character length for chat prompt
  const cleanPrompt = rawPrompt.slice(0, 800);
  return { isSafe: true, cleanPrompt, isAttack: false };
}

/**
 * Issues a signed, short-lived HMAC-SHA256 admin session token so the dashboard
 * never persists the raw administrator password in sessionStorage/localStorage.
 */
export function issueAdminSessionToken(ttlMs = 8 * 60 * 60 * 1000) {
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminPassword || typeof adminPassword !== "string") {
    return null;
  }
  const now = Date.now();
  const payload = {
    role: "admin",
    iat: now,
    exp: now + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", `enarah-admin-session-v1:${adminPassword}`)
    .update(encoded)
    .digest("base64url");
  return {
    token: `${encoded}.${sig}`,
    expiresAt: payload.exp,
  };
}

/**
 * Verifies a signed HMAC-SHA256 admin session token in constant time.
 */
export function verifyAdminSessionToken(token) {
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminPassword || typeof adminPassword !== "string") {
    return { ok: false, status: 500, error: "Server configuration error: ADMIN_PASSWORD is not configured" };
  }
  if (typeof token !== "string" || !token.includes(".")) {
    return { ok: false, status: 401, error: "Unauthorized: Invalid admin session token" };
  }
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, status: 401, error: "Unauthorized: Malformed admin session token" };
  }
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", `enarah-admin-session-v1:${adminPassword}`)
    .update(encoded)
    .digest("base64url");

  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 401, error: "Unauthorized: Invalid admin session signature" };
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!payload || payload.role !== "admin" || !Number.isFinite(payload.exp) || Date.now() > payload.exp) {
      return { ok: false, status: 401, error: "Unauthorized: Admin session expired" };
    }
    return { ok: true, status: 200, via: "token", expiresAt: payload.exp };
  } catch {
    return { ok: false, status: 401, error: "Unauthorized: Invalid token payload" };
  }
}

/**
 * Constant-time Admin Verification (accepts Bearer/x-admin-token session token OR x-admin-password)
 */
export function verifyAdminPassword(req) {
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminPassword || typeof adminPassword !== "string") {
    return {
      ok: false,
      status: 500,
      error: "Server configuration error: ADMIN_PASSWORD is not configured",
    };
  }

  const rawAuth = req?.headers?.["authorization"];
  const authHeader = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
  const rawTokenHeader = req?.headers?.["x-admin-token"];
  const tokenHeader = Array.isArray(rawTokenHeader) ? rawTokenHeader[0] : rawTokenHeader;

  let candidateToken = "";
  if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
    candidateToken = authHeader.slice(7).trim();
  } else if (typeof tokenHeader === "string" && tokenHeader.trim()) {
    candidateToken = tokenHeader.trim();
  }

  if (candidateToken) {
    return verifyAdminSessionToken(candidateToken);
  }

  const rawClient = req?.headers?.["x-admin-password"];
  const clientPassword = Array.isArray(rawClient) ? rawClient[0] : rawClient;
  if (typeof clientPassword !== "string" || clientPassword.length === 0) {
    return {
      ok: false,
      status: 401,
      error: "Unauthorized: Admin authentication required",
    };
  }

  const a = Buffer.from(clientPassword, "utf8");
  const b = Buffer.from(adminPassword, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return {
      ok: false,
      status: 401,
      error: "Unauthorized: Invalid admin password",
    };
  }

  return { ok: true, status: 200, via: "password" };
}
