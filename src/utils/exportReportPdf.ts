/**
 * Client-side vector PDF generator for the 7-layer exam analysis report.
 * Dynamically imports jsPDF and jspdf-autotable on demand to keep initial bundle light.
 */

const EMOJI_REPLACEMENTS: Array<[RegExp, string]> = [
  [/🔴/g, '[HIGH] '],
  [/🟡/g, '[MED] '],
  [/🟢/g, '[LOW] '],
  [/⚪/g, '[OLD] '],
  [/✅/g, '[OK] '],
  [/❌/g, '[NO] '],
  [/⚠️/g, '[WARN] '],
  [/⚡/g, '[GLANCE] '],
  [/🗑️/g, '[SKIP] '],
  [/🔺/g, '[RISING] '],
  [/🔻/g, '[FADING] '],
  [/→/g, '->'],
  [/↑/g, '(up)'],
  [/↓/g, '(down)'],
  [/[—–]/g, '-'],
  [/•/g, '-'],
  [/★/g, '*'],
  [/[“”]/g, '"'],
  [/[‘’]/g, "'"],
]

function sanitizeForPdf(input: string): string {
  let out = input
  for (const [pattern, replacement] of EMOJI_REPLACEMENTS) {
    out = out.replace(pattern, replacement)
  }
  // Strip remaining emoji / surrogate-pair symbols that standard PDF fonts cannot render
  out = out.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F]/gu, '')
  // Strip basic markdown formatting tokens for clean vector text
  out = out
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\*(.+)\*$/g, '$1')
  return out.replace(/\s{2,}/g, ' ').trim()
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim()
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed)
}

function parseTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => sanitizeForPdf(cell))
}

export interface ExportReportPdfOptions {
  fullReport: string
  roadmap?: string
  filename?: string
}

export async function exportReportPdf({
  fullReport,
  roadmap,
  filename = 'exam-analysis',
}: ExportReportPdfOptions): Promise<void> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ])

  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const margin = 40
  const maxWidth = pageWidth - margin * 2
  let cursorY = margin

  const ensureSpace = (needed: number) => {
    if (cursorY + needed > pageHeight - margin - 20) {
      doc.addPage()
      cursorY = margin
    }
  }

  // Document header banner
  doc.setFillColor(17, 24, 39)
  doc.roundedRect(margin, cursorY, maxWidth, 58, 6, 6, 'F')
  doc.setTextColor(255, 255, 255)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(15)
  doc.text('ZenFlow AI - Complete 7-Layer Exam Analysis Report', margin + 14, cursorY + 24)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(209, 213, 219)
  const cleanSourceName = sanitizeForPdf(filename)
  const dateLabel = new Date().toLocaleDateString(undefined, { dateStyle: 'medium' })
  doc.text(`Source: ${cleanSourceName}   |   Generated: ${dateLabel}`, margin + 14, cursorY + 42)
  cursorY += 74

  const renderMarkdownBlock = (markdownText: string) => {
    const lines = markdownText.split('\n')
    let i = 0

    while (i < lines.length) {
      const rawLine = lines[i]
      const line = rawLine.trim()

      if (!line) {
        cursorY += 6
        i += 1
        continue
      }

      if (/^---+$/.test(line)) {
        ensureSpace(14)
        doc.setDrawColor(229, 231, 235)
        doc.line(margin, cursorY + 4, pageWidth - margin, cursorY + 4)
        cursorY += 14
        i += 1
        continue
      }

      // GFM Table
      if (
        line.includes('|') &&
        i + 1 < lines.length &&
        isTableSeparatorLine(lines[i + 1])
      ) {
        const headers = parseTableRow(line)
        i += 2
        const rows: string[][] = []
        while (i < lines.length && lines[i].trim().includes('|') && !isTableSeparatorLine(lines[i])) {
          const row = parseTableRow(lines[i])
          if (row.some((c) => c.length > 0)) {
            while (row.length < headers.length) row.push('')
            rows.push(row.slice(0, headers.length))
          }
          i += 1
        }

        ensureSpace(50)
        autoTable(doc, {
          startY: cursorY,
          head: [headers],
          body: rows,
          margin: { left: margin, right: margin, top: margin, bottom: margin + 16 },
          styles: {
            font: 'helvetica',
            fontSize: 8.5,
            cellPadding: 5,
            textColor: [31, 41, 55],
            lineColor: [229, 231, 235],
            lineWidth: 0.5,
            overflow: 'linebreak',
          },
          headStyles: {
            fillColor: [24, 24, 27],
            textColor: [255, 255, 255],
            fontStyle: 'bold',
            fontSize: 8.5,
          },
          alternateRowStyles: {
            fillColor: [249, 250, 251],
          },
        })

        const finalY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY
        cursorY = (finalY ?? cursorY + 40) + 12
        continue
      }

      // Section Heading (##)
      if (line.startsWith('## ')) {
        const heading = sanitizeForPdf(line.replace(/^##\s*/, ''))
        ensureSpace(32)
        cursorY += 6
        doc.setFillColor(243, 244, 246)
        doc.roundedRect(margin, cursorY, maxWidth, 24, 4, 4, 'F')
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(11.5)
        doc.setTextColor(17, 24, 39)
        doc.text(heading, margin + 10, cursorY + 16)
        cursorY += 32
        i += 1
        continue
      }

      // Subheading (### or ####)
      if (line.startsWith('### ') || line.startsWith('#### ')) {
        const sub = sanitizeForPdf(line.replace(/^#{3,4}\s*/, ''))
        ensureSpace(22)
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(10.5)
        doc.setTextColor(31, 41, 55)
        const wrapped = doc.splitTextToSize(sub, maxWidth)
        doc.text(wrapped, margin, cursorY + 12)
        cursorY += wrapped.length * 14 + 4
        i += 1
        continue
      }

      // Bullet / Checkbox
      if (/^[-*]\s+/.test(line)) {
        const isCheckbox = /^[-*]\s+\[[\sxX]?\]\s*/.test(line)
        const cleanBody = sanitizeForPdf(
          line.replace(/^[-*]\s+\[[\sxX]?\]\s*/, '').replace(/^[-*]\s+/, ''),
        )
        const prefix = isCheckbox ? '[ ] ' : '- '
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(9.5)
        doc.setTextColor(55, 65, 81)
        const wrapped = doc.splitTextToSize(`${prefix}${cleanBody}`, maxWidth - 10)
        ensureSpace(wrapped.length * 13 + 4)
        doc.text(wrapped, margin + 8, cursorY + 10)
        cursorY += wrapped.length * 13 + 3
        i += 1
        continue
      }

      // Paragraph
      const text = sanitizeForPdf(line)
      if (text) {
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(9.5)
        doc.setTextColor(55, 65, 81)
        const wrapped = doc.splitTextToSize(text, maxWidth)
        ensureSpace(wrapped.length * 13 + 6)
        doc.text(wrapped, margin, cursorY + 10)
        cursorY += wrapped.length * 13 + 5
      }
      i += 1
    }
  }

  renderMarkdownBlock(fullReport)

  if (roadmap?.trim()) {
    doc.addPage()
    cursorY = margin
    renderMarkdownBlock(`## ORDERED STUDY ROADMAP\n\n${roadmap.trim()}`)
  }

  // Add footer page numbers
  const totalPages = doc.getNumberOfPages()
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(156, 163, 175)
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - margin, pageHeight - 20, { align: 'right' })
  }

  const baseName = filename.replace(/\.pdf$/i, '').replace(/[^a-z0-9-_]+/gi, '-').replace(/^-|-$/g, '') || 'exam-analysis'
  doc.save(`${baseName}-full-report.pdf`)
}
