import ExcelJS from 'exceljs';
import { IMPORT_FIELDS, type ImportField, type PaymentMethod } from '../shared';

export const MAX_IMPORT_ROWS = 20_000;
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

export type SheetRow = { rowNumber: number; raw: Record<string, string> };
export type Sheet = { headers: string[]; rows: SheetRow[] };

export class SheetError extends Error {}

/** Cell to plain text. Date cells become ISO days ("2025-03-12"), which the date reader treats as exact. */
function cellText(v: ExcelJS.CellValue): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e6) / 1e6);
  if (typeof v === 'string' || typeof v === 'boolean') return String(v).trim();
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map((t) => t.text).join('').trim();
    if ('text' in v && typeof v.text === 'string') return v.text.trim();
    if ('result' in v) return cellText(v.result as ExcelJS.CellValue);
    if ('error' in v) return '';
  }
  return String(v).trim();
}

/** Minimal RFC 4180 reader that keeps every cell as typed (leading zeros, day/month order). */
function parseCsv(text: string): string[][] {
  const body = text.replace(/^﻿/, '');
  const firstLine = body.slice(0, body.search(/\r?\n/) === -1 ? body.length : body.search(/\r?\n/));
  // Excel in many locales saves with ";".
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && body[i + 1] === '\n') i++;
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell.trim()); rows.push(row); }
  return rows;
}

/** Reads the first sheet: the first non-empty row is the header. Empty rows are left out. */
export async function readSheet(buffer: Buffer, fileName: string): Promise<Sheet> {
  const lower = fileName.toLowerCase();
  let grid: { rowNumber: number; cells: string[] }[];
  if (lower.endsWith('.csv')) {
    grid = parseCsv(buffer.toString('utf8')).map((cells, i) => ({ rowNumber: i + 1, cells }));
  } else if (lower.endsWith('.xlsx')) {
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    } catch {
      throw new SheetError('This file could not be read as an Excel workbook (.xlsx)');
    }
    const ws = wb.worksheets[0];
    if (!ws) throw new SheetError('The workbook has no sheets');
    grid = [];
    ws.eachRow({ includeEmpty: false }, (r, rowNumber) => {
      const cells: string[] = [];
      for (let c = 1; c <= r.cellCount; c++) cells.push(cellText(r.getCell(c).value));
      grid.push({ rowNumber, cells });
    });
  } else {
    throw new SheetError('Upload an Excel (.xlsx) or CSV (.csv) file');
  }
  const nonEmpty = grid.filter((r) => r.cells.some((c) => c !== ''));
  if (!nonEmpty.length) throw new SheetError('The file is empty');
  const [head, ...data] = nonEmpty;
  // Unique, non-empty header names ("Column 3" for blanks, "Phone (2)" for repeats).
  const seen = new Map<string, number>();
  const headers = head.cells.map((h, i) => {
    const base = h || `Column ${i + 1}`;
    const n = (seen.get(base.toLowerCase()) ?? 0) + 1;
    seen.set(base.toLowerCase(), n);
    return n === 1 ? base : `${base} (${n})`;
  });
  if (data.length > MAX_IMPORT_ROWS) throw new SheetError(`At most ${MAX_IMPORT_ROWS.toLocaleString('en')} rows per file — split it and import in parts`);
  const rows = data.map((r) => ({
    rowNumber: r.rowNumber,
    raw: Object.fromEntries(headers.map((h, i) => [h, r.cells[i] ?? ''])),
  }));
  return { headers, rows };
}

// ---------- Guessing columns ----------

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Header names gyms use, in English, Kinyarwanda and French. */
const SYNONYMS: Record<ImportField, string[]> = {
  fullName: ['name', 'names', 'full name', 'fullname', 'member', 'member name', 'client', 'customer', 'amazina', 'izina', 'nom', 'nom complet', 'nom et prenom', 'nom prenom'],
  phone: ['phone', 'phone number', 'telephone', 'tel', 'mobile', 'mobile number', 'contact', 'numero', 'number', 'nimero', 'telefone', 'numero de telephone', 'whatsapp'],
  email: ['email', 'e mail', 'mail', 'email address', 'imeri', 'courriel', 'adresse email'],
  gender: ['gender', 'sex', 'igitsina', 'sexe', 'genre'],
  dateOfBirth: ['date of birth', 'dob', 'birthday', 'birth date', 'itariki y amavuko', 'amavuko', 'date de naissance', 'naissance'],
  address: ['address', 'location', 'residence', 'aho atuye', 'aderesi', 'adresse', 'quartier'],
  emergencyContactName: ['emergency contact', 'emergency contact name', 'next of kin', 'contact d urgence', 'personne a contacter'],
  emergencyContactPhone: ['emergency phone', 'emergency contact phone', 'emergency number', 'next of kin phone', 'telephone d urgence'],
  registrationDate: ['registration date', 'registered', 'date registered', 'joined', 'date joined', 'join date', 'member since', 'yiyandikishije', 'date d inscription', 'inscription', 'inscrit le'],
  branch: ['branch', 'location branch', 'gym branch', 'ishami', 'succursale', 'site'],
  notes: ['notes', 'note', 'comment', 'comments', 'remarks', 'ibisobanuro', 'icyitonderwa', 'remarques', 'commentaire'],
  plan: ['plan', 'membership', 'membership plan', 'package', 'subscription', 'type', 'ifatabuguzi', 'abonnement', 'formule', 'forfait'],
  startDate: ['start', 'start date', 'from', 'starts', 'date started', 'valid from', 'itangira', 'yatangiye', 'debut', 'date de debut', 'du'],
  endDate: ['end', 'end date', 'expiry', 'expiry date', 'expires', 'expiration', 'valid until', 'until', 'to', 'irangira', 'izarangira', 'fin', 'date de fin', 'au', 'date d expiration'],
  price: ['price', 'fee', 'fees', 'cost', 'amount due', 'membership fee', 'igiciro', 'prix', 'montant', 'tarif'],
  amountPaid: ['paid', 'amount paid', 'payment', 'amount', 'yishyuye', 'amafaranga yishyuwe', 'paye', 'montant paye', 'versement'],
  paymentMethod: ['method', 'payment method', 'paid by', 'paid with', 'uburyo', 'uburyo bwo kwishyura', 'mode de paiement', 'moyen de paiement'],
  paymentDate: ['payment date', 'paid on', 'date paid', 'date of payment', 'itariki yishyuriyeho', 'date de paiement'],
  paymentReference: ['reference', 'ref', 'transaction id', 'transaction', 'momo reference', 'receipt', 'reference de paiement'],
};

/** Best guess of which column holds which field (exact synonym first, then "contains"). */
export function guessMapping(headers: string[]): Partial<Record<ImportField, string>> {
  const mapping: Partial<Record<ImportField, string>> = {};
  const used = new Set<string>();
  const pass = (match: (h: string, syn: string) => boolean) => {
    for (const field of IMPORT_FIELDS) {
      if (mapping[field]) continue;
      const found = headers.find((h) => !used.has(h) && SYNONYMS[field].some((syn) => match(norm(h), syn)));
      if (found) { mapping[field] = found; used.add(found); }
    }
  };
  pass((h, syn) => h === syn);
  pass((h, syn) => syn.length > 3 && (h.startsWith(`${syn} `) || h.endsWith(` ${syn}`) || h.includes(` ${syn} `)));
  return mapping;
}

// ---------- Reading values ----------

export type DateOrder = 'DMY' | 'MDY' | 'YMD';

const pad = (n: number) => String(n).padStart(2, '0');
const valid = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

/**
 * Text to a calendar day. ISO ("2025-03-12") is exact; "12/03/2025", "12-03-25", "12.3.2025" follow
 * the chosen order; Excel serial numbers (e.g. 45728) are read as Excel dates. Null when unreadable.
 */
export function parseDate(text: string, order: DateOrder): string | null {
  const t = text.trim();
  if (!t) return null;
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  if (m) return valid(+m[1], +m[2], +m[3]) ? `${m[1]}-${pad(+m[2])}-${pad(+m[3])}` : null;
  if (/^\d{5}(\.\d+)?$/.test(t)) {
    const serial = Math.floor(Number(t));
    if (serial < 20000 || serial > 80000) return null;
    return new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000).toISOString().slice(0, 10);
  }
  m = t.match(/^(\d{1,4})[/.\-\s](\d{1,2})[/.\-\s](\d{1,4})$/);
  if (!m) return null;
  let [a, b, c] = [+m[1], +m[2], +m[3]];
  let y: number, mo: number, d: number;
  if (m[1].length === 4 || order === 'YMD') [y, mo, d] = [a, b, c];
  else if (order === 'MDY') [mo, d, y] = [a, b, c];
  else [d, mo, y] = [a, b, c];
  if (y < 100) y += y >= 70 ? 1900 : 2000;
  return valid(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null;
}

export function parseGender(text: string): 'FEMALE' | 'MALE' | 'OTHER' | null | undefined {
  const t = norm(text);
  if (!t) return null;
  if (['f', 'female', 'woman', 'gore', 'umugore', 'femme', 'feminin'].includes(t)) return 'FEMALE';
  if (['m', 'male', 'man', 'gabo', 'umugabo', 'homme', 'masculin'].includes(t)) return 'MALE';
  if (['other', 'x', 'autre'].includes(t)) return 'OTHER';
  return undefined; // unreadable
}

export function parseMethod(text: string): { method: PaymentMethod; other?: string } | null {
  const t = norm(text);
  if (!t) return null;
  if (['cash', 'amafaranga', 'especes', 'espece', 'cash money'].includes(t)) return { method: 'CASH' };
  if (/\b(momo|mtn|mobile money)\b/.test(t)) return { method: 'MTN_MOMO' };
  if (/\b(airtel|tigo)\b/.test(t)) return { method: 'AIRTEL_MONEY' };
  if (/\b(bank|banque|transfer|virement|bk|equity|i m)\b/.test(t)) return { method: 'BANK_TRANSFER' };
  if (/\b(card|carte|visa|mastercard)\b/.test(t)) return { method: 'CARD' };
  return { method: 'OTHER', other: text.trim().slice(0, 80) };
}

/** "15,000", "15 000", "RWF 15000", "15000 frw" → 15000 (whole units; null when unreadable). */
export function parseAmountText(text: string): string | null {
  const t = text.replace(/(rwf|frw|frs?|usd|\$|eur|€|kes|ugx|tzs|bif)/gi, '').replace(/[\s,]/g, '').trim();
  if (!t) return null;
  return /^\d+(\.\d+)?$/.test(t) ? t : null;
}
