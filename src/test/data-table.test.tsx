import { renderToStaticMarkup } from 'react-dom/server'
import type { ColumnDef } from '@tanstack/react-table'
import { describe, expect, it } from 'vitest'
import { DataTable } from '@/components/ui/data-table'

const columns: ColumnDef<{ name: string; warning?: boolean }, unknown>[] = [{ header: 'Party', accessorKey: 'name' }]
const compact = {
  toolbar: (control: React.ReactNode) => <div aria-label="Drafts toolbar">{control}</div>,
  highlightRow: (row: { warning?: boolean }) => Boolean(row.warning),
  footerNote: 'Nothing posts until you confirm.',
}

describe('compact DataTable', () => {
  it('keeps the toolbar but hides headers and the footer when empty', () => {
    const html = renderToStaticMarkup(<DataTable data={[]} columns={columns} compact={compact} empty="No casting drafts." />)
    expect(html).toContain('aria-label="Columns"')
    expect(html).toContain('No casting drafts.')
    expect(html).not.toMatch(/<thead|0 rows|Rows per page|Nothing posts/)
  })

  it('highlights flagged rows and only shows pagination when necessary', () => {
    const html = renderToStaticMarkup(<DataTable data={[{ name: 'Demo One', warning: true }]} columns={columns} compact={compact} />)
    expect(html).toMatch(/<thead[^>]+sticky/)
    expect(html).toContain('border-l-amber-300')
    expect(html).toContain('Nothing posts until you confirm.')
    expect(html).not.toContain('Rows per page')
    const many: { name: string; warning?: boolean }[] = Array.from({ length: 26 }, (_, i) => ({ name: `Party ${i}` }))
    expect(renderToStaticMarkup(<DataTable data={many} columns={columns} compact={compact} />)).toContain('Rows per page')
  })

  it('leaves the default table behavior unchanged', () => {
    const html = renderToStaticMarkup(<DataTable data={[]} columns={columns} />)
    expect(html).toMatch(/<thead/)
    expect(html).toContain('0 rows')
    expect(html).toContain('Rows per page')
  })
})
