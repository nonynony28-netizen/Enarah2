// Endpoint: /api/health
// فحص حالة وسلامة النظام وقاعدة البيانات (System & Database Health Check)

import { MongoClient } from 'mongodb'
import { applySecurityHeaders } from '../lib/security.js'

let cachedClient = null
let cachedDb = null

async function connectToDatabase() {
  if (cachedClient && cachedDb) {
    return { client: cachedClient, db: cachedDb }
  }

  const uri = process.env.MONGODB_URI
  if (!uri) throw new Error('MONGODB_URI is missing')

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 })
  await client.connect()
  const db = client.db('my_app_database')

  cachedClient = client
  cachedDb = db
  return { client, db }
}

export default async function handler(req, res) {
  applySecurityHeaders(res)
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token, x-admin-password')
  res.setHeader('Cache-Control', 'no-store')

  if (req.method === 'OPTIONS') return res.status(200).end()

  const startTime = Date.now()
  const r2Configured = Boolean(
    process.env.CLOUDFLARE_R2_ACCOUNT_ID &&
    process.env.CLOUDFLARE_R2_ACCESS_KEY_ID &&
    process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY &&
    process.env.CLOUDFLARE_R2_PUBLIC_URL
  )

  try {
    const { db } = await connectToDatabase()
    // فحص ping سريع لقاعدة البيانات
    await db.command({ ping: 1 })
    const dbLatencyMs = Date.now() - startTime

    return res.status(200).json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      responseTimeMs: dbLatencyMs,
      services: {
        website: {
          status: 'operational',
        },
        database: {
          status: 'connected',
          latencyMs: dbLatencyMs,
        },
        api: {
          status: 'operational',
          nodeVersion: process.version,
        },
        r2: {
          status: r2Configured ? 'connected' : 'not_configured',
          configured: r2Configured,
        }
      }
    })
  } catch (err) {
    const dbLatencyMs = Date.now() - startTime
    return res.status(503).json({
      status: 'critical',
      timestamp: new Date().toISOString(),
      responseTimeMs: dbLatencyMs,
      services: {
        website: {
          status: 'operational',
        },
        database: {
          status: 'disconnected',
          latencyMs: dbLatencyMs,
          error: 'Connection timeout or cluster unreachable'
        },
        api: {
          status: 'degraded',
          nodeVersion: process.version,
        },
        r2: {
          status: r2Configured ? 'connected' : 'not_configured',
          configured: r2Configured,
        }
      }
    })
  }
}
