import { useEffect, useState } from 'react'
import { MessageCircle, Phone, Wrench } from 'lucide-react'

interface MaintenanceConfig {
  maintenanceMode: boolean
  maintenanceTitle: string
  maintenanceMessage: string
  maintenanceShowContact: boolean
  whatsapp: string
  phones: string
}

const DEFAULT_CONFIG: MaintenanceConfig = {
  maintenanceMode: false,
  maintenanceTitle: 'الموقع قيد التحديث حالياً',
  maintenanceMessage:
    'نعمل حالياً على تحديث وتطوير الموقع لتقديم تجربة أفضل لكم. سنعود للعمل قريباً بإذن الله.',
  maintenanceShowContact: true,
  whatsapp: '218916580068',
  phones: '+218 91 658 0068',
}

export default function MaintenanceGate() {
  const [config, setConfig] = useState<MaintenanceConfig>(DEFAULT_CONFIG)

  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 4000)

    const fetchMaintenanceStatus = async () => {
      try {
        const res = await fetch(
          'https://enarah2.vercel.app/api/get-users?scope=public&type=admin_settings',
          { signal: controller.signal }
        )
        if (!res.ok) return
        const data = await res.json()
        if (!data?.success || !Array.isArray(data.data) || data.data.length === 0) return

        const record =
          data.data.find(
            (item: any) =>
              item.type === 'admin_settings' || item.email === 'admin_settings@app.local'
          ) || data.data[0]
        if (!record) return

        const rawStr = typeof record.phone === 'string' ? record.phone : ''
        if (!rawStr.trim().startsWith('{')) return
        const parsed = JSON.parse(rawStr)

        setConfig({
          maintenanceMode: parsed.maintenanceMode === true,
          maintenanceTitle:
            typeof parsed.maintenanceTitle === 'string' && parsed.maintenanceTitle.trim()
              ? parsed.maintenanceTitle.trim()
              : DEFAULT_CONFIG.maintenanceTitle,
          maintenanceMessage:
            typeof parsed.maintenanceMessage === 'string' && parsed.maintenanceMessage.trim()
              ? parsed.maintenanceMessage.trim()
              : DEFAULT_CONFIG.maintenanceMessage,
          maintenanceShowContact: parsed.maintenanceShowContact !== false,
          whatsapp:
            typeof parsed.whatsapp === 'string' && parsed.whatsapp.trim()
              ? parsed.whatsapp.replace(/[^\d]/g, '') || DEFAULT_CONFIG.whatsapp
              : DEFAULT_CONFIG.whatsapp,
          phones:
            typeof parsed.phones === 'string' && parsed.phones.trim()
              ? parsed.phones.trim()
              : DEFAULT_CONFIG.phones,
        })
      } catch {
        // Fail-open: never lock the public site on network/timeout errors
      } finally {
        clearTimeout(timer)
      }
    }

    fetchMaintenanceStatus()

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const robotsMeta = document.querySelector('meta[name="robots"]')
    const prevOverflow = document.body.style.overflow

    if (config.maintenanceMode) {
      if (robotsMeta) robotsMeta.setAttribute('content', 'noindex, nofollow')
      document.body.style.overflow = 'hidden'
    } else {
      if (robotsMeta) robotsMeta.setAttribute('content', 'index, follow')
    }

    return () => {
      if (config.maintenanceMode) {
        if (robotsMeta) robotsMeta.setAttribute('content', 'index, follow')
        document.body.style.overflow = prevOverflow
      }
    }
  }, [config.maintenanceMode])

  if (!config.maintenanceMode) return null

  const primaryPhone =
    config.phones.split('/')[0]?.trim() || `+${config.whatsapp}`

  return (
    <div
      id="enarah-maintenance-overlay"
      dir="rtl"
      className="fixed inset-0 z-[99999] bg-[#06152b] text-white flex items-center justify-center p-5 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="maintenance-title"
    >
      <div className="max-w-lg w-full rounded-3xl bg-[#0d2342] border border-white/10 shadow-2xl p-7 sm:p-10 text-center">
        <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-blue-500/15 border border-blue-400/30 text-blue-300 mb-5">
          <Wrench className="w-8 h-8" />
        </div>

        <div className="text-xs font-bold tracking-wider text-blue-300 uppercase mb-2">
          ENARAH MODERN · الإنارة الحديثة
        </div>

        <h1
          id="maintenance-title"
          className="text-2xl sm:text-3xl font-extrabold text-white mb-4 leading-snug"
        >
          {config.maintenanceTitle}
        </h1>

        <p className="text-sm sm:text-base text-slate-300 leading-relaxed mb-7 whitespace-pre-line">
          {config.maintenanceMessage}
        </p>

        {config.maintenanceShowContact && (
          <div className="flex flex-col sm:flex-row gap-3 mb-7">
            <a
              href={`https://wa.me/${config.whatsapp}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 inline-flex items-center justify-center gap-2 py-3 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold transition-colors"
            >
              <MessageCircle className="w-4 h-4" />
              <span>تواصل عبر واتساب</span>
            </a>
            <a
              href={`tel:${primaryPhone}`}
              className="flex-1 inline-flex items-center justify-center gap-2 py-3 px-5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-bold transition-colors"
            >
              <Phone className="w-4 h-4" />
              <span dir="ltr">{primaryPhone}</span>
            </a>
          </div>
        )}

        <div className="pt-5 border-t border-white/10 text-xs text-slate-400">
          شركة الإنارة الحديثة — بنغازي، ليبيا
        </div>
      </div>
    </div>
  )
}
