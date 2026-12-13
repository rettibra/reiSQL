import type { CellValue, QueryExecutionResult, TableResult } from './types.js';

export function formatCellValue(value: CellValue): string {
  if (typeof value === 'boolean') {
    return value ? 'YES' : 'NO';
  }
  return String(value);
}

export function formatAsciiTable(table: TableResult): string {
  if (table.columns.length === 0) {
    return '(empty schema)';
  }

  const stringRows = table.rows.map((row) => row.map(formatCellValue));
  const widths = table.columns.map((col, colIdx) => {
    let max = col.length;
    for (const r of stringRows) {
      if (r[colIdx].length > max) max = r[colIdx].length;
    }
    return max;
  });

  const makeBorder = (left: string, mid: string, right: string) =>
    `${left}${widths.map((w) => '─'.repeat(w + 2)).join(mid)}${right}`;

  const formatRow = (cells: string[]) =>
    `│ ${cells.map((c, idx) => c.padEnd(widths[idx], ' ')).join(' │ ')} │`;

  const lines: string[] = [
    makeBorder('┌', '┬', '┐'),
    formatRow(table.columns),
    makeBorder('├', '┼', '┤')
  ];

  if (stringRows.length === 0) {
    const innerWidth = widths.reduce((sum, w) => sum + w, 0) + (widths.length - 1) * 3;
    const emptyText = '(no rows yet~)';
    lines.push(`│ ${emptyText.padEnd(innerWidth, ' ')} │`);
  } else {
    for (const row of stringRows) {
      lines.push(formatRow(row));
    }
  }

  lines.push(makeBorder('└', '┴', '┘'));
  return lines.join('\n');
}

export function formatExecutionResult(result: QueryExecutionResult): string {
  const parts: string[] = [];
  if (result.table) {
    parts.push(formatAsciiTable(result.table));
  }
  parts.push(result.message);
  return parts.join('\n');
}
