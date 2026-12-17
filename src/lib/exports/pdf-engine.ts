/**
 * The one PDF engine for every report in the app.
 *
 * Every export (party statement, sales register, book register, company report)
 * renders through this module so they all share one look: slate header band,
 * summary chips, zebra tables, right-aligned amounts, numbered footer.
 *
 * Uses the app's own Geist font (embedded via pdf-fonts.ts) — jsPDF's built-in
 * Helvetica is Latin-1 only and turns the rupee sign into garbage.
 */
import type { jsPDF } from 'jspdf'

export type PdfAlign = 'left' | 'right' | 'center'

export type PdfColumn = {
  header: string
  align?: PdfAlign
  /** Fixed width in pt; omitted columns share the remaining width. */
  width?: number
}

export type PdfSummaryItem = { label: string; value: string }

export type PdfTableSection = {
  kind: 'table'
  title?: string
  note?: string
  columns: PdfColumn[]
  rows: Array<Array<string | number>>
  /** Rendered bold above a top border, e.g. a totals line. */
  footerRow?: Array<string | number>
}

export type PdfKeyValueSection = {
  kind: 'keyValues'
  title?: string
  rows: PdfSummaryItem[]
}

export type PdfSection = PdfTableSection | PdfKeyValueSection

export type PdfReportSpec = {
  title: string
  subtitle?: string
  summary?: PdfSummaryItem[]
  sections: PdfSection[]
  orientation?: 'portrait' | 'landscape'
}

// Palette mirrors the app: sidebar slate, soft slate dividers, blue accent.
const INK = { r: 15, g: 23, b: 42 } // slate-900
const BAND = { r: 30, g: 42, b: 59 } // #1e2a3b sidebar
const MUTED = { r: 100, g: 116, b: 139 } // slate-500
const LINE = { r: 226, g: 232, b: 240 } // slate-200
const ZEBRA = { r: 248, g: 250, b: 252 } // slate-50

const MARGIN = 32
const BAND_HEIGHT = 64

async function loadPdfDeps() {
  const [{ jsPDF }, autoTableModule, fonts] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
    import('@/lib/exports/pdf-fonts'),
  ])
  return { jsPDF, autoTable: autoTableModule.default, fonts }
}

function registerFonts(doc: jsPDF, fonts: { PDF_FONT_FAMILY: string; GEIST_PDF_REGULAR_B64: string; GEIST_PDF_BOLD_B64: string }) {
  // Always register the VFS data for this document instance.
  // The fontsRegistered guard was unreliable: in a code-split build the jsPDF
  // API.vFS object can be empty on subsequent loads even though the flag was true,
  // leaving metadata.Unicode undefined and crashing doc.text().
  doc.addFileToVFS('GeistPdf-Regular.ttf', fonts.GEIST_PDF_REGULAR_B64)
  doc.addFileToVFS('GeistPdf-Bold.ttf', fonts.GEIST_PDF_BOLD_B64)
  doc.addFont('GeistPdf-Regular.ttf', fonts.PDF_FONT_FAMILY, 'normal')
  doc.addFont('GeistPdf-Bold.ttf', fonts.PDF_FONT_FAMILY, 'bold')
  doc.setFont(fonts.PDF_FONT_FAMILY, 'normal')
}

function drawHeaderBand(doc: jsPDF, family: string, spec: PdfReportSpec) {
  const pageWidth = doc.internal.pageSize.getWidth()
  doc.setFillColor(BAND.r, BAND.g, BAND.b)
  doc.rect(0, 0, pageWidth, BAND_HEIGHT, 'F')

  doc.setFont(family, 'bold')
  doc.setFontSize(15)
  doc.setTextColor(255, 255, 255)
  doc.text(spec.title, MARGIN, 27)

  if (spec.subtitle) {
    doc.setFont(family, 'normal')
    doc.setFontSize(8.5)
    doc.setTextColor(203, 213, 225) // slate-300
    doc.text(spec.subtitle, MARGIN, 42)
  }

  doc.setFont(family, 'bold')
  doc.setFontSize(8.5)
  doc.setTextColor(148, 163, 184) // slate-400
  doc.text('KAPIL PRODUCTS', pageWidth - MARGIN, 27, { align: 'right' })
  doc.setTextColor(INK.r, INK.g, INK.b)
}

function drawSummaryChips(doc: jsPDF, family: string, summary: PdfSummaryItem[], startY: number) {
  const pageWidth = doc.internal.pageSize.getWidth()
  const gap = 8
  const chipWidth = (pageWidth - MARGIN * 2 - gap * (summary.length - 1)) / summary.length
  const chipHeight = 34

  summary.forEach((item, index) => {
    const x = MARGIN + index * (chipWidth + gap)
    doc.setFillColor(ZEBRA.r, ZEBRA.g, ZEBRA.b)
    doc.setDrawColor(LINE.r, LINE.g, LINE.b)
    doc.roundedRect(x, startY, chipWidth, chipHeight, 3, 3, 'FD')

    doc.setFont(family, 'normal')
    doc.setFontSize(6.5)
    doc.setTextColor(MUTED.r, MUTED.g, MUTED.b)
    doc.text(item.label.toUpperCase(), x + 8, startY + 12)

    doc.setFont(family, 'bold')
    doc.setFontSize(10.5)
    doc.setTextColor(INK.r, INK.g, INK.b)
    doc.text(item.value, x + 8, startY + 26)
  })

  return startY + chipHeight
}

function drawFooter(doc: jsPDF, family: string, page = doc.getNumberOfPages()) {
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  doc.setDrawColor(LINE.r, LINE.g, LINE.b)
  doc.line(MARGIN, pageHeight - 26, pageWidth - MARGIN, pageHeight - 26)
  doc.setFont(family, 'normal')
  doc.setFontSize(7.5)
  doc.setTextColor(MUTED.r, MUTED.g, MUTED.b)
  doc.text('Kapil Products — generated from Kapil Pro', MARGIN, pageHeight - 15)
  doc.text(`Page ${page}`, pageWidth - MARGIN, pageHeight - 15, { align: 'right' })
  doc.setTextColor(INK.r, INK.g, INK.b)
}

export async function createStyledPdf(spec: PdfReportSpec): Promise<jsPDF> {
  const { jsPDF, autoTable, fonts } = await loadPdfDeps()
  const doc = new jsPDF({ orientation: spec.orientation ?? 'portrait', unit: 'pt', format: 'a4' })
  registerFonts(doc, fonts)
  const family = fonts.PDF_FONT_FAMILY

  drawHeaderBand(doc, family, spec)
  let cursorY = BAND_HEIGHT + 14
  if (spec.summary && spec.summary.length > 0) {
    cursorY = drawSummaryChips(doc, family, spec.summary, cursorY) + 12
  }

  for (const section of spec.sections) {
    if (section.kind === 'keyValues') {
      autoTable(doc, {
        startY: cursorY + (section.title ? 16 : 0),
        theme: 'plain',
        body: section.rows.map((row) => [row.label, row.value]),
        styles: { font: family, fontSize: 8.5, cellPadding: { top: 4, bottom: 4, left: 0, right: 8 }, textColor: [INK.r, INK.g, INK.b] },
        columnStyles: {
          0: { textColor: [MUTED.r, MUTED.g, MUTED.b], cellWidth: 150 },
          1: { fontStyle: 'bold' },
        },
        margin: { left: MARGIN, right: MARGIN, bottom: 40 },
        willDrawPage: () => {
          if (section.title) drawSectionTitle(doc, family, section.title, cursorY)
        },
        didDrawPage: () => drawFooter(doc, family),
      })
    } else {
      const columnStyles: Record<number, { halign?: PdfAlign; cellWidth?: number }> = {}
      section.columns.forEach((column, index) => {
        columnStyles[index] = {
          ...(column.align ? { halign: column.align } : {}),
          ...(column.width ? { cellWidth: column.width } : {}),
        }
      })
      const body: Array<Array<string | number>> = [...section.rows]
      const footRows = section.footerRow ? [section.footerRow.map(String)] : undefined

      autoTable(doc, {
        startY: cursorY + (section.title ? 16 : 0),
        head: [section.columns.map((column) => column.header)],
        body,
        foot: footRows,
        showFoot: 'lastPage',
        styles: {
          font: family,
          fontSize: 8,
          cellPadding: { top: 4.5, bottom: 4.5, left: 6, right: 6 },
          overflow: 'linebreak',
          valign: 'middle',
          lineColor: [LINE.r, LINE.g, LINE.b],
          lineWidth: 0.4,
          textColor: [INK.r, INK.g, INK.b],
        },
        headStyles: {
          font: family,
          fontStyle: 'bold',
          fillColor: [BAND.r, BAND.g, BAND.b],
          textColor: 255,
          fontSize: 7.5,
          cellPadding: { top: 5.5, bottom: 5.5, left: 6, right: 6 },
        },
        footStyles: {
          font: family,
          fontStyle: 'bold',
          fillColor: [ZEBRA.r, ZEBRA.g, ZEBRA.b],
          textColor: [INK.r, INK.g, INK.b],
          lineColor: [LINE.r, LINE.g, LINE.b],
          lineWidth: 0.4,
        },
        alternateRowStyles: { fillColor: [ZEBRA.r, ZEBRA.g, ZEBRA.b] },
        columnStyles,
        margin: { left: MARGIN, right: MARGIN, bottom: 40 },
        willDrawPage: (data) => {
          // Repeat the header band on subsequent pages, without the summary chips.
          if (data.pageNumber > 1) drawHeaderBand(doc, family, spec)
        },
        didDrawPage: () => {
          if (section.title) drawSectionTitle(doc, family, section.title, cursorY)
          drawFooter(doc, family)
        },
      })
    }
    cursorY = lastAutoTableY(doc) + 18
  }

  // Single-section documents may not have drawn a footer (plain theme edge cases).
  if (spec.sections.length === 0) drawFooter(doc, family)

  return doc
}

function drawSectionTitle(doc: jsPDF, family: string, title: string, y: number) {
  doc.setFont(family, 'bold')
  doc.setFontSize(9)
  doc.setTextColor(INK.r, INK.g, INK.b)
  doc.text(title, MARGIN, y + 6)
}

function lastAutoTableY(doc: jsPDF) {
  return (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? BAND_HEIGHT + 20
}

/**
 * Compat shape used by the existing pages: one table plus a summary strip.
 * `numericColumns` marks which columns right-align (amounts, quantities).
 */
export async function createSimpleTablePdf(input: {
  title: string
  subtitle?: string
  columns: string[]
  rows: Array<Array<string | number>>
  summary?: PdfSummaryItem[]
  numericColumns?: number[]
  orientation?: 'portrait' | 'landscape'
  footerRow?: Array<string | number>
}): Promise<jsPDF> {
  const numeric = new Set(input.numericColumns ?? inferNumericColumns(input.columns))
  return createStyledPdf({
    title: input.title,
    subtitle: input.subtitle,
    summary: input.summary,
    orientation: input.orientation ?? (input.columns.length > 6 ? 'landscape' : 'portrait'),
    sections: [
      {
        kind: 'table',
        columns: input.columns.map((header, index) => ({ header, align: numeric.has(index) ? 'right' : 'left' })),
        rows: input.rows,
        footerRow: input.footerRow,
      },
    ],
  })
}

const NUMERIC_HEADER = /(amount|balance|debit|credit|rate|total|qty|quantity|bags|value|paid|due|advance|transport|gst|bills|payments|count|kg)/i

/** Right-align columns whose headers look numeric — same heuristic family as the XLSX writer. */
export function inferNumericColumns(headers: string[]): number[] {
  return headers.flatMap((header, index) => (NUMERIC_HEADER.test(String(header)) ? [index] : []))
}

export type PdfMonthlySpec = {
  monthLabel: string
  overview: Array<{ title: string; metrics: PdfSummaryItem[] }>
  analysis: Array<PdfTableSection & { group: 'items' | 'sales' | 'purchase' | 'casting' | 'activity' | 'receipts' | 'trends' | 'balances' }>
  balances: {
    asOf: string
    sections: Array<{ title: string; total: string; detail: PdfSummaryItem[]; rows: PdfSummaryItem[] }>
  }
  chitties: Array<
    | { module: 'Sales'; kind: 'bill'; id: string; date: string }
    | { module: 'Purchase'; kind: 'bill'; id: string; date: string }
    | { module: 'Casting'; kind: 'session'; id: string; date: string }
  >
}

type MonthlyChitty = PdfMonthlySpec['chitties'][number]
type MonthlyAnalysis = PdfMonthlySpec['analysis'][number]
type ChittyImage = { bytes: Uint8Array; cssWidth: number }

export async function createMonthlyChittyPdf(report: PdfMonthlySpec, renderChitty?: (entry: MonthlyChitty, index: number) => Promise<ChittyImage>): Promise<jsPDF> {
  const { jsPDF, fonts } = await loadPdfDeps()
  const doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true })
  registerFonts(doc, fonts)
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const margin = 26
  const bodyWidth = pageWidth - margin * 2
  const bottom = pageHeight - 47
  const lightInk = { r: 71, g: 85, b: 105 } // slate-600
  const accent = { r: 30, g: 64, b: 175 } // blue-800

  function font(size: number, bold = false, color = INK) {
    doc.setFont(fonts.PDF_FONT_FAMILY, bold ? 'bold' : 'normal')
    doc.setFontSize(size).setTextColor(color.r, color.g, color.b)
  }
  function rule(x: number, y: number, w: number) {
    doc.setDrawColor(LINE.r, LINE.g, LINE.b).setLineWidth(0.6).line(x, y, x + w, y)
  }
  function fill(x: number, y: number, w: number, h: number, color = ZEBRA) {
    doc.setFillColor(color.r, color.g, color.b).rect(x, y, w, h, 'F')
  }
  function fitted(text: string, x: number, y: number, width: number, align: 'left' | 'right' = 'left') {
    const size = doc.getFontSize()
    const measured = doc.getTextWidth(text)
    if (measured > width) doc.setFontSize(size * width / measured)
    doc.text(text, x, y, { align })
    doc.setFontSize(size)
  }
  function pageHeading(title: string, detail?: string) {
    font(8, true, accent)
    doc.text('KAPIL PRODUCTS', margin, 27)
    font(8, false, lightInk)
    doc.text(report.monthLabel, pageWidth - margin, 27, { align: 'right' })
    font(14, true)
    doc.text(title, margin, 47)
    if (detail) {
      font(8, false, lightInk)
      doc.text(detail, pageWidth - margin, 47, { align: 'right' })
    }
    rule(margin, 56, bodyWidth)
  }

  const tint = { r: 239, g: 246, b: 255 }
  const contents: Array<{ title: string; page: number }> = []
  let contentsY = 0
  function sectionStart(title: string, detail?: string) {
    doc.addPage()
    pageHeading(title, detail)
    contents.push({ title, page: doc.getNumberOfPages() })
  }
  function overview() {
    pageHeading('Monthly overview')
    let y = 82
    const balanceWidth = (bodyWidth - 8 * (report.balances.sections.length - 1)) / report.balances.sections.length
    let balanceBottom = y
    for (const [i, section] of report.balances.sections.entries()) {
      const x = margin + i * (balanceWidth + 8)
      fill(x, y - 8, balanceWidth, 44, tint)
      font(8.5, true, lightInk)
      doc.text(section.title, x + 9, y + 6)
      font(17, true)
      fitted(section.total, x + 9, y + 26, balanceWidth - 18)
      let lineY = y + 51
      for (const entry of section.detail) {
        font(8, false, lightInk)
        fitted(entry.label, x + 9, lineY, balanceWidth * 0.6 - 12)
        font(8.5, true)
        fitted(entry.value, x + balanceWidth - 8, lineY, balanceWidth * 0.4 - 10, 'right')
        lineY += 12
      }
      rule(x, lineY - 7, balanceWidth)
      balanceBottom = Math.max(balanceBottom, lineY)
    }
    y = balanceBottom + 16
    for (const group of report.overview) {
      font(11, true)
      doc.text(group.title, margin, y)
      const major = group.metrics.slice(0, 2)
      const minor = group.metrics.slice(2)
      const gap = 8
      const majorWidth = (bodyWidth - gap) / 2
      major.forEach(({ label, value }, i) => {
        const x = margin + i * (majorWidth + gap)
        fill(x, y + 8, majorWidth, 35, group.title === 'Sales' ? tint : ZEBRA)
        font(8.5, true, lightInk)
        fitted(label, x + 9, y + 20, majorWidth - 18)
        font(17, true)
        fitted(value, x + 9, y + 35, majorWidth - 18)
      })
      const minorWidth = bodyWidth / Math.max(1, minor.length)
      minor.forEach(({ label, value }, i) => {
        const x = margin + i * minorWidth
        font(8, false, lightInk)
        fitted(label, x, y + 56, minorWidth - 7)
        font(10, true)
        fitted(value, x, y + 68, minorWidth - 7)
      })
      const end = y + (minor.length ? 78 : 51)
      rule(margin, end, bodyWidth)
      y = end + 17
    }
    contentsY = y + 3
  }

  function overviewContents() {
    if (!contents.length) return
    doc.setPage(1)
    font(10, true)
    doc.text('In this report', margin, contentsY)
    const width = (bodyWidth - 24) / 2
    contents.forEach(({ title, page }, index) => {
      const col = index % 2
      const x = margin + col * (width + 24)
      const y = contentsY + 18 + Math.floor(index / 2) * 19
      font(8.5, true, accent)
      fitted(title, x, y, width - 30)
      doc.text(String(page), x + width, y, { align: 'right' })
      rule(x, y + 5, width)
      doc.link(x, y - 10, width, 17, { pageNumber: page })
    })
  }

  function tablePages(group: MonthlyAnalysis['group']) {
    const sections = report.analysis.filter((section) => section.group === group)
    if (!sections.length) {
      if (group !== 'items') return
      sectionStart('Items and rates')
      font(9, false, lightInk)
      doc.text('No items or materials recorded this month.', margin, 80)
      return
    }
    const items = group === 'items'
    const activity = group === 'activity'
    const grouped = items || group === 'balances'
    if (!items && !activity && sections.every((section) => !section.rows.length)) return
    const pageTitle = group === 'balances' ? 'Balances by party' : items ? 'Items and rates' : sections[0].title ?? 'Monthly detail'
    const top = 68
    function startPage(continued = false) {
      if (continued) {
        doc.addPage()
        pageHeading(pageTitle, 'Continued')
      } else {
        sectionStart(pageTitle)
      }
      return top
    }
    const widthsFor = (section: MonthlyAnalysis) => {
      const weights = section.columns.map((col, i) => col.width ?? (i === 0 ? 34 : 66 / (section.columns.length - 1)))
      const weightTotal = weights.reduce((a, b) => a + b, 0)
      return weights.map((width) => width * bodyWidth / weightTotal)
    }
    // Try standard spacing first. Compact only an item section that would otherwise spill.
    const standardItemsHeight = items ? sections.reduce((sum, section) => {
      const widths = widthsFor(section)
      const measured = [...section.rows, ...(section.footerRow ? [section.footerRow] : [])]
      return sum + 39 + measured.reduce((height, cells, index) => {
        font(8.3, Boolean(section.footerRow && index === measured.length - 1))
        const lines = Math.max(...cells.map((cell, i) => section.columns[i].align === 'right' ? 1 : doc.splitTextToSize(String(cell || ' '), widths[i] - 8).length))
        return height + 10.2 * lines + 8
      }, 0)
    }, 0) : 0
    const compact = items && standardItemsHeight > bottom - top
    let y = startPage()
    for (const section of sections) {
      const widths = widthsFor(section)
      const lineHeight = compact ? 9 : 10.2
      const cellPadding = compact ? 2.5 : 4
      const fontSize = compact ? 7.6 : 8.3
      function tableHead(repeated = false) {
        if (grouped) {
          font(9, true)
          doc.text(`${section.title}${repeated ? ' (continued)' : ''}`, margin, y + 8)
          y += 13
        }
        fill(margin, y, bodyWidth, 15)
        font(7.5, true, lightInk)
        let x = margin
        section.columns.forEach((col, i) => {
          const right = col.align === 'right'
          fitted(col.header, right ? x + widths[i] - 4 : x + 4, y + 10, widths[i] - 8, right ? 'right' : 'left')
          x += widths[i]
        })
        y += 15
      }
      function parseRow(cells: Array<string | number>) {
        const entries = section.columns.map((_, i) => String(cells[i] ?? '').split('\n'))
        const bands = Math.max(...entries.map((cell) => cell.length))
        const lines: string[][] = entries.map(() => [])
        // Match each named item with its quantity and rate even when a name wraps.
        for (let band = 0; band < bands; band++) {
          const bandCells = entries.map((entry, i): string[] => section.columns[i].align === 'right'
            ? [entry[band] ?? ''] : doc.splitTextToSize(entry[band] || ' ', widths[i] - 8))
          const bandHeight = Math.max(...bandCells.map((entry) => entry.length))
          bandCells.forEach((cell, i) => {
            for (let line = 0; line < bandHeight; line++) lines[i].push(cell[line] ?? '')
          })
        }
        return lines
      }
      if (y + 65 > bottom) y = startPage(true)
      if (section.note) {
        font(8, false, lightInk)
        const note: string[] = doc.splitTextToSize(section.note, bodyWidth)
        note.forEach((line, index) => doc.text(line, margin, y + 8 + index * 10))
        y += note.length * 10 + 5
      }
      tableHead()

      function prepare(cells: Array<string | number>, total = false) {
        const isDay = activity && Boolean(cells[0])
        font(fontSize, total || isDay)
        const lines = parseRow(cells)
        const count = Math.max(...lines.map((cell) => cell.length))
        return { cells, total, isDay, lines, count, height: count * lineHeight + 2 * cellPadding }
      }
      type TableRow = ReturnType<typeof prepare>
      function drawRow(row: TableRow, offset: number, take: number, shaded = false) {
        const height = take * lineHeight + 2 * cellPadding
        if (row.total || row.isDay || shaded) fill(margin, y, bodyWidth, height, row.isDay ? tint : ZEBRA)
        if (row.total) rule(margin, y, bodyWidth)
        font(fontSize, row.total || row.isDay)
        let x = margin
        row.lines.forEach((cell, i) => {
          const right = section.columns[i].align === 'right'
          cell.slice(offset, offset + take).forEach((line, n) => {
            if (line.trim()) fitted(line, right ? x + widths[i] - 4 : x + 4, y + cellPadding + fontSize + n * lineHeight, widths[i] - 8, right ? 'right' : 'left')
          })
          x += widths[i]
        })
        y += height
      }
      const rows = section.rows.map((cells) => prepare(cells))
      if (section.footerRow) rows.push(prepare(section.footerRow, true))
      if (!section.rows.length) {
        font(8, false, lightInk)
        doc.text('No records this month.', margin + 4, y + 10)
        y += 16
      }
      const pageBodyHeight = bottom - top - (grouped ? 28 : 15)
      let activeDay = ''
      function continueTable(showDay: boolean) {
        y = startPage(true)
        tableHead(true)
        if (activity && showDay && activeDay) {
          const heading = prepare([activeDay, 'Continued', '', ''])
          drawRow(heading, 0, heading.count)
        }
      }
      for (const [index, row] of rows.entries()) {
        const next = rows[index + 1]
        const keepWithNext = next && (row.isDay || next.total) ? next.height : 0
        const wholeHeight = row.height + keepWithNext
        const contextHeight = activity && !row.isDay && activeDay ? 2 * lineHeight + 2 * cellPadding : 0
        if (y + wholeHeight > bottom && wholeHeight + contextHeight <= pageBodyHeight) {
          continueTable(!row.isDay)
        }
        if (row.isDay) activeDay = String(row.cells[0])
        let offset = 0
        while (offset < row.count) {
          const remaining = Math.floor((bottom - y - 2 * cellPadding) / lineHeight)
          if (remaining < 1) {
            continueTable(!row.isDay || offset > 0)
            continue
          }
          const take = Math.min(row.count - offset, remaining)
          drawRow(row, offset, take, index % 2 === 1)
          offset += take
        }
      }
      y += grouped ? 13 : 0
    }
  }

  doc.setProperties({ title: `Monthly ${renderChitty ? 'chitties' : 'report'} · ${report.monthLabel}`, author: 'Kapil Products' })
  if (!renderChitty) {
    overview()
    for (const section of ['balances', 'sales', 'receipts', 'purchase', 'casting', 'items', 'activity', 'trends'] as const) tablePages(section)
  }
  const appendixTop = 66
  const gap = 10
  const columnWidth = (bodyWidth - gap) / 2
  let module: MonthlyChitty['module'] | undefined
  let y = appendixTop
  let rowCount = 0
  let row: Array<ChittyImage & { width: number; height: number }> = []
  let firstAppendixPage = true
  function appendixPage(continued: boolean) {
    const title = `${module} chitties`
    if (continued) {
      doc.addPage()
      pageHeading(title, 'Continued')
    } else if (!module) {
      pageHeading('Monthly chitties')
    } else if (firstAppendixPage) {
      pageHeading(title)
      firstAppendixPage = false
    } else {
      sectionStart(title)
    }
    y = appendixTop
    rowCount = 0
  }
  function writeRow() {
    if (!row.length) return
    const height = Math.max(...row.map((image) => image.height))
    if (rowCount === 3 || y + height > bottom) appendixPage(true)
    row.forEach((image, i) => {
      doc.addImage(image.bytes, 'JPEG', margin + i * (columnWidth + gap), y, image.width, image.height)
    })
    y += height + gap
    rowCount++
    row = []
  }
  if (renderChitty && !report.chitties.length) {
    appendixPage(false)
    font(9, false, lightInk)
    doc.text('No chitties for this month.', margin, 80)
  }
  if (renderChitty) for (const [index, entry] of report.chitties.entries()) {
    if (module !== entry.module) {
      writeRow()
      module = entry.module
      appendixPage(false)
    }
    const image = await renderChitty(entry, index)
    const dimensions = doc.getImageProperties(image.bytes)
    const ratio = dimensions.height / dimensions.width
    const maxHeight = bottom - appendixTop
    const width = Math.min(columnWidth, image.cssWidth * 0.75)
    if (width * ratio > (maxHeight - gap) / 2) {
      writeRow()
      // A tall ticket gets its own row with more room for the original detail.
      const fullWidth = Math.min(bodyWidth, image.cssWidth * 0.75, maxHeight / ratio)
      row = [{ ...image, width: fullWidth, height: fullWidth * ratio }]
      writeRow()
    } else {
      row.push({ ...image, width, height: width * ratio })
      if (row.length === 2) writeRow()
    }
  }
  writeRow()

  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i)
    rule(margin, pageHeight - 37, bodyWidth)
    font(8, false, lightInk)
    doc.text(`Kapil Products  ·  ${report.monthLabel}`, margin, pageHeight - 22)
    doc.text(`${i} / ${pages}`, pageWidth - margin, pageHeight - 22, { align: 'right' })
  }
  if (!renderChitty) overviewContents()
  doc.setPage(1)
  return doc
}
