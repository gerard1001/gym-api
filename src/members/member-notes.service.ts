import { ForbiddenException, Injectable } from '@nestjs/common';
import type { MemberNote } from '@prisma/client';
import type { z } from 'zod';
import type { memberNoteSchema, memberNotesQuerySchema, updateMemberNoteSchema } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { notFound } from '../common/errors';
import { ctx, currentTenant, hasPermission } from '../common/request-context';
import { visibleNotesWhere } from './members.service';

/**
 * Timeline notes on a member.
 *  - Reading: anyone with members.view sees shared notes and their own private ones;
 *    members.notes_manage sees every note.
 *  - Writing: members.notes. Editing/deleting: the author, or members.notes_manage.
 * A note someone may not see is reported as 404, so its existence is not revealed.
 */
@Injectable()
export class MemberNotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async loadMember(memberId: string) {
    const member = await this.prisma.db.member.findUnique({ where: { id: memberId }, select: { id: true, fullName: true } });
    if (!member) throw notFound('Member');
    return member;
  }

  private async present(notes: MemberNote[]) {
    const authorIds = [...new Set(notes.map((n) => n.authorUserId).filter((id): id is string => !!id))];
    const authors = authorIds.length
      ? await this.prisma.system.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, fullName: true } })
      : [];
    const names = new Map(authors.map((a) => [a.id, a.fullName]));
    const me = ctx().userId;
    const manage = hasPermission('members.notes_manage');
    return notes.map((n) => ({
      id: n.id,
      memberId: n.memberId,
      note: n.note,
      isPrivate: n.isPrivate,
      author: n.authorUserId ? { id: n.authorUserId, fullName: names.get(n.authorUserId) ?? null } : null,
      isMine: n.authorUserId === me,
      canEdit: manage || (n.authorUserId === me && hasPermission('members.notes')),
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
    }));
  }

  async list(memberId: string, query: z.infer<typeof memberNotesQuerySchema>) {
    await this.loadMember(memberId);
    const where = { memberId, ...visibleNotesWhere() };
    const [rows, total] = await Promise.all([
      this.prisma.db.memberNote.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.db.memberNote.count({ where }),
    ]);
    return { items: await this.present(rows), total, page: query.page, pageSize: query.pageSize };
  }

  async create(memberId: string, input: z.infer<typeof memberNoteSchema>) {
    const member = await this.loadMember(memberId);
    const note = await this.prisma.db.$transaction(async (tx) => {
      const n = await tx.memberNote.create({
        data: { tenantId: currentTenant().id, memberId, authorUserId: ctx().userId ?? null, note: input.note, isPrivate: input.isPrivate },
      });
      await this.audit.log(
        {
          action: 'member.note_added',
          entityType: 'MemberNote',
          entityId: n.id,
          // Note text stays out of the summary (it may be private); it is kept in `after`.
          summary: `Added a ${n.isPrivate ? 'private' : 'shared'} note on ${member.fullName}`,
          after: { memberId, isPrivate: n.isPrivate, note: n.note },
        },
        tx,
      );
      return n;
    });
    return (await this.present([note]))[0];
  }

  /** Loads a note the current user may change; 404 if hidden from them, 403 if visible but not theirs. */
  private async loadEditable(memberId: string, noteId: string) {
    const note = await this.prisma.db.memberNote.findFirst({ where: { id: noteId, memberId, ...visibleNotesWhere() } });
    if (!note) throw notFound('Note');
    const isAuthor = note.authorUserId === ctx().userId;
    if (!hasPermission('members.notes_manage') && !(isAuthor && hasPermission('members.notes'))) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You can only change your own notes' });
    }
    return note;
  }

  async update(memberId: string, noteId: string, input: z.infer<typeof updateMemberNoteSchema>) {
    const note = await this.loadEditable(memberId, noteId);
    const { before, after, changed } = diff(note, input);
    if (!changed.length) return (await this.present([note]))[0];
    const updated = await this.prisma.db.$transaction(async (tx) => {
      const n = await tx.memberNote.update({ where: { id: noteId }, data: input });
      await this.audit.log(
        { action: 'member.note_updated', entityType: 'MemberNote', entityId: noteId, summary: `Edited a note (${changed.join(', ')})`, before, after },
        tx,
      );
      return n;
    });
    return (await this.present([updated]))[0];
  }

  async remove(memberId: string, noteId: string) {
    const note = await this.loadEditable(memberId, noteId);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.memberNote.delete({ where: { id: noteId } });
      await this.audit.log(
        {
          action: 'member.note_deleted',
          entityType: 'MemberNote',
          entityId: noteId,
          summary: 'Deleted a note',
          before: { memberId, authorUserId: note.authorUserId, isPrivate: note.isPrivate, note: note.note },
        },
        tx,
      );
    });
  }
}
