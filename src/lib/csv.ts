type Cell = string | number;

/**
 * One cell of a spreadsheet file. Names come from families, and a name that
 * starts like a formula would run when the owner opens the file.
 */
export function csvCell(value: Cell): string {
  const plain = typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
  return /[",\n\r]/.test(plain) ? `"${plain.replaceAll('"', '""')}"` : plain;
}

export function csv(name: string, rows: Cell[][]): Response {
  // The mark at the start makes Excel read names in any script.
  return new Response(`\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}.csv"`,
      'cache-control': 'no-store',
    },
  });
}
