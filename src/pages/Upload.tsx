import { useState, useEffect, useRef, useCallback } from 'react'
import Navbar from '../components/Navbar'
import VideoBackground from '../components/VideoBackground'
import FileUploader from '../components/FileUploader'
import RoadmapResults from '../components/RoadmapResults'
import LimitBar from '../components/LimitBar'

// In production, VITE_API_URL points to the Render backend.
// In dev, it's empty so the Vite proxy handles /api -> localhost:3001.
const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '')

const HEALTH_TIMEOUT_MS = 35000 // Allow Render cold start (~25-35s) to complete in one request
const HEALTH_RETRY_DELAY_MS = 3000
const WARMING_BANNER_DELAY_MS = 1500
const MAX_WARMING_MS = 75000

type ServerStatus = 'checking' | 'warming' | 'online' | 'offline' | 'misconfigured'
type AnalysisPhase = 'waking' | 'layer7' | 'roadmap'

interface CompletedAnalysis {
  id: string
  filename: string
  roadmap: string
  fullReport: string
}

export default function Upload() {
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [analysisPhase, setAnalysisPhase] = useState<AnalysisPhase>('layer7')
  const [streamChars, setStreamChars] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [analysisResult, setAnalysisResult] = useState<CompletedAnalysis | null>(null)
  const [serverStatus, setServerStatus] = useState<ServerStatus>('checking')
  const [warmingSeconds, setWarmingSeconds] = useState(0)
  const [usageCount, setUsageCount] = useState(0)
  const [healthCheckNonce, setHealthCheckNonce] = useState(0)

  const serverStatusRef = useRef<ServerStatus>('checking')
  serverStatusRef.current = serverStatus

  const retryTimerRef = useRef<number | null>(null)
  const warmingDelayRef = useRef<number | null>(null)
  const elapsedTimerRef = useRef<number | null>(null)
  const activeControllerRef = useRef<AbortController | null>(null)

  // === Daily Limit check on mount ===
  useEffect(() => {
    const today = new Date().toISOString().split('T')[0]
    const storedStr = localStorage.getItem('zenflow_daily_limit')
    
    if (storedStr) {
      try {
        const stored = JSON.parse(storedStr)
        if (stored.date === today) {
          setUsageCount(stored.count)
        } else {
          // New day, reset
          localStorage.setItem('zenflow_daily_limit', JSON.stringify({ count: 0, date: today }))
          setUsageCount(0)
        }
      } catch {
        localStorage.setItem('zenflow_daily_limit', JSON.stringify({ count: 0, date: today }))
        setUsageCount(0)
      }
    } else {
      localStorage.setItem('zenflow_daily_limit', JSON.stringify({ count: 0, date: today }))
      setUsageCount(0)
    }
  }, [])

  // === Health check on mount — waits cleanly for Render cold start ===
  useEffect(() => {
    let cancelled = false
    const startTime = Date.now()
    setServerStatus('checking')
    setWarmingSeconds(0)

    const clearTimers = () => {
      if (retryTimerRef.current !== null) {
        clearTimeout(retryTimerRef.current)
        retryTimerRef.current = null
      }
      if (warmingDelayRef.current !== null) {
        clearTimeout(warmingDelayRef.current)
        warmingDelayRef.current = null
      }
      if (elapsedTimerRef.current !== null) {
        clearInterval(elapsedTimerRef.current)
        elapsedTimerRef.current = null
      }
      if (activeControllerRef.current) {
        activeControllerRef.current.abort()
        activeControllerRef.current = null
      }
    }

    // Show warming banner if initial check takes longer than 1.5s (typical cold start)
    warmingDelayRef.current = window.setTimeout(() => {
      if (!cancelled) {
        setServerStatus((prev) => (prev === 'checking' ? 'warming' : prev))
      }
    }, WARMING_BANNER_DELAY_MS)

    elapsedTimerRef.current = window.setInterval(() => {
      if (!cancelled) {
        setWarmingSeconds(Math.floor((Date.now() - startTime) / 1000))
      }
    }, 1000)

    async function checkHealth() {
      if (cancelled) return

      const controller = new AbortController()
      activeControllerRef.current = controller
      const timeoutId = window.setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS)

      try {
        const res = await fetch(`${API_BASE}/api/health`, {
          signal: controller.signal,
          cache: 'no-store',
        })
        clearTimeout(timeoutId)

        if (cancelled) return

        const contentType = res.headers.get('content-type') || ''
        if (res.ok && contentType.includes('application/json')) {
          const data = await res.json()
          if (data?.status === 'ok') {
            if (data?.geminiConfigured === false) {
              clearTimers()
              setServerStatus('misconfigured')
              return
            }
            clearTimers()
            setServerStatus('online')
            setError((prev) =>
              prev && prev.includes('Cannot reach the backend server') ? null : prev,
            )
            return
          }
        }
      } catch {
        clearTimeout(timeoutId)
        if (cancelled) return
      }

      const elapsed = Date.now() - startTime
      if (elapsed >= MAX_WARMING_MS) {
        setServerStatus('offline')
        retryTimerRef.current = window.setTimeout(checkHealth, 10000)
        return
      }

      setServerStatus('warming')
      retryTimerRef.current = window.setTimeout(checkHealth, HEALTH_RETRY_DELAY_MS)
    }

    checkHealth()

    return () => {
      cancelled = true
      clearTimers()
    }
  }, [healthCheckNonce])

  const handleRetryHealth = useCallback(() => {
    setHealthCheckNonce((n) => n + 1)
  }, [])

  const waitForBackendReady = useCallback(async (maxWaitMs = 60000): Promise<void> => {
    const deadline = Date.now() + maxWaitMs
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now()
      const controller = new AbortController()
      const timeoutId = window.setTimeout(() => controller.abort(), Math.min(HEALTH_TIMEOUT_MS, Math.max(remaining, 1000)))
      try {
        const res = await fetch(`${API_BASE}/api/health`, {
          signal: controller.signal,
          cache: 'no-store',
        })
        clearTimeout(timeoutId)
        const ct = res.headers.get('content-type') || ''
        if (res.ok && ct.includes('application/json')) {
          const data = await res.json()
          if (data?.status === 'ok') {
            if (data?.geminiConfigured === false) {
              setServerStatus('misconfigured')
              throw new Error('Backend configuration error: GEMINI_API_KEY is missing on the server.')
            }
            setServerStatus('online')
            return
          }
        }
      } catch (err: any) {
        clearTimeout(timeoutId)
        if (err?.message?.includes('GEMINI_API_KEY')) throw err
      }
      if (Date.now() < deadline) {
        setServerStatus('warming')
        await new Promise((resolve) => setTimeout(resolve, 2000))
      }
    }
    setServerStatus('offline')
    throw new Error('Cannot reach the backend server. Please wait for it to come online or retry connection.')
  }, [])

  // === Submit handler ===
  const handleFileSelected = async (file: File) => {
    setIsAnalyzing(true)
    setStreamChars(0)
    setError(null)

    const uploadAndStream = async () => {
      const formData = new FormData()
      formData.append('pdf', file)

      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 5 * 60 * 1000)

      try {
        const res = await fetch(`${API_BASE}/api/analyze`, {
          method: 'POST',
          body: formData,
          signal: controller.signal,
        })
        clearTimeout(timeout)

        if (!res.ok) {
          let errorData
          try {
            const clonedRes = res.clone()
            errorData = await clonedRes.json()
          } catch {
            errorData = { message: `Server returned status ${res.status}. Please try again.` }
          }

          if (res.status === 502 || res.status === 503 || res.status === 504) {
            throw new Error('Failed to fetch')
          }
          if (errorData?.error === 'RATE_LIMITED') {
            throw new Error('AI service busy. Wait 30–60 seconds and retry.')
          }
          throw new Error(errorData?.message || 'Analysis failed.')
        }

        const contentType = res.headers.get('content-type') || ''
        if (contentType.includes('text/html')) {
          throw new Error('Backend endpoint returned HTML instead of analysis output. Check VITE_API_URL or backend server.')
        }

        const reader = res.body?.getReader()
        if (!reader) throw new Error('Failed to start response stream.')

        const decoder = new TextDecoder()
        let lineBuffer = ''
        const completedRef: { current: { roadmap: string; fullReport: string } | null } = { current: null }

        const processLine = (rawLine: string) => {
          const line = rawLine.trim()
          if (!line) return

          const event = JSON.parse(line)
          if (event.type === 'heartbeat') return
          if (event.type === 'stage') {
            if (event.stage === 'layer7' || event.stage === 'roadmap') {
              setAnalysisPhase(event.stage)
              setStreamChars(typeof event.chars === 'number' ? event.chars : 0)
            }
            return
          }
          if (event.type === 'error') {
            if (event.error === 'RATE_LIMITED') {
              throw new Error('AI service busy. Wait 30–60 seconds and retry.')
            }
            throw new Error(event.message || 'An error occurred during analysis.')
          }
          if (event.type === 'complete') {
            completedRef.current = {
              roadmap: String(event.roadmap || '').trim(),
              fullReport: String(event.fullReport || '').trim(),
            }
          }
        }

        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          lineBuffer += decoder.decode(value, { stream: true })
          const lines = lineBuffer.split('\n')
          lineBuffer = lines.pop() ?? ''
          for (const line of lines) {
            processLine(line)
          }
        }
        lineBuffer += decoder.decode()
        if (lineBuffer.trim()) {
          processLine(lineBuffer)
        }

        const completedPayload = completedRef.current
        if (!completedPayload || !completedPayload.roadmap || !completedPayload.fullReport) {
          throw new Error('Analysis returned an incomplete response. Please try again.')
        }
        return completedPayload
      } catch (err) {
        clearTimeout(timeout)
        throw err
      }
    }

    const isNetworkError = (err: any) =>
      err?.message?.includes('Failed to fetch') ||
      err?.message?.includes('NetworkError') ||
      err?.message?.includes('Load failed')

    try {
      if (serverStatusRef.current !== 'online') {
        setAnalysisPhase('waking')
        await waitForBackendReady(60000)
      }

      setAnalysisPhase('layer7')
      let resultPayload: { roadmap: string; fullReport: string }
      try {
        resultPayload = await uploadAndStream()
      } catch (err: any) {
        if (isNetworkError(err)) {
          setAnalysisPhase('waking')
          setServerStatus('warming')
          await waitForBackendReady(45000)
          setAnalysisPhase('layer7')
          resultPayload = await uploadAndStream()
        } else {
          throw err
        }
      }

      const itemId = Date.now().toString()
      setServerStatus('online')
      setAnalysisResult({
        id: itemId,
        filename: file.name,
        roadmap: resultPayload.roadmap,
        fullReport: resultPayload.fullReport,
      })

      const newHistoryItem = {
        id: itemId,
        filename: file.name,
        date: new Date().toISOString(),
        roadmap: resultPayload.roadmap,
        fullReport: resultPayload.fullReport,
        content: resultPayload.roadmap,
      }
      
      const existingHistoryStr = localStorage.getItem('zenflow_result_history')
      let history = []
      try {
        history = existingHistoryStr ? JSON.parse(existingHistoryStr) : []
      } catch {
        history = []
      }
      
      history.unshift(newHistoryItem) // prepend to the start
      localStorage.setItem('zenflow_result_history', JSON.stringify(history))
      
      // Update daily limit
      const today = new Date().toISOString().split('T')[0]
      const newCount = usageCount + 1
      setUsageCount(newCount)
      localStorage.setItem('zenflow_daily_limit', JSON.stringify({ count: newCount, date: today }))
      
    } catch (err: any) {
      if (err.name === 'AbortError') {
        setError('Analysis took too long (over 5 minutes). Try a smaller or clearer PDF.')
      } else if (isNetworkError(err)) {
        setError('Cannot reach the backend server. Please wait for it to come online or retry connection.')
        handleRetryHealth()
      } else {
        console.error('Analysis failed:', err)
        setError(err.message || 'Something went wrong.')
      }
    } finally {
      setIsAnalyzing(false)
    }
  }

  const handleReset = () => {
    setAnalysisResult(null)
    setError(null)
  }

  const isLocalHost =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')

  // ── Show results when analysis is complete ──
  if (analysisResult && !isAnalyzing) {
    return (
      <RoadmapResults
        roadmap={analysisResult.roadmap}
        fullReport={analysisResult.fullReport}
        filename={analysisResult.filename}
        reportId={analysisResult.id}
        onReset={handleReset}
      />
    )
  }

  return (
    <div className="relative min-h-screen w-full overflow-hidden" style={{ backgroundColor: '#FFFFFF' }}>
      {/* Video Background — same as landing */}
      <VideoBackground />

      {/* Navigation */}
      <Navbar />

      {/* Server Warming Up Banner */}
      {serverStatus === 'warming' && (
        <div
          className="relative z-20 mx-auto animate-fade-rise"
          style={{
            maxWidth: '620px',
            margin: '0 auto',
            padding: '0.875rem 1.25rem',
            backgroundColor: 'rgba(234, 179, 8, 0.08)',
            border: '1px solid rgba(234, 179, 8, 0.28)',
            borderRadius: '16px',
            textAlign: 'center',
            marginTop: '0.5rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexWrap: 'wrap',
            gap: '0.625rem',
          }}
        >
          {/* Spinner */}
          <svg
            style={{ width: '14px', height: '14px', flexShrink: 0, animation: 'spin 1s linear infinite' }}
            viewBox="0 0 24 24" fill="none"
          >
            <circle cx="12" cy="12" r="10" stroke="rgba(161,120,0,0.25)" strokeWidth="3" />
            <path d="M12 2a10 10 0 0 1 10 10" stroke="#A17800" strokeWidth="3" strokeLinecap="round" />
          </svg>
          <p style={{ fontSize: '0.8125rem', color: '#92620A', margin: 0 }}>
            <strong>Backend warming up</strong> ({warmingSeconds}s): cold start takes ~25–45 seconds on first load.
          </p>
          <button
            type="button"
            onClick={handleRetryHealth}
            className="cursor-pointer bg-transparent"
            style={{
              fontSize: '0.75rem',
              fontWeight: 600,
              color: '#92620A',
              border: '1px solid rgba(146, 98, 10, 0.3)',
              borderRadius: '9999px',
              padding: '0.2rem 0.65rem',
            }}
          >
            Check now
          </button>
        </div>
      )}

      {/* Server Offline / Misconfigured Banner */}
      {(serverStatus === 'offline' || serverStatus === 'misconfigured') && (
        <div
          className="relative z-20 mx-auto animate-fade-rise"
          style={{
            maxWidth: '620px',
            margin: '0 auto',
            padding: '0.875rem 1.25rem',
            backgroundColor: 'rgba(220, 38, 38, 0.06)',
            border: '1px solid rgba(220, 38, 38, 0.2)',
            borderRadius: '16px',
            textAlign: 'center',
            marginTop: '0.5rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexWrap: 'wrap',
            gap: '0.625rem',
          }}
        >
          <p style={{ fontSize: '0.8125rem', color: '#B91C1C', margin: 0 }}>
            {serverStatus === 'misconfigured' ? (
              <>
                <strong>Backend configuration error:</strong> GEMINI_API_KEY is missing on the server.
              </>
            ) : isLocalHost && !API_BASE ? (
              <>
                <strong>Backend unreachable:</strong> start the local API server with{' '}
                <code style={{ backgroundColor: 'rgba(220, 38, 38, 0.08)', padding: '0.1rem 0.35rem', borderRadius: '4px' }}>
                  npm run server
                </code>{' '}
                and retry.
              </>
            ) : (
              <>
                <strong>Backend did not respond in time.</strong> The server may be restarting or unreachable.
              </>
            )}
          </p>
          <button
            type="button"
            onClick={handleRetryHealth}
            className="cursor-pointer bg-transparent"
            style={{
              fontSize: '0.75rem',
              fontWeight: 600,
              color: '#B91C1C',
              border: '1px solid rgba(185, 28, 28, 0.3)',
              borderRadius: '9999px',
              padding: '0.2rem 0.65rem',
            }}
          >
            Retry connection
          </button>
        </div>
      )}

      {/* Main Content — vertically & horizontally centered */}
      <main
        className="relative z-10 flex flex-col items-center justify-center text-center"
        style={{ minHeight: 'calc(100vh - 80px)', padding: '1.5rem', width: '100%', maxWidth: '720px', margin: '0 auto' }}
      >
        {/* Main Interface OR Loading State */}
        {!isAnalyzing ? (
          <>
            {/* Header */}
            <div className="w-full flex flex-col items-center justify-center text-center animate-fade-rise" style={{ marginBottom: 'clamp(1.5rem, 4vw, 3rem)' }}>
              <h1
                className="w-full font-display font-normal text-center"
                style={{
                  fontSize: 'clamp(2.5rem, 6vw, 5rem)',
                  lineHeight: 0.95,
                  letterSpacing: '-2px',
                  color: '#000000',
                  marginBottom: '2rem',
                }}
              >
                Upload your{' '}
                <em style={{ color: '#6F6F6F', fontStyle: 'italic' }}>paper</em>
              </h1>
              <p
                className="text-base sm:text-lg text-center text-balance leading-relaxed max-w-lg mx-auto"
                style={{ color: '#6F6F6F', fontFamily: "'Inter', sans-serif" }}
              >
                Upload a single PDF containing all your previous year question papers.
                We'll find every repeat and predict what's next.
              </p>
            </div>

            {/* File Uploader */}
            <div className="w-full animate-fade-rise-delay" style={{ marginTop: '0.5rem' }}>
              <LimitBar count={usageCount} />
              <FileUploader onFileSelected={handleFileSelected} isUploading={isAnalyzing} disabled={usageCount >= 2} />
            </div>

            {/* Error Display */}
            {error && (
              <div
                className="max-w-xl rounded-2xl px-6 py-4 text-center animate-fade-rise"
                style={{
                  marginTop: '1.5rem',
                  backgroundColor: 'rgba(220, 38, 38, 0.04)',
                  border: '1px solid rgba(220, 38, 38, 0.12)',
                  color: '#DC2626',
                  backdropFilter: 'blur(10px)',
                }}
              >
                <p className="text-sm" style={{ marginBottom: '0.5rem' }}>{error}</p>
                <button
                  onClick={() => setError(null)}
                  className="text-xs cursor-pointer bg-transparent border-none"
                  style={{
                    color: '#DC2626',
                    textDecoration: 'underline',
                    opacity: 0.7,
                    padding: 0,
                  }}
                >
                  Dismiss
                </button>
              </div>
            )}

          </>
        ) : (
          /* ── Loading State ── */
          <div className="animate-fade-rise" style={{ padding: '1.5rem 0', width: '100%' }}>
            <div
              className="rounded-3xl"
              style={{
                padding: 'clamp(1.5rem, 4vw, 3rem) clamp(1.25rem, 3vw, 2.5rem)',
                backgroundColor: 'rgba(255, 255, 255, 0.72)',
                backdropFilter: 'blur(24px)',
                WebkitBackdropFilter: 'blur(24px)',
                border: '1px solid rgba(0, 0, 0, 0.06)',
                boxShadow: '0 8px 40px rgba(0, 0, 0, 0.06)',
              }}
            >
              <div className="flex flex-col items-center gap-5">
                {/* Animated dots */}
                <div className="flex items-center gap-3">
                  {[0, 1, 2].map(i => (
                    <div
                      key={i}
                      className="rounded-full"
                      style={{
                        width: '10px',
                        height: '10px',
                        backgroundColor: '#000000',
                        animation: `float 1.2s ease-in-out ${i * 0.2}s infinite`,
                      }}
                    />
                  ))}
                </div>

                {/* Message */}
                <div style={{ textAlign: 'center' }}>
                  <p className="font-display mb-2" style={{ fontSize: 'clamp(1.25rem, 4vw, 1.75rem)', color: '#000000', letterSpacing: '-0.5px' }}>
                    {analysisPhase === 'waking'
                      ? 'Waking up backend server...'
                      : analysisPhase === 'roadmap'
                        ? 'Building your study roadmap...'
                        : 'Running 7-layer PYQ analysis...'}
                  </p>
                  <p style={{ fontSize: '0.875rem', color: '#000000', fontFamily: "'Inter', sans-serif", opacity: 0.5 }}>
                    {analysisPhase === 'waking'
                      ? 'Cold start takes ~25–45 seconds. Your upload will start automatically.'
                      : analysisPhase === 'roadmap'
                        ? `Step 2 of 2: Turning 7-layer report into your ordered plan${streamChars > 0 ? ` (${(streamChars / 1024).toFixed(1)} KB)` : '...'}`
                        : `Step 1 of 2: Extracting repeats, marks weight, and patterns${streamChars > 0 ? ` (${(streamChars / 1024).toFixed(1)} KB)` : '...'}`}
                  </p>
                  <p style={{ fontSize: '0.75rem', color: '#000000', fontFamily: "'Inter', sans-serif", opacity: 0.35, marginTop: '0.5rem' }}>
                    Please keep this tab open.
                  </p>
                </div>

                {/* Pulsing bar */}
                <div style={{ width: '200px', marginTop: '0.5rem' }}>
                  <div style={{
                    height: '4px',
                    borderRadius: '2px',
                    background: 'rgba(0,0,0,0.08)',
                    overflow: 'hidden',
                  }}>
                    <div className="animate-shimmer" style={{
                      height: '100%',
                      borderRadius: '2px',
                      background: 'linear-gradient(90deg, transparent 0%, #000 50%, transparent 100%)',
                      backgroundSize: '200% 100%',
                    }} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
