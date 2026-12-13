// Endpoint: /api/track-event
// استقبال وتخزين وتحليل أحداث التحويل والزيارات (Conversion & Behavior Tracking)

import { MongoClient } from 'mongodb'
import { applySecurityHeaders, checkRateLimit, sanitizeString, verifyAdminPassword } from '../lib/security.js'
import { ensureDatabaseIndexes } from '../lib/dbIndexes.js'

let cachedClient = null
let cachedDb = null

async function connectToDatabase() {
  if (cachedClient && cachedDb) {
    return { client: cachedClient, db: cachedDb }
  }

  const uri = process.env.MONGODB_URI
  if (!uri) {
    throw new Error('MONGODB_URI is missing')
  }

  const client = new MongoClient(uri)
  await client.connect()
  const db = client.db('my_app_database')

  cachedClient = client
  cachedDb = db
  return { client, db }
}

export default async function handler(req, res) {
  applySecurityHeaders(res)
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token, x-admin-password')

  if (req.method === 'OPTIONS') {
    return res.status(200).end()
  }

  const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'anonymous'

  // 1. تسجيل حدث تحويل جديد (POST)
  if (req.method === 'POST') {
    if (!checkRateLimit(clientIp, 120, 60 * 1000)) {
      return res.status(429).json({ success: false, message: 'Too many analytics requests' })
    }

    try {
      let payload = req.body;
      if (typeof payload === 'string') {
        try { payload = JSON.parse(payload); } catch (_) {}
      }
      if (!payload || typeof payload !== 'object' || !payload.eventName) {
        const rawBody = await new Promise((resolve) => {
          let chunks = [];
          req.on('data', (chunk) => chunks.push(chunk));
          req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
          req.on('error', () => resolve(''));
        });
        if (rawBody) {
          try { payload = JSON.parse(rawBody); } catch (_) {}
        }
      }

      if (!payload || !payload.eventName) {
        return res.status(400).json({ success: false, message: 'Invalid payload' })
      }

      const { db } = await connectToDatabase()
      void ensureDatabaseIndexes(db)
      const analyticsCollection = db.collection('analytics_events')

      const eventDocument = {
        eventName: sanitizeString(String(payload.eventName)),
        properties: typeof payload.properties === 'object' ? payload.properties : {},
        url: sanitizeString(String(payload.url || '')),
        landingPage: sanitizeString(String(payload.landingPage || '')),
        referrer: sanitizeString(String(payload.referrer || '')),
        sessionId: sanitizeString(String(payload.sessionId || '')),
        visitorId: sanitizeString(String(payload.visitorId || '')),
        deviceType: payload.deviceType || 'unknown',
        browser: sanitizeString(String(payload.browser || 'unknown')),
        os: sanitizeString(String(payload.os || 'unknown')),
        utm: typeof payload.utm === 'object' ? payload.utm : {},
        createdAt: new Date(),
        timestamp: payload.timestamp || Date.now()
      }

      await analyticsCollection.insertOne(eventDocument)
      return res.status(200).json({ success: true })
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message })
    }
  }

  // 2. استعراض إحصائيات التحويل للمشرف في لوحة التحكم (GET - يتطلب مصادقة المشرف)
  if (req.method === 'GET') {
    const auth = verifyAdminPassword(req)
    if (!auth.ok) {
      return res.status(auth.status).json({ success: false, error: auth.error })
    }
    res.setHeader('Cache-Control', 'private, no-store')
    try {
      const { db } = await connectToDatabase()
      void ensureDatabaseIndexes(db)
      const analyticsCollection = db.collection('analytics_events')

      // دعم الفلترة بالأيام أو بنطاق زمني مخصص بتوقيت ليبيا (UTC+2)
      let startDateObj = null;
      let endDateObj = null;
      const startParam = typeof req.query.startDate === 'string' ? req.query.startDate.trim() : '';
      const endParam = typeof req.query.endDate === 'string' ? req.query.endDate.trim() : '';
      const dateRe = /^\d{4}-\d{2}-\d{2}$/;

      if (dateRe.test(startParam) && dateRe.test(endParam)) {
        startDateObj = new Date(`${startParam}T00:00:00.000+02:00`);
        endDateObj = new Date(`${endParam}T23:59:59.999+02:00`);
      }

      const days = Math.max(1, Math.min(365, parseInt(req.query.days || '30', 10) || 30));
      if (!startDateObj || Number.isNaN(startDateObj.getTime()) || !endDateObj || Number.isNaN(endDateObj.getTime())) {
        endDateObj = new Date();
        startDateObj = new Date(endDateObj.getTime() - days * 24 * 60 * 60 * 1000);
      }

      const filter = { createdAt: { $gte: startDateObj, $lte: endDateObj } }

      // حساب مقاييس التحويل الرئيسية
      const [
        totalEvents,
        pageViews,
        whatsappClicks,
        phoneClicks,
        contactSubmits,
        quoteRequests,
        productViews,
        projectViews,
        heroCtaClicks,
        uniqueVisitorsArr,
        uniqueSessionsArr,
        topReferrers,
        devices,
        rawVitalEvents,
        topCampaigns
      ] = await Promise.all([
        analyticsCollection.countDocuments(filter),
        analyticsCollection.countDocuments({ ...filter, eventName: 'page_view' }),
        analyticsCollection.countDocuments({ ...filter, eventName: 'whatsapp_click' }),
        analyticsCollection.countDocuments({ ...filter, eventName: 'phone_click' }),
        analyticsCollection.countDocuments({ ...filter, eventName: 'contact_form_submitted' }),
        analyticsCollection.countDocuments({ ...filter, eventName: 'quote_request_submitted' }),
        analyticsCollection.countDocuments({ ...filter, eventName: 'product_viewed' }),
        analyticsCollection.countDocuments({ ...filter, eventName: 'project_viewed' }),
        analyticsCollection.countDocuments({ ...filter, eventName: 'hero_cta_clicked' }),
        analyticsCollection.distinct('visitorId', filter),
        analyticsCollection.distinct('sessionId', filter),
        analyticsCollection.aggregate([
          { $match: filter },
          { $group: { _id: '$referrer', count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $limit: 8 }
        ]).toArray(),
        analyticsCollection.aggregate([
          { $match: filter },
          { $group: { _id: '$deviceType', count: { $sum: 1 } } }
        ]).toArray(),
        analyticsCollection.find(
          { ...filter, eventName: 'web_vital' },
          { projection: { 'properties.name': 1, 'properties.value': 1, 'properties.rating': 1, deviceType: 1, createdAt: 1 } }
        ).sort({ createdAt: -1 }).limit(3000).toArray(),
        analyticsCollection.aggregate([
          { $match: { ...filter, 'utm.source': { $exists: true, $ne: '' } } },
          { $group: {
              _id: { source: '$utm.source', campaign: '$utm.campaign' },
              count: { $sum: 1 }
          }},
          { $sort: { count: -1 } },
          { $limit: 6 }
        ]).toArray()
      ]);

      const uniqueVisitors = uniqueVisitorsArr.filter(Boolean).length;
      const uniqueSessions = uniqueSessionsArr.filter(Boolean).length;

      const totalConversions = whatsappClicks + phoneClicks + contactSubmits + quoteRequests
      const conversionRate = uniqueSessions > 0 ? ((totalConversions / uniqueSessions) * 100).toFixed(1) : '0.0'

      // حساب p75 الفعلي وتوزيع الجودة وتفصيل الأجهزة لكل مؤشر Web Vital حقيقي بدون تلفيق
      const vitalBuckets = new Map();
      for (const ev of rawVitalEvents) {
        const name = ev?.properties?.name;
        const val = Number(ev?.properties?.value);
        if (!name || !Number.isFinite(val)) continue;
        if (!vitalBuckets.has(name)) {
          vitalBuckets.set(name, {
            _id: name,
            values: [],
            sum: 0,
            goodSamples: 0,
            needsImprovementSamples: 0,
            poorSamples: 0,
            devices: { mobile: [], desktop: [] },
            lastUpdated: ev.createdAt || null
          });
        }
        const bucket = vitalBuckets.get(name);
        bucket.values.push(val);
        bucket.sum += val;
        const rating = ev?.properties?.rating;
        if (rating === 'good') bucket.goodSamples++;
        else if (rating === 'needs-improvement') bucket.needsImprovementSamples++;
        else if (rating === 'poor') bucket.poorSamples++;
        if (ev.deviceType === 'mobile') bucket.devices.mobile.push(val);
        else bucket.devices.desktop.push(val);
        if (ev.createdAt && (!bucket.lastUpdated || new Date(ev.createdAt) > new Date(bucket.lastUpdated))) {
          bucket.lastUpdated = ev.createdAt;
        }
      }

      const calcP75 = (arr) => {
        if (!arr || arr.length === 0) return null;
        const sorted = [...arr].sort((a, b) => a - b);
        const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.75) - 1);
        return sorted[idx];
      };

      const vitals = Array.from(vitalBuckets.values())
        .sort((a, b) => a._id.localeCompare(b._id))
        .map((b) => ({
          _id: b._id,
          samplesCount: b.values.length,
          avgValue: b.values.length > 0 ? b.sum / b.values.length : null,
          p75: calcP75(b.values),
          goodSamples: b.goodSamples,
          needsImprovementSamples: b.needsImprovementSamples,
          poorSamples: b.poorSamples,
          mobileP75: calcP75(b.devices.mobile),
          mobileSamples: b.devices.mobile.length,
          desktopP75: calcP75(b.devices.desktop),
          desktopSamples: b.devices.desktop.length,
          lastUpdated: b.lastUpdated
        }));

      return res.status(200).json({
        success: true,
        data: {
          periodDays: days,
          periodStart: startDateObj.toISOString(),
          periodEnd: endDateObj.toISOString(),
          generatedAt: new Date().toISOString(),
          summary: {
            uniqueVisitors,
            uniqueSessions,
            totalEvents,
            pageViews,
            totalConversions,
            conversionRate: `${conversionRate}%`,
            whatsappClicks,
            phoneClicks,
            contactSubmits,
            quoteRequests,
            productViews,
            projectViews,
            heroCtaClicks
          },
          topReferrers,
          devices,
          vitals,
          topCampaigns
        }
      })
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message })
    }
  }

  return res.status(405).json({ success: false, message: 'Method Not Allowed' })
}
