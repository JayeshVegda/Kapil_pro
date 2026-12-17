import { CheckCircle2 } from 'lucide-react'
import { formatFullDate } from '@/lib/date'
import { formatInrInteger } from '@/lib/inr-format'
import type { SavedPaymentReceipt } from '@/data/payments'

export function SavedPaymentConfirmation({ payment, currentOutstanding = null, heading = 'Latest saved payment confirmed' }: {
  payment: Pick<SavedPaymentReceipt, 'date' | 'customerName' | 'amount'> & { mode: string }
  currentOutstanding?: number | null
  heading?: string
}) {
  return (
    <section className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 shadow-sm">
      <div className="flex items-start gap-3">
        <CheckCircle2 className="mt-0.5 h-4 w-4 text-emerald-700" />
        <div>
          <p className="text-sm font-semibold text-emerald-800">{heading}</p>
          <p className="mt-1 text-xs text-emerald-700">
            {formatFullDate(payment.date)} - {payment.customerName} - {formatInrInteger(payment.amount)} {payment.mode && `(${payment.mode})`}
          </p>
        </div>
      </div>
      {currentOutstanding !== null && (
        <p className="mt-2 pl-7 text-xs text-emerald-700">
          Updated balance now: {formatInrInteger(Math.abs(currentOutstanding))} {currentOutstanding >= 0 ? 'Outstanding' : 'Advance'}
        </p>
      )}
    </section>
  )
}
