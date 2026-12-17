import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type { ReactNode } from 'react'
import { getFontEmbedCSS } from 'html-to-image'
import { BillPrintLayout, BILL_PRINT_PAGE_WIDTH_CM } from '@/components/billing/bill-print-layout'
import { BillChitty } from '@/components/suppliers/bill-chitty'
import { buildPurchaseBillPresentation } from '@/components/suppliers/purchase-bill-presentation'
import { CastingTicket } from '@/components/casting/casting-ticket'
import type { BackupSnapshot } from '@/data/backup'
import type { CastingSessionWithInputs } from '@/domain/casting-types'
import type { PurchaseReadModel } from '@/domain/purchase-read-model'
import { buildSalesPrintData, buildSalesPrintPreview, salesPrintLayoutProps } from '@/domain/sales-print-data'
import { BILL_PREVIEW_CARD_CLASS } from '@/lib/bill-print-export'
import { exportNodeAsJpgBlob } from '@/lib/image-export'
import type { PdfMonthlySpec } from './pdf-engine'

export function monthlyChittyRenderer(snapshot: BackupSnapshot, purchase?: PurchaseReadModel, sessions?: CastingSessionWithInputs[]) {
  const sales = buildSalesPrintData(snapshot.data)
  const bills = new Map(sales.bills.map((bill) => [bill.id, bill]))
  const purchaseBills = new Map(purchase?.bills.map((bill) => [bill.id, bill]))
  const casting = new Map(sessions?.map((session) => [session.id, session]))

  let fonts: Promise<string> | undefined
  async function capture(content: ReactNode, width: string, className = '') {
    const host = document.createElement('div')
    host.setAttribute('aria-hidden', 'true')
    host.style.cssText = `position:fixed;left:-10000px;top:0;background:white;width:${width}`
    const card = document.createElement('div')
    card.className = className
    card.style.width = '100%'
    host.append(card)
    document.body.append(host)
    const root = createRoot(card)
    try {
      flushSync(() => root.render(content))
      const cssWidth = card.getBoundingClientRect().width
      fonts ??= getFontEmbedCSS(document.body, { preferredFontFormat: 'woff2' })
      const bytes = await exportNodeAsJpgBlob(card, {
        quality: 0.92, preferredWidthPx: Math.round(cssWidth * 2), fontEmbedCSS: await fonts,
      })
      return { bytes: new Uint8Array(await bytes.arrayBuffer()), cssWidth }
    } finally {
      root.unmount()
      host.remove()
    }
  }

  return (entry: PdfMonthlySpec['chitties'][number]) => {
    if (entry.module === 'Sales') {
      const bill = bills.get(entry.id)
      const preview = bill ? buildSalesPrintPreview(sales, bill) : null
      if (!preview) throw new Error('Sales bill could not be found')
      return capture(<BillPrintLayout {...salesPrintLayoutProps(preview)} />, `${BILL_PRINT_PAGE_WIDTH_CM}cm`, BILL_PREVIEW_CARD_CLASS)
    }
    if (entry.module === 'Purchase') {
      const row = purchaseBills.get(entry.id)
      const context = row && purchase?.supplierContexts.get(row.supplierId)
      const bill = context?.bundle.bills.find((record) => record.id === entry.id)
      const detail = row && bill ? {
        bill, lines: row.lines, adjustments: row.adjustments, bardan: row.bardan,
        allocations: context?.bundle.allocations.filter((pin) => pin.billId === entry.id) ?? [],
      } : undefined
      const presentation = buildPurchaseBillPresentation(detail, context)
      if (!presentation) throw new Error('Purchase bill could not be found')
      return capture(<BillChitty data={presentation.chitty} mode="view" />, '672px')
    }
    const session = casting.get(entry.id)
    if (!session) throw new Error('Casting session could not be found')
    return capture(<CastingTicket session={session} printable />, '490px')
  }
}
