import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import type { z } from 'zod';
import { dateInTimezone, formatMoney, formatPhone, MEMBERSHIP_STATUS_LABELS, type MembershipStatus, type memberPrintQuerySchema } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { currentTenant, gymToday, hasPermission } from '../common/request-context';
import { memberBalances, presentSubscription, SUBS_FOR_SUMMARY, summarize } from './membership.util';
import sharp from 'sharp';
import { StorageService } from '../files/storage.service';
import { readableAccent } from '../mail/brand';

type Query = z.infer<typeof memberPrintQuerySchema>;

const COVERED: MembershipStatus[] = ['ACTIVE', 'EXPIRING_SOON', 'SUSPENDED', 'UPCOMING'];
const WHICH_LABEL: Record<Query['which'], string> = {
  covered: 'Members covered today (active, expiring soon, frozen, starting soon)',
  expiring: 'Members whose membership ends soon',
  expired: 'Members whose membership has ended',
  all: 'All members',
};

interface Row {
  number: string;
  name: string;
  phone: string;
  plan: string;
  validUntil: string | null;
  daysLeft: number | null;
  status: MembershipStatus;
  owes: number;
  visitsLeft: number | null;
  branch: string;
}

interface Col {
  key: keyof Row | 'ticks' | 'until';
  title: string;
  width: number;
  align?: 'left' | 'right' | 'center';
}

/** "13 Nov 2026" */
const longDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * A printable member list (PDF): who is covered until when, who owes, visits left — for the desk
 * when the power or internet is down, with optional tick boxes for a paper check-in log.
 */
@Injectable()
export class MemberListPdfService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  /** The gym's logo as PNG (pdfkit cannot read WebP) with its width/height ratio; null without one. */
  private async logo(logoPath: string | null) {
    if (!logoPath) return null;
    const [tenantId, name] = logoPath.split('/');
    const buf = await this.storage.read(tenantId, name);
    if (!buf) return null;
    try {
      const png = await sharp(buf).resize({ height: 120, fit: 'inside', withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
      return { png: png.data, ratio: png.info.width / png.info.height };
    } catch {
      return null;
    }
  }

  private async rows(q: Query): Promise<{ rows: Row[]; multiBranch: boolean; withPhones: boolean }> {
    const tenant = currentTenant();
    const today = gymToday();
    const [members, branches] = await Promise.all([
      this.prisma.db.member.findMany({
        where: { archivedAt: null, mergedIntoId: null, ...(q.branchId ? { branchId: q.branchId } : {}) },
        include: { subscriptions: SUBS_FOR_SUMMARY, branch: { select: { name: true } } },
      }),
      this.prisma.db.branch.count({ where: { status: 'ACTIVE' } }),
    ]);
    const balances = await memberBalances(
      this.prisma.db,
      tenant.id,
      members.map((m) => m.id),
    );
    const withPhones = hasPermission('members.export');
    const rows: Row[] = [];
    for (const m of members) {
      const s = summarize(m.subscriptions, today, tenant.expiringSoonDays);
      const keep =
        q.which === 'all' ||
        (q.which === 'covered' && COVERED.includes(s.status)) ||
        (q.which === 'expiring' && s.status === 'EXPIRING_SOON') ||
        (q.which === 'expired' && (s.status === 'EXPIRED' || s.status === 'NONE'));
      if (!keep) continue;
      const current = m.subscriptions.find((x) => x.id === (s.currentSubscriptionId ?? s.upcomingSubscriptionId));
      const p = current ? presentSubscription(current, today) : null;
      rows.push({
        number: m.memberNumber,
        name: m.fullName,
        phone: withPhones ? formatPhone(m.phone) : '',
        plan: s.currentPlan ?? '—',
        validUntil: s.validUntil,
        daysLeft: s.daysLeft,
        status: s.status,
        owes: Math.max(0, balances.get(m.id) ?? 0),
        visitsLeft: p?.visitsLeft ?? null,
        branch: m.branch?.name ?? '',
      });
    }
    const byName = (a: Row, b: Row) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
    rows.sort(
      q.sort === 'number'
        ? (a, b) => a.number.localeCompare(b.number, 'en', { numeric: true })
        : q.sort === 'validUntil'
          ? (a, b) => (a.validUntil ?? '0').localeCompare(b.validUntil ?? '0') || byName(a, b)
          : byName,
    );
    return { rows, multiBranch: branches > 1 && !q.branchId, withPhones };
  }

  async build(q: Query): Promise<{ pdf: Buffer; filename: string; count: number }> {
    const tenant = currentTenant();
    const tz = tenant.timezone;
    const { rows, multiBranch, withPhones } = await this.rows(q);
    const branchName = q.branchId ? ((await this.prisma.db.branch.findUnique({ where: { id: q.branchId }, select: { name: true } }))?.name ?? '') : '';

    // ---- Layout: columns sized to fit inside the margins (landscape when portrait is too narrow).
    const MIN_NAME = 112;
    const TICK_PITCH = 17;
    const cols: Col[] = [
      { key: 'number', title: 'No.', width: 46 },
      { key: 'name', title: 'Name', width: 0 },
      ...(withPhones ? [{ key: 'phone' as const, title: 'Phone', width: 84 }] : []),
      { key: 'plan', title: 'Plan', width: 84 },
      { key: 'until', title: 'Valid until', width: 100 },
      { key: 'status', title: 'Status', width: 92 },
      { key: 'owes', title: 'Owes', width: 66, align: 'right' },
      { key: 'visitsLeft', title: 'Visits', width: 38, align: 'center' },
      ...(multiBranch ? [{ key: 'branch' as const, title: 'Branch', width: 76 }] : []),
      ...(q.ticks ? [{ key: 'ticks' as const, title: 'Check-ins', width: q.ticks * TICK_PITCH + 10 }] : []),
    ];
    const MARGIN = 32;
    const width = (landscape: boolean) => (landscape ? 841.89 : 595.28) - 2 * MARGIN;
    const fixedOf = () => cols.reduce((sum, c) => sum + c.width, 0);
    const base = cols.map((c) => c.width);
    let pitch = TICK_PITCH;
    /** Fit the columns into `usable`: narrower tick boxes, then shrink the flexible columns. Returns what is still too wide. */
    const fit = (usable: number) => {
      cols.forEach((c, i) => (c.width = base[i]));
      pitch = TICK_PITCH;
      const ticksCol = cols.find((c) => c.key === 'ticks');
      if (ticksCol && fixedOf() + MIN_NAME > usable) {
        pitch = 14;
        ticksCol.width = q.ticks * pitch + 10;
      }
      // Phones never shrink (a cut number is useless).
      const flexible: Partial<Record<Col['key'], number>> = { plan: 56, branch: 54, status: 84, until: 90 };
      let over = fixedOf() + MIN_NAME - usable;
      for (const c of cols) {
        const min = flexible[c.key];
        if (over <= 0 || min == null) continue;
        const cut = Math.min(c.width - min, over);
        c.width -= cut;
        over -= cut;
      }
      return over;
    };
    // A4 portrait whenever it fits; landscape when asked, or when portrait is too narrow (auto).
    const landscape = q.orientation === 'landscape' || (q.orientation === 'auto' && fit(width(false)) > 0);
    const usable = width(landscape);
    fit(usable);
    // Forced portrait and still too wide: shrink the whole table (text, columns, boxes) to fit.
    const k = Math.max(0.6, Math.min(1, usable / (fixedOf() + MIN_NAME)));
    if (k < 1) {
      for (const c of cols) c.width *= k;
      pitch *= k;
    }
    cols.find((c) => c.key === 'name')!.width = Math.max(MIN_NAME * k, usable - fixedOf());

    // ---- Document, brand fonts and colours (the app's Nunito Sans; Teal & Tangerine).
    const doc = new PDFDocument({
      size: 'A4',
      layout: landscape ? 'landscape' : 'portrait',
      margin: MARGIN,
      bufferPages: true,
      info: { Title: `${tenant.name} — member list`, Author: 'GymPin' },
    });
    const fontFile = (w: number) => require.resolve(`@fontsource/nunito-sans/files/nunito-sans-latin-${w}-normal.woff`);
    doc.registerFont('Body', fontFile(400));
    doc.registerFont('Semi', fontFile(600));
    doc.registerFont('Bold', fontFile(700));
    const INK = '#072327';
    const brand = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: tenant.id }, select: { logoPath: true, brandColor: true } });
    // The gym's colour when it reads well on white paper, else GymPin's tangerine.
    const ACCENT = readableAccent(brand.brandColor) ?? '#fd6b22';
    const logo = await this.logo(brand.logoPath);
    const MUTED = '#6b7280';
    const LINE = '#e5e7eb';
    const OWES = '#a01c1c';
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<void>((resolve) => doc.on('end', () => resolve()));
    const left = MARGIN;
    const ROW = Math.max(15, (q.ticks ? 22 : 19) * k);
    const FONT = 8.5 * k;
    const bottom = () => doc.page.height - MARGIN - 20;
    const generated = `${longDate(dateInTimezone(new Date(), tz))}, ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz })}`;
    /** One line of text in a box: cut with "…" when too long, never wrapping over the next row. */
    const line = (text: string, x: number, y: number, w: number, align: 'left' | 'right' | 'center' = 'left') =>
      doc.text(text, x, y, { width: w, height: FONT + 3, align, ellipsis: true, lineGap: 0 });

    const header = () => {
      // Logo (if any) to the left of the gym name.
      const LOGO_H = 19;
      const logoW = logo ? Math.min(80, LOGO_H * logo.ratio) : 0;
      if (logo) doc.image(logo.png, left, MARGIN - 1, { height: LOGO_H, width: logoW });
      doc.font('Bold').fontSize(15).fillColor(INK);
      line(tenant.name, left + (logo ? logoW + 8 : 0), MARGIN, usable - (logo ? logoW + 8 : 0));
      const ruleY = MARGIN + 21;
      doc
        .moveTo(left, ruleY)
        .lineTo(left + 36, ruleY)
        .lineWidth(2)
        .strokeColor(ACCENT)
        .stroke();
      doc
        .moveTo(left + 36, ruleY)
        .lineTo(left + usable, ruleY)
        .lineWidth(0.5)
        .strokeColor(LINE)
        .stroke();
      doc.font('Body').fontSize(8.5).fillColor(MUTED);
      line(
        `${WHICH_LABEL[q.which]}${branchName ? ` · ${branchName}` : ''} · ${rows.length} member${rows.length === 1 ? '' : 's'} · printed ${generated}`,
        left,
        ruleY + 6,
        usable,
      );
      doc.y = ruleY + 24;
      tableHead();
    };
    const tableHead = () => {
      const y = doc.y;
      doc.rect(left, y, usable, 16).fill('#f3f5f5');
      doc
        .font('Semi')
        .fontSize(7.5 * k)
        .fillColor(MUTED);
      let x = left;
      for (const c of cols) {
        line(c.title.toUpperCase(), x + 4, y + 4.5, c.width - 8, c.align ?? 'left');
        x += c.width;
      }
      doc.y = y + 18;
    };

    // Status pill: soft fill, dark text, and a small icon that survives black-and-white printing.
    const PILL: Record<MembershipStatus, { fill: string; text: string; icon: 'check' | 'alert' | 'cross' | 'snow' | 'next' }> = {
      ACTIVE: { fill: '#e3f5e9', text: '#13693a', icon: 'check' },
      EXPIRING_SOON: { fill: '#fef1d6', text: '#7a4a00', icon: 'alert' },
      EXPIRED: { fill: '#fde8e7', text: '#a01c1c', icon: 'cross' },
      NONE: { fill: '#fde8e7', text: '#a01c1c', icon: 'cross' },
      SUSPENDED: { fill: '#e5eefd', text: '#1d4fb5', icon: 'snow' },
      UPCOMING: { fill: '#efeafe', text: '#5b34c1', icon: 'next' },
    };
    const icon = (kind: (typeof PILL)[MembershipStatus]['icon'], x: number, y: number, color: string) => {
      doc.save().lineWidth(1.1).strokeColor(color).fillColor(color).lineCap('round').lineJoin('round');
      const c = { x: x + 3.5, y: y + 3.5 };
      if (kind === 'check')
        doc
          .moveTo(x + 0.5, y + 3.8)
          .lineTo(x + 2.8, y + 6)
          .lineTo(x + 7, y + 1)
          .stroke();
      if (kind === 'cross')
        doc
          .moveTo(x + 1, y + 1)
          .lineTo(x + 6, y + 6)
          .moveTo(x + 6, y + 1)
          .lineTo(x + 1, y + 6)
          .stroke();
      if (kind === 'alert') {
        doc
          .moveTo(c.x, y)
          .lineTo(c.x, y + 4.4)
          .stroke();
        doc.circle(c.x, y + 6.6, 0.7).fill();
      }
      if (kind === 'next')
        doc
          .moveTo(x + 2, y + 0.8)
          .lineTo(x + 5.2, c.y)
          .lineTo(x + 2, y + 6.2)
          .stroke();
      if (kind === 'snow') {
        for (const a of [0, 60, 120]) {
          const r = (a * Math.PI) / 180;
          doc
            .moveTo(c.x - 3.4 * Math.cos(r), c.y - 3.4 * Math.sin(r))
            .lineTo(c.x + 3.4 * Math.cos(r), c.y + 3.4 * Math.sin(r))
            .stroke();
        }
      }
      doc.restore();
    };
    const pill = (status: MembershipStatus, x: number, y: number, maxW: number) => {
      const p = PILL[status];
      const label = MEMBERSHIP_STATUS_LABELS[status];
      doc.font('Semi').fontSize(7.5 * k);
      const w = Math.min(maxW, (6 + 7 + 4 + 7) * k + doc.widthOfString(label));
      const h = 13 * k;
      doc.roundedRect(x, y, w, h, h / 2).fill(p.fill);
      doc
        .save()
        .translate(x + 6 * k, y + 3 * k)
        .scale(k);
      icon(p.icon, 0, 0, p.text);
      doc.restore();
      doc.fillColor(p.text);
      line(label, x + 17 * k, y + 1.8 * k, w - 21 * k);
    };

    header();
    let letter = '';
    let shade = false;
    for (const r of rows) {
      const first = q.sort === 'name' ? (r.name.trim()[0] ?? '#').toUpperCase() : '';
      const needsLetter = first && first !== letter;
      const LETTER = 13 * k;
      if (doc.y + ROW + (needsLetter ? LETTER : 0) > bottom()) {
        doc.addPage();
        header();
      }
      if (needsLetter) {
        letter = first;
        const ly = doc.y;
        doc
          .font('Bold')
          .fontSize(8 * k)
          .fillColor(ACCENT);
        line(letter, left + 4, ly + 2 * k, 12);
        doc
          .moveTo(left + 16, ly + 7 * k)
          .lineTo(left + usable, ly + 7 * k)
          .lineWidth(0.5)
          .strokeColor('#fcd2b8')
          .stroke();
        doc.y = ly + LETTER;
      }
      const y = doc.y;
      if (shade) doc.rect(left, y, usable, ROW).fill('#fafbfb');
      shade = !shade;
      const ty = y + (ROW - FONT) / 2 - 1.5;
      let x = left;
      for (const c of cols) {
        const w = c.width - 8;
        switch (c.key) {
          case 'ticks': {
            const box = pitch - 5;
            for (let i = 0; i < q.ticks; i++)
              doc
                .roundedRect(x + 5 + i * pitch, y + (ROW - box) / 2, box, box, 1.5)
                .lineWidth(0.6)
                .strokeColor('#9ca3af')
                .stroke();
            break;
          }
          case 'status':
            pill(r.status, x + 4, y + (ROW - 13 * k) / 2, w);
            break;
          case 'until': {
            doc.font('Body').fontSize(FONT).fillColor(INK);
            if (!r.validUntil) {
              line('—', x + 4, ty, w);
              break;
            }
            const date = longDate(r.validUntil);
            line(date, x + 4, ty, w);
            if (r.daysLeft != null && r.daysLeft >= 0) {
              const dx = doc.widthOfString(date) + 3;
              doc.fillColor(MUTED);
              line(`(${r.daysLeft}d)`, x + 4 + dx, ty, Math.max(0, w - dx));
            }
            break;
          }
          case 'owes':
            doc.font('Semi').fontSize(FONT).fillColor(OWES);
            line(r.owes ? formatMoney(r.owes, tenant.currency) : '', x + 4, ty, w, 'right');
            break;
          case 'name':
            doc
              .font('Semi')
              .fontSize(FONT + 0.5)
              .fillColor(INK);
            line(r.name, x + 4, ty - 0.3, w);
            break;
          default: {
            doc
              .font('Body')
              .fontSize(FONT)
              .fillColor(c.key === 'number' ? MUTED : INK);
            const v =
              c.key === 'visitsLeft' ? (r.visitsLeft == null ? '' : String(r.visitsLeft)) : c.key === 'plan' ? r.plan : String(r[c.key as keyof Row] ?? '');
            line(v, x + 4, ty, w, c.align ?? 'left');
          }
        }
        x += c.width;
      }
      doc
        .moveTo(left, y + ROW)
        .lineTo(left + usable, y + ROW)
        .lineWidth(0.3)
        .strokeColor(LINE)
        .stroke();
      doc.y = y + ROW;
    }
    if (!rows.length) {
      doc.font('Body').fontSize(10).fillColor(MUTED);
      line('No members match.', left, doc.y + 8, usable);
    }

    // Footer on every page: page x of y, and a privacy reminder.
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      // Writing inside the bottom margin would make pdfkit start a new page: lift it while we write.
      doc.page.margins.bottom = 0;
      const fy = doc.page.height - MARGIN + 4;
      doc.font('Body').fontSize(7).fillColor(MUTED);
      line('Contains members’ personal data — keep it safe and destroy old copies.', left, fy, usable / 2);
      line(`Page ${i + 1} of ${range.count} · GymPin`, left + usable / 2, fy, usable / 2, 'right');
      doc.page.margins.bottom = MARGIN;
    }
    doc.end();
    await done;

    await this.audit.log({
      action: 'member.list_printed',
      entityType: 'Tenant',
      entityId: tenant.id,
      summary: `Printed the member list (${q.which}, ${rows.length} members${withPhones ? ', with phone numbers' : ''})`,
    });
    const safeName =
      tenant.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'gym';
    return { pdf: Buffer.concat(chunks), filename: `${safeName}-members-${gymToday()}.pdf`, count: rows.length };
  }
}
