import React, { useEffect, useState, lazy, Suspense } from 'react'
import { Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom'

import WhatsAppButton from './components/WhatsAppButton'
import AIChatWidget from './components/AIChatWidget'
import OfflineNotice from './components/OfflineNotice'
import MaintenanceGate from './components/MaintenanceGate'
import Layout from './Layout'
import ScrollRestoration from './components/ScrollRestoration'

import Home from './pages/Home'
import { initErrorMonitoring } from './utils/errorTracker'
import { initWebVitals } from './utils/webVitals'

// ⚡ تحميل تفاعلي كسول (React Lazy Loading & Code-Splitting) لتقليل حجم الحزمة الابتدائية وتخصيص السرعة للهواتف
const Brands = lazy(() => import('./pages/Brands'))
const Projects = lazy(() => import('./pages/Projects'))
const About = lazy(() => import('./pages/About'))
const Branches = lazy(() => import('./pages/Branches'))
const Contact = lazy(() => import('./pages/Contact'))
const Blog = lazy(() => import('./pages/Blog'))
const WirePrices = lazy(() => import('./pages/WirePrices'))
const Contractors = lazy(() => import('./pages/Contractors'))
const Offers = lazy(() => import('./pages/Offers'))
const Game = lazy(() => import('./pages/Game'))

const PageTransition = ({ children }: { children: React.ReactNode }) => {
  return <div className="w-full">{children}</div>
}

// مؤشر تحميل مخصص خفيف وسريع للصفحات الثانوية
const PageLoader = () => (
  <div className="flex items-center justify-center min-h-[50vh]">
    <div className="w-10 h-10 border-3 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
  </div>
)

function App() {
  const navigate = useNavigate();
  const location = useLocation();

  // 0. تهيئة الجلسة ومراقبة الأعطال ومؤشرات السرعة وضبط الخلفية فوراً
  useEffect(() => {
    initErrorMonitoring();
    initWebVitals();
    sessionStorage.setItem('enarah_session_active', 'true');
    if (typeof window !== 'undefined') {
      document.body.style.backgroundColor = '#f8fafc';
      window.dispatchEvent(new CustomEvent('enarah_splash_finished'));
    }
  }, []);

  // مزامنة الرابط القياسي (Canonical / OpenGraph URL) لكل صفحة تلقائياً
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const normalizedPath = location.pathname === '/' ? '/' : location.pathname.replace(/\/+$/, '');
    const canonicalUrl = `https://enarahmodern.com${normalizedPath}`;
    const canonicalLink = document.querySelector('link[rel="canonical"]');
    if (canonicalLink) canonicalLink.setAttribute('href', canonicalUrl);
    const ogUrl = document.querySelector('meta[property="og:url"]');
    if (ogUrl) ogUrl.setAttribute('content', canonicalUrl);
  }, [location.pathname]);

  // التحميل المسبق للصفحات في وقت الخمول لفتحها فوراً بـ 0 ثانية بدلاً من أي تأخير
  useEffect(() => {
    const prefetchTimer = setTimeout(() => {
      import('./pages/WirePrices')
      import('./pages/Projects')
      import('./pages/Contact')
    }, 1200)

    return () => {
      clearTimeout(prefetchTimer)
    }
  }, [])

  // 2. عداد الزوار خلسة بعد اكتمال التحميل دون إبطاء الخيط الرئيسي
  useEffect(() => {
    const recordVisit = async () => {
      if (!localStorage.getItem('enarah_visited')) {
        try {
          await fetch('https://enarah2.vercel.app/api/save-user', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'Visitor',
              email: `visit_${Date.now()}@analytics.local`, 
              phone: JSON.stringify({ type: 'visit' })
            })
          });
          localStorage.setItem('enarah_visited', 'true');
        } catch (error) {
          console.error('Error recording visit:', error);
        }
      }
    };

    if ('requestIdleCallback' in window) {
      (window as any).requestIdleCallback(() => recordVisit());
    } else {
      setTimeout(recordVisit, 3000);
    }
  }, []);

  const isGamePage = location.pathname === '/game';

  return (
    <>
      <MaintenanceGate />
      <ScrollRestoration />
      <OfflineNotice />

      <Suspense fallback={<PageLoader />}>
        <Routes>
          {/* 🌟 الصفحة الرئيسية المعتمدة بالتصميم المعماري المتكامل */}
          <Route path="/" element={<PageTransition><Home /></PageTransition>} />

          {/* الصفحات الفرعية المغلفة بالتخطيط المشترك */}
          <Route element={<Layout />}>
            <Route path="/products" element={<Navigate to="/wire-prices" replace />} />
            <Route path="/products/*" element={<Navigate to="/wire-prices" replace />} />
            <Route path="/offers" element={<PageTransition><Offers /></PageTransition>} />
            <Route path="/brands" element={<PageTransition><Brands /></PageTransition>} />
            <Route path="/projects" element={<PageTransition><Projects /></PageTransition>} />
            <Route path="/blog" element={<PageTransition><Blog /></PageTransition>} /> 
            
            {/* 👈 مسار صفحة أسعار الأسلاك */}
            <Route path="/wire-prices" element={<PageTransition><WirePrices /></PageTransition>} /> 
            <Route path="/contractors" element={<PageTransition><Contractors /></PageTransition>} /> 
            
            {/* 👈 مسار لعبة بطل الإنارة */}
            <Route path="/game" element={<PageTransition><Game /></PageTransition>} />

            <Route path="/about" element={<PageTransition><About /></PageTransition>} />
            <Route path="/branches" element={<PageTransition><Branches /></PageTransition>} />
            <Route path="/contact" element={<PageTransition><Contact /></PageTransition>} />
          </Route>

          {/* 👈 تحويل مسار المعاينة القديم إلى الرئيسية */}
          <Route path="/preview" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>

      {!isGamePage && (
        <>
          <WhatsAppButton />
          <AIChatWidget />
        </>
      )}
    </>
  )
}

export default App
