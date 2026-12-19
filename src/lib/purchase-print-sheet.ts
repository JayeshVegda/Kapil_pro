export const PURCHASE_SHEET_STYLES = `
  .purchase-a4-sheet { box-sizing:border-box; position:relative; width:210mm; height:296mm; background:white; color:#0f172a; }
  .purchase-print-slot { position:absolute; box-sizing:border-box; }
  .purchase-print-guide { position:absolute; left:105mm; border-left:1px dashed #94a3b8; }
  .purchase-print-copy { margin:0 0 .7mm; font-size:10px; line-height:1.2; font-weight:700; text-align:right; letter-spacing:.08em; }
  .purchase-compact-chitty { overflow-wrap:anywhere; padding:1.5mm 2mm; font-size:11px; line-height:1.25; border-color:#cbd5e1; }
  .purchase-compact-chitty > header { padding-bottom:1mm; border-bottom-width:1px; }
  .purchase-compact-chitty > header > div:first-child { gap:1mm 2mm; }
  .purchase-compact-chitty [data-chitty-part=firm] { font-size:14px; line-height:1.15; }
  .purchase-compact-chitty [data-chitty-part=supplier] { margin-top:1.2mm; gap:1mm; }
  .purchase-compact-chitty [data-chitty-part=supplier] > :last-child { font-size:12px; line-height:1.2; }
  .purchase-compact-chitty header > dl { margin-top:.9mm; gap:.5mm 2mm; }
  .purchase-compact-chitty > div, .purchase-compact-chitty > p { margin-top:1mm; }
  .purchase-compact-chitty ol > li { padding-top:.85mm; padding-bottom:.85mm; }
  .purchase-compact-chitty ol > li > div + div { margin-top:0; column-gap:1.5mm; }
  .purchase-compact-chitty [data-chitty-part=net] { margin-top:0; padding:.8mm 1.2mm; background:none; }
  .purchase-compact-chitty [data-chitty-part=net] > div { padding:0; }
  .purchase-compact-chitty [data-chitty-part=net] strong { font-size:12px; line-height:1.2; }
  .purchase-compact-chitty [data-chitty-part=credit-amount] { font-size:13px; line-height:1.2; }
  .purchase-compact-chitty [data-chitty-part=credit-total] { font-size:14px; line-height:1.2; }
  .purchase-compact-chitty [data-chitty-part=credit-summary] { font-size:13px; line-height:1.2; }
  .purchase-compact-chitty [data-chitty-part=breakdown] { margin-top:1mm; padding:0; background:none; border-color:#cbd5e1; border-radius:2px; line-height:1.25; }
  .purchase-compact-chitty [data-chitty-part=breakdown] h2 { font-size:10px; letter-spacing:.035em; padding:.6mm 1.2mm; }
  .purchase-compact-chitty [data-chitty-part=due] { margin-top:0; padding:1.2mm 1.5mm; }
  .purchase-compact-chitty [data-chitty-part=due] strong { font-size:15px; line-height:1.15; }
`

export function fitsPurchasePrintSheet(sheet: HTMLElement) {
  return Array.from(sheet.querySelectorAll<HTMLElement>('.purchase-print-slot')).every((slot) =>
    slot.scrollHeight <= slot.clientHeight + 1 && slot.scrollWidth <= slot.clientWidth + 1)
}

export function sizePurchaseCutGuide(sheet: HTMLElement) {
  const guide = sheet.querySelector<HTMLElement>('.purchase-print-guide')
  if (!guide) return
  const height = Math.max(0, ...Array.from(sheet.querySelectorAll<HTMLElement>('.purchase-print-slot > .purchase-compact-chitty'))
    .map((chitty) => chitty.offsetTop + chitty.offsetHeight))
  guide.style.height = `${height}px`
}

/** Use the same rendered sheet and stylesheet as the on-screen preview. */
export async function printPurchaseSheet(sheet: HTMLElement, title: string) {
  const frame = document.createElement('iframe')
  frame.title = 'Purchase chitty print document'
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;left:0;top:0;width:210mm;height:296mm;pointer-events:none;opacity:0;border:0'
  document.body.appendChild(frame)
  const doc = frame.contentDocument
  const win = frame.contentWindow
  if (!doc || !win) { frame.remove(); throw new Error('Could not open the print preview.') }

  try {
    doc.title = title
    const styles = [...document.head.querySelectorAll<HTMLStyleElement | HTMLLinkElement>('style, link[rel="stylesheet"]')]
    const waits = styles.map((style) => {
      if (style instanceof HTMLStyleElement) {
        doc.head.appendChild(doc.importNode(style, true))
        return Promise.resolve()
      }
      return new Promise<void>((resolve, reject) => {
        const link = doc.createElement('link')
        link.rel = 'stylesheet'
        link.href = style.href
        const timeout = window.setTimeout(() => reject(new Error('Print styles took too long to load. Try again.')), 5000)
        link.onload = () => { window.clearTimeout(timeout); resolve() }
        link.onerror = () => { window.clearTimeout(timeout); reject(new Error('Could not load the print styles. Try again.')) }
        doc.head.appendChild(link)
      })
    })
    const printStyles = doc.createElement('style')
    printStyles.textContent = `${PURCHASE_SHEET_STYLES}
      @page { size:A4 portrait; margin:0; }
      html, body { margin:0 !important; padding:0 !important; background:white !important; }
      @media print {
        body * { visibility:visible !important; }
        .purchase-a4-sheet { break-inside:avoid; }
      }`
    doc.head.appendChild(printStyles)
    const clone = doc.importNode(sheet, true)
    doc.body.appendChild(clone)
    await Promise.all(waits)
    await doc.fonts?.ready
    if (!fitsPurchasePrintSheet(clone)) throw new Error('This chitty is too large for the selected area.')
    sizePurchaseCutGuide(clone)
    win.addEventListener('afterprint', () => frame.remove(), { once: true })
    win.focus()
    win.print()
  } catch (error) {
    frame.remove()
    throw error
  }
}
