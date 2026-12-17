import { useState } from 'react'
import { flexRender, getCoreRowModel, getPaginationRowModel, getSortedRowModel, useReactTable, type ColumnDef, type PaginationState, type SortingState, type VisibilityState, type RowSelectionState } from '@tanstack/react-table'
import type { ReactNode } from 'react'
import { Columns3 } from 'lucide-react'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from './dropdown-menu'
import { buttonClass } from './form-control-classes'
import { cn } from '@/lib/utils'

export function DataTable<T>({ data, columns, loading = false, error, empty = 'No records found.', initialPageSize = 25, selectable = false, footerTotals, compact }: {
  data: T[]
  columns: ColumnDef<T, unknown>[]
  loading?: boolean
  error?: string
  empty?: string
  initialPageSize?: 25 | 50 | 100
  selectable?: boolean
  footerTotals?: ReactNode
  compact?: {
    toolbar: (columnControl: ReactNode) => ReactNode
    highlightRow?: (row: T) => boolean
    footerNote?: ReactNode
  }
}) {
  const [sorting, setSorting] = useState<SortingState>([])
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: initialPageSize })
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({})
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})
  const table = useReactTable({ data, columns, enableRowSelection: selectable, state: { sorting, pagination, columnVisibility, rowSelection }, onSortingChange: setSorting, onPaginationChange: setPagination, onColumnVisibilityChange: setColumnVisibility, onRowSelectionChange: setRowSelection, getCoreRowModel: getCoreRowModel(), getSortedRowModel: getSortedRowModel(), getPaginationRowModel: getPaginationRowModel() })
  const visibleRows = table.getRowModel().rows
  const showTable = !compact || (!loading && !error && visibleRows.length > 0)
  const showPagination = !compact || (showTable && table.getPageCount() > 1)
  return <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
    {compact ? compact.toolbar(<DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label="Columns" title="Columns" className={cn(buttonClass('secondary'), 'h-8 w-8 p-0')}><Columns3 size={15} aria-hidden /></button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        {table.getAllLeafColumns().map((column) => <DropdownMenuCheckboxItem key={column.id} checked={column.getIsVisible()}
          disabled={column.getIsVisible() && table.getVisibleLeafColumns().length === 1}
          onSelect={(event) => event.preventDefault()} onCheckedChange={(checked) => column.toggleVisibility(checked)}>
          {typeof column.columnDef.header === 'string' ? column.columnDef.header : column.id}
        </DropdownMenuCheckboxItem>)}
      </DropdownMenuContent>
    </DropdownMenu>) : <div className="flex items-center justify-end gap-3 border-b border-slate-100 px-3 py-1.5 text-xs text-slate-600">
      {selectable && <label className="mr-auto flex items-center gap-1.5"><input type="checkbox" checked={table.getIsAllPageRowsSelected()} onChange={table.getToggleAllPageRowsSelectedHandler()} /> Select page ({table.getSelectedRowModel().rows.length})</label>}
      <details className="relative"><summary className="cursor-pointer select-none">Columns</summary><div className="absolute right-0 z-30 min-w-36 rounded-lg border border-slate-200 bg-white p-2 shadow-sm">{table.getAllLeafColumns().map((column) => <label key={column.id} className="flex items-center gap-2 py-1"><input type="checkbox" checked={column.getIsVisible()} onChange={column.getToggleVisibilityHandler()} />{typeof column.columnDef.header === 'string' ? column.columnDef.header : column.id}</label>)}</div></details>
    </div>}
    {showTable && <div className={compact ? 'max-h-[65dvh] overflow-auto' : 'overflow-x-auto'} {...(compact && { role: 'region', 'aria-label': 'Drafts table', tabIndex: 0 })}>
      <table className={compact ? 'w-full min-w-[720px] border-separate border-spacing-0 text-xs' : 'w-full min-w-[700px] border-collapse text-sm'}>
        <thead className="sticky top-0 z-10 bg-slate-50">
          {table.getHeaderGroups().map((group) => <tr key={group.id}>{group.headers.map((header, index) => <th key={header.id} scope="col" className={`border-b border-slate-200 px-3 text-left text-xs font-semibold uppercase tracking-[0.08em] text-slate-500 ${compact ? 'py-1.5' : 'py-2'} ${index === 0 ? 'sticky left-0 z-20 bg-slate-50' : ''}`}>
            {header.isPlaceholder ? null : <button type="button" disabled={!header.column.getCanSort()} onClick={header.column.getToggleSortingHandler()} className="text-left disabled:cursor-default" aria-label={`Sort by ${String(header.column.columnDef.header ?? 'column')}`}>{flexRender(header.column.columnDef.header, header.getContext())}{header.column.getIsSorted() === 'asc' ? ' ↑' : header.column.getIsSorted() === 'desc' ? ' ↓' : ''}</button>}
          </th>)}</tr>)}
        </thead>
        <tbody>{!loading && !error && visibleRows.map((row) => {
          const highlighted = Boolean(compact?.highlightRow?.(row.original))
          return <tr key={row.id} className={compact ? 'h-9 hover:bg-slate-50/70' : 'border-t border-slate-100 hover:bg-slate-50/70'}>{row.getVisibleCells().map((cell, index) => <td key={cell.id} className={`px-3 align-middle ${compact ? 'border-b border-slate-100 py-0.5' : 'py-2'} ${index === 0 ? `sticky left-0 bg-white font-medium ${compact ? highlighted ? 'border-l-2 border-l-amber-300' : 'border-l-2 border-l-transparent' : ''}` : ''}`}>{index === 0 && selectable && <input type="checkbox" aria-label={`Select row ${row.index + 1}`} checked={row.getIsSelected()} onChange={row.getToggleSelectedHandler()} className="mr-2" />}{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}</tr>
        })}</tbody>
      </table>
    </div>}
    {(loading || error || visibleRows.length === 0) && <p role={error ? 'alert' : 'status'} className={`border-t border-slate-100 px-4 text-center text-slate-500 ${compact ? 'py-3 text-xs' : 'py-8 text-sm'}`}>{loading ? 'Loading…' : error ?? empty}</p>}
    {footerTotals && showTable && <div className="border-t border-slate-100 bg-slate-50 px-3 py-2 text-right text-xs font-semibold text-slate-900">{footerTotals}</div>}
    {showTable && compact?.footerNote && <div className="px-3 py-1.5 text-[11px] text-slate-500">{compact.footerNote}</div>}
    {showPagination && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-3 py-2 text-xs text-slate-600">
      <span>{data.length === 0 ? '0 rows' : `${pagination.pageIndex * pagination.pageSize + 1}–${Math.min((pagination.pageIndex + 1) * pagination.pageSize, data.length)} of ${data.length}`}</span>
      <div className="flex items-center gap-2"><label>Rows <select aria-label="Rows per page" value={pagination.pageSize} onChange={(event) => table.setPageSize(Number(event.target.value))} className="rounded-md border border-slate-300 bg-white px-1.5 py-1">{[25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}</select></label>
        <button type="button" onClick={() => table.previousPage()} disabled={!table.getCanPreviousPage()} className="rounded-md border border-slate-300 px-2 py-1 disabled:opacity-40">Previous</button>
        <span>{pagination.pageIndex + 1} / {Math.max(1, table.getPageCount())}</span>
        <button type="button" onClick={() => table.nextPage()} disabled={!table.getCanNextPage()} className="rounded-md border border-slate-300 px-2 py-1 disabled:opacity-40">Next</button>
      </div>
    </div>}
  </div>
}
