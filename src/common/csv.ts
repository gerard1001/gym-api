/** CSV for spreadsheet download: escapes quotes, blocks formula injection, BOM for Excel. */
export function toCsv(rows: unknown[][]): string {
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    // Prevent formula injection when opened in Excel.
    if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // BOM so Excel opens UTF-8 correctly.
  return '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n');
}
