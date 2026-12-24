// biome-ignore-all lint/suspicious/noArrayIndexKey: 行列的坐标就是身份。
import type { ReactNode } from 'react'
import { ScrollView, useWindowDimensions, View } from 'react-native'
import type { HtmlElement, HtmlPart } from '../../../../../packages/ui/src/transcript/markdown-html'
import { NestedHorizontalScrollGuard } from '../../../modules/litch-scroll/src'
import { useTheme } from '../../ui/theme'

interface Cell {
  node: HtmlElement
  row: number
  col: number
  rows: number
  cols: number
}

function tableGrid(table: HtmlElement) {
  const rows = table.children
    .flatMap((part) => (part.kind === 'element' && part.tag !== 'tr' ? part.children : [part]))
    .filter((part): part is HtmlElement => part.kind === 'element' && part.tag === 'tr')
  const grid = rows.map(() => new Map<number, Cell>())
  let columns = 0
  rows.forEach((row, index) => {
    let col = 0
    const occupied = grid[index]
    for (const node of row.children) {
      if (!occupied || node.kind !== 'element' || (node.tag !== 'td' && node.tag !== 'th')) continue
      const cols = node.attrs.colSpan ?? 1
      const height = Math.min(node.attrs.rowSpan ?? 1, rows.length - index)
      let at = col
      while (at < col + cols) {
        if (occupied.has(at)) col = at + 1
        at++
      }
      const cell = { node, row: index, col, rows: height, cols }
      for (let r = index; r < index + height; r++)
        for (let i = col; i < col + cols; i++) grid[r]?.set(i, cell)
      col += cols
      columns = Math.max(columns, col)
    }
  })
  return { grid, columns }
}

export function HtmlTable({
  table,
  render,
}: {
  table: HtmlElement
  render(parts: HtmlPart[], cell: HtmlElement): ReactNode
}) {
  const { c } = useTheme()
  const { width } = useWindowDimensions()
  const { grid, columns } = tableGrid(table)
  if (!columns) return null
  const columnWidth = Math.max(110, Math.min(240, (width - 48) / columns))
  return (
    <NestedHorizontalScrollGuard>
      <ScrollView horizontal nestedScrollEnabled>
        <View style={{ borderLeftWidth: 1, borderTopWidth: 1, borderColor: c.line2 }}>
          {grid.map((cells, row) => {
            const slots: ReactNode[] = []
            let col = 0
            while (col < columns) {
              const cell = cells.get(col)
              const span = cell?.cols ?? 1
              slots.push(
                <View
                  key={col}
                  style={{
                    width: span * columnWidth,
                    borderBottomWidth: !cell || row === cell.row + cell.rows - 1 ? 1 : 0,
                    borderRightWidth: 1,
                    borderColor: c.line2,
                    backgroundColor: cell?.node.tag === 'th' ? c.press : undefined,
                  }}
                >
                  {cell?.row === row ? (
                    <View style={{ paddingHorizontal: 8, paddingVertical: 6 }}>
                      {render(cell.node.children, cell.node)}
                    </View>
                  ) : null}
                </View>,
              )
              col += span
            }
            // 高度由原生文本决定；跨行格在延续行保留同一列和底色，只在末行画底线。
            return (
              <View key={row} style={{ flexDirection: 'row', minHeight: 36 }}>
                {slots}
              </View>
            )
          })}
        </View>
      </ScrollView>
    </NestedHorizontalScrollGuard>
  )
}
