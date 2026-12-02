import { useState, useMemo, useEffect } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import Navbar from './Navbar'
import AnalysisResults from './AnalysisResults'
import { exportReportPdf } from '../utils/exportReportPdf'

interface RoadmapResultsProps {
  roadmap: string
  fullReport?: string
  filename?: string
  reportId?: string
  onReset: () => void
}

interface RoadmapRow {
  step: string
  unit: string
  topic: string
  prepare: string
  marks: string
  priority: string
  tag: 'OBSERVED' | 'PREDICTION' | null
  isGlanceOnly: boolean
}

interface ParsedRoadmap {
  rows: RoadmapRow[]
  skipLines: string[]
  totalSecuredLine: string | null
  notesBeforeTable: string[]
}

function isSeparatorRow(line: string): boolean {
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(line.trim())
}

function splitPipeRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim())
}

function extractTag(text: string): { tag: 'OBSERVED' | 'PREDICTION' | null; cleaned: string } {
  if (/\[OBSERVED\]/i.test(text)) {
    return { tag: 'OBSERVED', cleaned: text.replace(/\[OBSERVED\]/gi, '').trim() }
  }
  if (/\[PREDICTION\]/i.test(text)) {
    return { tag: 'PREDICTION', cleaned: text.replace(/\[PREDICTION\]/gi, '').trim() }
  }
  return { tag: null, cleaned: text }
}

function parseRoadmapMarkdown(md: string): ParsedRoadmap {
  const lines = md.split('\n')
  const rows: RoadmapRow[] = []
  const skipLines: string[] = []
  const notesBeforeTable: string[] = []
  let totalSecuredLine: string | null = null

  let i = 0
  let inTable = false
  let inSkipSection = false

  while (i < lines.length) {
    const trimmed = lines[i].trim()

    if (!trimmed) {
      i += 1
      continue
    }

    // Detect main table header (Step | Unit | Topic | ...)
    if (
      !inTable &&
      rows.length === 0 &&
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isSeparatorRow(lines[i + 1])
    ) {
      inTable = true
      i += 2
      continue
    }

    if (inTable) {
      if (trimmed.includes('|') && !isSeparatorRow(trimmed)) {
        const cols = splitPipeRow(trimmed)
        if (cols.length >= 4) {
          const joined = cols.join(' ')
          const { tag } = extractTag(joined)
          const cleanCell = (val: string) =>
            val.replace(/\[OBSERVED\]|\[PREDICTION\]/gi, '').trim()

          const step = cleanCell(cols[0] || String(rows.length + 1))
          const unit = cleanCell(cols[1] || '')
          const topic = cleanCell(cols[2] || '')
          const prepare = cleanCell(cols[3] || '')
          const marks = cleanCell(cols[4] || '')
          const priorityRaw = cleanCell(cols[5] || '')
          const priorityMatch = priorityRaw.match(/P[123]/i)
          const priority = priorityMatch ? priorityMatch[0].toUpperCase() : priorityRaw
          const isGlanceOnly = /glance\s*only/i.test(joined)

          rows.push({
            step,
            unit,
            topic,
            prepare,
            marks,
            priority,
            tag,
            isGlanceOnly,
          })
          i += 1
          continue
        }
      }
      inTable = false
    }

    if (/skip/i.test(trimmed) && (trimmed.startsWith('#') || trimmed.startsWith('**') || /^skip\b/i.test(trimmed))) {
      inSkipSection = true
      i += 1
      continue
    }

    if (/total marks secured/i.test(trimmed)) {
      totalSecuredLine = trimmed.replace(/\*\*/g, '').replace(/^[-*]\s*/, '').trim()
      inSkipSection = false
      i += 1
      continue
    }

    if (inSkipSection) {
      skipLines.push(trimmed.replace(/^[-*]\s*/, ''))
    } else if (rows.length === 0) {
      notesBeforeTable.push(trimmed)
    }

    i += 1
  }

  return { rows, skipLines, totalSecuredLine, notesBeforeTable }
}

type FilterMode = 'ALL' | 'P1' | 'P2' | 'P3' | 'OBSERVED' | 'PREDICTION'

export default function RoadmapResults({
  roadmap,
  fullReport,
  filename,
  reportId,
  onReset,
}: RoadmapResultsProps) {
  const [showFullAnalysis, setShowFullAnalysis] = useState(false)
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [filter, setFilter] = useState<FilterMode>('ALL')
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({})

  const storageKey = reportId ? `zenflow_roadmap_checks_${reportId}` : null

  useEffect(() => {
    if (!storageKey) return
    try {
      const saved = localStorage.getItem(storageKey)
      if (saved) setCheckedSteps(JSON.parse(saved))
    } catch {
      // Ignore corrupt local state
    }
  }, [storageKey])

  const toggleStep = (stepKey: string) => {
    setCheckedSteps((prev) => {
      const next = { ...prev, [stepKey]: !prev[stepKey] }
      if (storageKey) {
        try {
          localStorage.setItem(storageKey, JSON.stringify(next))
        } catch {
          // Ignore storage quota errors
        }
      }
      return next
    })
  }

  const parsed = useMemo(() => parseRoadmapMarkdown(roadmap), [roadmap])

  const filteredRows = useMemo(() => {
    if (filter === 'ALL') return parsed.rows
    if (filter === 'OBSERVED' || filter === 'PREDICTION') {
      return parsed.rows.filter((r) => r.tag === filter)
    }
    return parsed.rows.filter((r) => r.priority.toUpperCase() === filter)
  }, [parsed.rows, filter])

  const completedCount = useMemo(
    () => parsed.rows.filter((_, idx) => checkedSteps[String(idx)]).length,
    [parsed.rows, checkedSteps],
  )

  const handleDownloadPdf = async () => {
    const sourceMarkdown = fullReport || roadmap
    if (!sourceMarkdown) return
    setIsDownloadingPdf(true)
    setPdfError(null)
    try {
      await exportReportPdf({
        fullReport: fullReport || roadmap,
        roadmap: fullReport ? roadmap : undefined,
        filename: filename || 'exam-analysis',
      })
    } catch (err: any) {
      console.error('PDF export failed:', err)
      setPdfError(err?.message || 'Could not generate PDF report.')
    } finally {
      setIsDownloadingPdf(false)
    }
  }

  if (showFullAnalysis && fullReport) {
    return (
      <AnalysisResults
        markdown={fullReport}
        onReset={onReset}
        onBackToRoadmap={() => setShowFullAnalysis(false)}
        onDownloadPdf={handleDownloadPdf}
        isDownloadingPdf={isDownloadingPdf}
      />
    )
  }

  return (
    <div className="min-h-screen" style={{ backgroundColor: '#F6F7F9', color: '#111827' }}>
      <Navbar />

      <main
        className="page-enter"
        style={{
          maxWidth: '1160px',
          margin: '0 auto',
          padding: 'clamp(1rem, 3vw, 2rem) clamp(1rem, 3vw, 2rem) 4rem',
        }}
      >
        {/* Header Bar */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'flex-end',
            justifyContent: 'space-between',
            gap: '1rem',
            marginBottom: '1.5rem',
            paddingBottom: '1.25rem',
            borderBottom: '1px solid #E5E7EB',
          }}
        >
          <div>
            <p
              style={{
                fontSize: '0.72rem',
                fontWeight: 600,
                textTransform: 'uppercase',
                letterSpacing: '0.08em',
                color: '#1D4ED8',
                margin: '0 0 0.35rem',
                fontFamily: "'Inter', sans-serif",
              }}
            >
              Ordered Study Roadmap
            </p>
            <h1
              className="font-display"
              style={{
                fontSize: 'clamp(1.85rem, 4.5vw, 2.75rem)',
                lineHeight: 1.08,
                letterSpacing: '-1px',
                color: '#111827',
                margin: 0,
              }}
            >
              Your Exam Preparation Plan
            </h1>
            {filename && (
              <p
                style={{
                  fontSize: '0.82rem',
                  color: '#6B7280',
                  margin: '0.4rem 0 0',
                  fontFamily: "'Inter', sans-serif",
                }}
              >
                Based on 7-layer analysis of {filename}
              </p>
            )}
          </div>

          {/* Action Buttons */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.625rem', alignItems: 'center' }}>
            <button
              type="button"
              onClick={handleDownloadPdf}
              disabled={isDownloadingPdf}
              className="cursor-pointer transition-colors disabled:opacity-60"
              style={{
                backgroundColor: '#1D4ED8',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '10px',
                padding: '0.65rem 1.15rem',
                fontSize: '0.82rem',
                fontWeight: 600,
                fontFamily: "'Inter', sans-serif",
              }}
            >
              {isDownloadingPdf ? 'Preparing PDF...' : 'Download Full Report (PDF)'}
            </button>

            {fullReport && (
              <button
                type="button"
                onClick={() => setShowFullAnalysis(true)}
                className="cursor-pointer transition-colors"
                style={{
                  backgroundColor: '#FFFFFF',
                  color: '#111827',
                  border: '1px solid #D1D5DB',
                  borderRadius: '10px',
                  padding: '0.65rem 1.05rem',
                  fontSize: '0.82rem',
                  fontWeight: 500,
                  fontFamily: "'Inter', sans-serif",
                }}
              >
                View 7-Layer Breakdown
              </button>
            )}

            <button
              type="button"
              onClick={onReset}
              className="cursor-pointer transition-colors"
              style={{
                backgroundColor: 'transparent',
                color: '#4B5563',
                border: '1px solid #D1D5DB',
                borderRadius: '10px',
                padding: '0.65rem 1rem',
                fontSize: '0.82rem',
                fontWeight: 500,
                fontFamily: "'Inter', sans-serif",
              }}
            >
              Analyze Another PDF
            </button>
          </div>
        </div>

        {pdfError && (
          <div
            style={{
              marginBottom: '1rem',
              padding: '0.75rem 1rem',
              borderRadius: '10px',
              backgroundColor: 'rgba(220, 38, 38, 0.06)',
              border: '1px solid rgba(220, 38, 38, 0.2)',
              color: '#B91C1C',
              fontSize: '0.82rem',
            }}
          >
            {pdfError}
          </div>
        )}

        {/* Total Secured + Progress Summary Strip */}
        {(parsed.totalSecuredLine || parsed.rows.length > 0) && (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.75rem',
              backgroundColor: '#FFFFFF',
              border: '1px solid #E5E7EB',
              borderRadius: '12px',
              padding: '0.9rem 1.25rem',
              marginBottom: '1.25rem',
            }}
          >
            <div style={{ fontSize: '0.88rem', fontWeight: 600, color: '#111827', fontFamily: "'Inter', sans-serif" }}>
              {parsed.totalSecuredLine || `${parsed.rows.length} ordered preparation steps`}
            </div>
            {parsed.rows.length > 0 && (
              <div style={{ fontSize: '0.8rem', color: '#4B5563', fontFamily: "'Inter', sans-serif" }}>
                Completed: <strong style={{ color: '#111827' }}>{completedCount}</strong> / {parsed.rows.length} steps
              </div>
            )}
          </div>
        )}

        {/* Structured Roadmap Table View */}
        {parsed.rows.length > 0 ? (
          <>
            {/* Filter Controls */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1rem' }}>
              {(
                [
                  { id: 'ALL', label: `All (${parsed.rows.length})` },
                  { id: 'P1', label: 'P1 Priority' },
                  { id: 'P2', label: 'P2 Priority' },
                  { id: 'P3', label: 'P3 Priority' },
                  { id: 'OBSERVED', label: 'Observed' },
                  { id: 'PREDICTION', label: 'Prediction' },
                ] as const
              ).map((item) => {
                const active = filter === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFilter(item.id)}
                    className="cursor-pointer transition-colors"
                    style={{
                      padding: '0.38rem 0.85rem',
                      borderRadius: '9999px',
                      fontSize: '0.76rem',
                      fontWeight: active ? 600 : 500,
                      fontFamily: "'Inter', sans-serif",
                      backgroundColor: active ? '#111827' : '#FFFFFF',
                      color: active ? '#FFFFFF' : '#4B5563',
                      border: `1px solid ${active ? '#111827' : '#E5E7EB'}`,
                    }}
                  >
                    {item.label}
                  </button>
                )
              })}
            </div>

            {/* Table */}
            <div
              style={{
                backgroundColor: '#FFFFFF',
                border: '1px solid #E5E7EB',
                borderRadius: '14px',
                overflowX: 'auto',
              }}
            >
              <table
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  fontSize: '0.82rem',
                  fontFamily: "'Inter', sans-serif",
                  textAlign: 'left',
                }}
              >
                <thead>
                  <tr style={{ backgroundColor: '#F9FAFB', borderBottom: '1px solid #E5E7EB' }}>
                    <th style={{ padding: '0.75rem 0.75rem 0.75rem 1rem', width: '40px', color: '#6B7280', fontWeight: 600 }}>Done</th>
                    <th style={{ padding: '0.75rem', color: '#374151', fontWeight: 600, whiteSpace: 'nowrap' }}>Step</th>
                    <th style={{ padding: '0.75rem', color: '#374151', fontWeight: 600, whiteSpace: 'nowrap' }}>Unit</th>
                    <th style={{ padding: '0.75rem', color: '#374151', fontWeight: 600 }}>Topic</th>
                    <th style={{ padding: '0.75rem', color: '#374151', fontWeight: 600, minWidth: '280px' }}>What to Prepare</th>
                    <th style={{ padding: '0.75rem', color: '#374151', fontWeight: 600, whiteSpace: 'nowrap' }}>Marks</th>
                    <th style={{ padding: '0.75rem 1rem 0.75rem 0.75rem', color: '#374151', fontWeight: 600, whiteSpace: 'nowrap' }}>Priority</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((row) => {
                    const originalIdx = parsed.rows.indexOf(row)
                    const isChecked = !!checkedSteps[String(originalIdx)]
                    const pColor =
                      row.priority === 'P1'
                        ? { bg: 'rgba(220, 38, 38, 0.08)', fg: '#B91C1C' }
                        : row.priority === 'P2'
                          ? { bg: 'rgba(217, 119, 6, 0.1)', fg: '#B45309' }
                          : { bg: 'rgba(37, 99, 235, 0.08)', fg: '#1D4ED8' }

                    return (
                      <tr
                        key={`${row.step}-${originalIdx}`}
                        style={{
                          borderBottom: '1px solid #F3F4F6',
                          backgroundColor: isChecked
                            ? '#F9FAFB'
                            : row.isGlanceOnly
                              ? 'rgba(249, 250, 251, 0.7)'
                              : '#FFFFFF',
                          opacity: isChecked ? 0.65 : 1,
                        }}
                      >
                        <td style={{ padding: '0.85rem 0.75rem 0.85rem 1rem', verticalAlign: 'top' }}>
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleStep(String(originalIdx))}
                            aria-label={`Mark step ${row.step} completed`}
                            style={{ width: '15px', height: '15px', cursor: 'pointer', accentColor: '#1D4ED8' }}
                          />
                        </td>
                        <td style={{ padding: '0.85rem 0.75rem', verticalAlign: 'top', fontWeight: 600, color: '#111827', whiteSpace: 'nowrap' }}>
                          {row.step}
                        </td>
                        <td style={{ padding: '0.85rem 0.75rem', verticalAlign: 'top', color: '#4B5563', whiteSpace: 'nowrap' }}>
                          {row.unit}
                        </td>
                        <td style={{ padding: '0.85rem 0.75rem', verticalAlign: 'top', fontWeight: 600, color: '#111827' }}>
                          <div>{row.topic}</div>
                          {row.tag && (
                            <span
                              style={{
                                display: 'inline-block',
                                marginTop: '0.3rem',
                                fontSize: '0.65rem',
                                fontWeight: 700,
                                letterSpacing: '0.04em',
                                padding: '0.12rem 0.45rem',
                                borderRadius: '4px',
                                backgroundColor: row.tag === 'OBSERVED' ? '#ECFDF5' : '#EFF6FF',
                                color: row.tag === 'OBSERVED' ? '#047857' : '#1D4ED8',
                              }}
                            >
                              {row.tag}
                            </span>
                          )}
                        </td>
                        <td
                          style={{
                            padding: '0.85rem 0.75rem',
                            verticalAlign: 'top',
                            color: '#374151',
                            lineHeight: 1.55,
                            textDecoration: isChecked ? 'line-through' : 'none',
                          }}
                        >
                          {row.prepare}
                        </td>
                        <td style={{ padding: '0.85rem 0.75rem', verticalAlign: 'top', fontWeight: 600, color: '#111827', whiteSpace: 'nowrap' }}>
                          {row.marks}
                        </td>
                        <td style={{ padding: '0.85rem 1rem 0.85rem 0.75rem', verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                          <span
                            style={{
                              display: 'inline-block',
                              padding: '0.2rem 0.55rem',
                              borderRadius: '6px',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              backgroundColor: pColor.bg,
                              color: pColor.fg,
                            }}
                          >
                            {row.priority || 'P2'}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* Skip List (Bucket 0) */}
            {parsed.skipLines.length > 0 && (
              <section
                style={{
                  marginTop: '1.5rem',
                  backgroundColor: '#FFFFFF',
                  border: '1px solid #E5E7EB',
                  borderRadius: '12px',
                  padding: '1.15rem 1.25rem',
                }}
              >
                <h2
                  style={{
                    fontSize: '0.9rem',
                    fontWeight: 700,
                    color: '#111827',
                    margin: '0 0 0.6rem',
                    fontFamily: "'Inter', sans-serif",
                  }}
                >
                  Skip List (Bucket 0 - Marks at Risk)
                </h2>
                <ul
                  style={{
                    margin: 0,
                    paddingLeft: '1.25rem',
                    color: '#4B5563',
                    fontSize: '0.82rem',
                    lineHeight: 1.65,
                    fontFamily: "'Inter', sans-serif",
                  }}
                >
                  {parsed.skipLines.map((line, idx) => (
                    <li key={idx}>{line.replace(/\*\*/g, '')}</li>
                  ))}
                </ul>
              </section>
            )}
          </>
        ) : (
          /* Fallback: render raw Stage 2 markdown cleanly if no structured table was produced */
          <div
            className="markdown-content"
            style={{
              backgroundColor: '#FFFFFF',
              border: '1px solid #E5E7EB',
              borderRadius: '14px',
              padding: '1.5rem',
              fontSize: '0.85rem',
              color: '#374151',
              lineHeight: 1.7,
              fontFamily: "'Inter', sans-serif",
            }}
          >
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{roadmap}</ReactMarkdown>
          </div>
        )}
      </main>
    </div>
  )
}
