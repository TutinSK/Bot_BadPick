import { eq, and, ne, sql, inArray } from 'drizzle-orm';
import { db, sqlite } from '../db';
import { sessions, registrations, users } from '../db/schema';
import type { Session, Registration, User } from '../db/schema';

// ─── Tạo buổi mới ─────────────────────────────────────────────
export function createSession(data: {
  sessionType: 'cau' | 'pick';
  sessionDate: string;
  sessionTime?: string | null;
  maxSlots: number;
  venue: string | null;
  createdBy: number;
  chatId: number;
}): Session {
  const [session] = db
    .insert(sessions)
    .values({
      sessionType: data.sessionType,
      sessionDate: data.sessionDate,
      sessionTime: data.sessionTime ?? null,
      maxSlots: data.maxSlots,
      venue: data.venue,
      status: 'open',
      createdBy: data.createdBy,
      chatId: data.chatId,
    })
    .returning()
    .all();
  return session;
}

// ─── Lưu messageId sau khi bot post lên group ─────────────────
export function updateSessionMessage(
  sessionId: number,
  messageId: number,
  chatId: number
): void {
  db.update(sessions)
    .set({ messageId, chatId })
    .where(eq(sessions.sessionId, sessionId))
    .run();
}

// ─── Lấy buổi theo ID ─────────────────────────────────────────
export function getSession(sessionId: number): Session | undefined {
  return db
    .select()
    .from(sessions)
    .where(eq(sessions.sessionId, sessionId))
    .get();
}

// ─── Sửa thông tin buổi (chỉ khi còn open) ───────────────────
export function updateSessionInfo(
  sessionId: number,
  fields: Partial<{
    sessionDate: string;
    sessionTime: string | null;
    venue: string | null;
    maxSlots: number;
  }>
): { ok: true } | { ok: false; reason: string } {
  const session = getSession(sessionId);
  if (!session) return { ok: false, reason: 'Buổi không tồn tại.' };
  if (session.status !== 'open') return { ok: false, reason: 'Chỉ có thể sửa buổi đang mở (chưa chốt).' };
  db.update(sessions).set(fields).where(eq(sessions.sessionId, sessionId)).run();
  return { ok: true };
}

// ─── Lấy danh sách buổi đang mở ───────────────────────────────
export function getOpenSessions(): Session[] {
  return db
    .select()
    .from(sessions)
    .where(inArray(sessions.status, ['open', 'finalized']))
    .all();
}

// ─── Đăng ký user vào buổi ────────────────────────────────────
export type RegisterResult =
  | { ok: true; voteOrder: number; isWaitlist: boolean }
  | { ok: false; reason: 'already_registered' | 'finalized' | 'full' };

export function registerUser(sessionId: number, userId: number, guestCount = 0): RegisterResult {
  const session = getSession(sessionId);
  if (!session) return { ok: false, reason: 'finalized' };
  if (session.status === 'finalized' || session.status === 'calculated') {
    return { ok: false, reason: 'finalized' };
  }

  // Kiểm tra đã đăng ký chưa
  const existing = db
    .select()
    .from(registrations)
    .where(
      and(
        eq(registrations.sessionId, sessionId),
        eq(registrations.userId, userId)
      )
    )
    .get();

  if (existing && existing.status !== 'cancelled') {
    return { ok: false, reason: 'already_registered' };
  }

  // Kiểm tra headcount thực (người + khách) không vượt maxSlots
  const currentHeadcount = getRegisteredCount(sessionId);
  if (currentHeadcount + 1 + guestCount > session.maxSlots) {
    return { ok: false, reason: 'full' };
  }

  // Đếm số dòng đăng ký để tính voteOrder
  const countResult = db
    .select({ count: sql<number>`count(*)` })
    .from(registrations)
    .where(
      and(
        eq(registrations.sessionId, sessionId),
        ne(registrations.status, 'cancelled')
      )
    )
    .get();
  const currentCount = countResult?.count ?? 0;
  const voteOrder = currentCount + 1;
  const isWaitlist = false; // đã check headcount ở trên, không vượt maxSlots

  if (existing) {
    db.update(registrations)
      .set({ status: 'registered', voteOrder, cancelledAt: null, addedByAdmin: 0, guestCount })
      .where(eq(registrations.regId, existing.regId))
      .run();
  } else {
    db.insert(registrations)
      .values({ sessionId, userId, voteOrder, status: 'registered', guestCount })
      .run();
  }

  return { ok: true, voteOrder, isWaitlist };
}

// ─── Hủy đăng ký ─────────────────────────────────────────────
export function cancelRegistration(
  sessionId: number,
  userId: number
): boolean {
  const reg = db
    .select()
    .from(registrations)
    .where(
      and(
        eq(registrations.sessionId, sessionId),
        eq(registrations.userId, userId),
        ne(registrations.status, 'cancelled')
      )
    )
    .get();

  if (!reg) return false;

  db.update(registrations)
    .set({
      status: 'cancelled',
      cancelledAt: sql`(datetime('now', 'localtime'))`,
    })
    .where(eq(registrations.regId, reg.regId))
    .run();

  return true;
}

// ─── Đếm tổng headcount (người + khách) ──────────────────────
export function getRegisteredCount(sessionId: number): number {
  const rows = db
    .select()
    .from(registrations)
    .where(
      and(
        eq(registrations.sessionId, sessionId),
        ne(registrations.status, 'cancelled')
      )
    )
    .all();
  return rows.reduce((sum, r) => sum + 1 + (r.guestCount ?? 0), 0);
}

// ─── Lấy danh sách người đăng ký kèm tên ────────────────────
export function getRegisteredPlayers(
  sessionId: number,
  statusFilter?: string[]
): Array<{ reg: Registration; user: User }> {
  const statusList = statusFilter ?? ['registered', 'finalized'];
  const regs = db
    .select()
    .from(registrations)
    .where(
      and(
        eq(registrations.sessionId, sessionId),
        inArray(registrations.status, statusList)
      )
    )
    .all();

  return regs
    .map((reg) => {
      const user = db
        .select()
        .from(users)
        .where(eq(users.userId, reg.userId))
        .get();
      return user ? { reg, user } : null;
    })
    .filter((x): x is { reg: Registration; user: User } => x !== null)
    .sort((a, b) => a.reg.voteOrder - b.reg.voteOrder);
}

// ─── Kiểm tra user đã đăng ký chưa ───────────────────────────
export function isUserRegistered(sessionId: number, userId: number): boolean {
  const reg = db
    .select()
    .from(registrations)
    .where(
      and(
        eq(registrations.sessionId, sessionId),
        eq(registrations.userId, userId),
        ne(registrations.status, 'cancelled')
      )
    )
    .get();
  return !!reg;
}

// ─── Admin thêm người vào buổi ───────────────────────────────
export function adminAddPlayer(
  sessionId: number,
  userId: number
): { ok: boolean; reason?: string } {
  const session = getSession(sessionId);
  if (!session) return { ok: false, reason: 'Buổi không tồn tại.' };
  if (session.status === 'calculated') {
    return { ok: false, reason: 'Buổi đã tính tiền, không thể thêm người.' };
  }

  const existing = db
    .select()
    .from(registrations)
    .where(
      and(
        eq(registrations.sessionId, sessionId),
        eq(registrations.userId, userId)
      )
    )
    .get();

  if (existing && existing.status !== 'cancelled') {
    return { ok: false, reason: 'Người này đã có trong danh sách.' };
  }

  const countResult = db
    .select({ count: sql<number>`count(*)` })
    .from(registrations)
    .where(
      and(
        eq(registrations.sessionId, sessionId),
        ne(registrations.status, 'cancelled')
      )
    )
    .get();
  const currentCount = countResult?.count ?? 0;
  const voteOrder = currentCount + 1;

  if (existing) {
    db.update(registrations)
      .set({
        status: session.status === 'finalized' ? 'finalized' : 'registered',
        voteOrder,
        cancelledAt: null,
        addedByAdmin: 1,
      })
      .where(eq(registrations.regId, existing.regId))
      .run();
  } else {
    db.insert(registrations)
      .values({
        sessionId,
        userId,
        voteOrder,
        status: session.status === 'finalized' ? 'finalized' : 'registered',
        addedByAdmin: 1,
      })
      .run();
  }

  return { ok: true };
}

// ─── Admin xóa người khỏi buổi ──────────────────────────────
export function adminRemovePlayer(
  sessionId: number,
  userId: number
): { ok: boolean; reason?: string } {
  const session = getSession(sessionId);
  if (!session) return { ok: false, reason: 'Buổi không tồn tại.' };
  if (session.status === 'calculated') {
    return { ok: false, reason: 'Buổi đã tính tiền, không thể xóa người.' };
  }

  const reg = db
    .select()
    .from(registrations)
    .where(
      and(
        eq(registrations.sessionId, sessionId),
        eq(registrations.userId, userId),
        ne(registrations.status, 'cancelled')
      )
    )
    .get();

  if (!reg) return { ok: false, reason: 'Người này không có trong danh sách.' };

  db.update(registrations)
    .set({
      status: 'cancelled',
      cancelledAt: sql`(datetime('now', 'localtime'))`,
    })
    .where(eq(registrations.regId, reg.regId))
    .run();

  return { ok: true };
}

// ─── Chốt danh sách (finalize) ───────────────────────────────
export function finalizeSession(
  sessionId: number
): { ok: boolean; reason?: string; count?: number } {
  const session = getSession(sessionId);
  if (!session) return { ok: false, reason: 'Buổi không tồn tại.' };
  if (session.status !== 'open') {
    return { ok: false, reason: `Buổi đang ở trạng thái "${session.status}", không thể chốt.` };
  }

  const count = getRegisteredCount(sessionId);
  if (count === 0) {
    return { ok: false, reason: 'Danh sách trống, không thể chốt.' };
  }

  // Cập nhật registrations registered → finalized
  db.update(registrations)
    .set({ status: 'finalized' })
    .where(
      and(
        eq(registrations.sessionId, sessionId),
        eq(registrations.status, 'registered')
      )
    )
    .run();

  // Cập nhật session status
  db.update(sessions)
    .set({ status: 'finalized' })
    .where(eq(sessions.sessionId, sessionId))
    .run();

  return { ok: true, count };
}

// ─── Lưu nháp chi phí (chưa tính) ───────────────────────────
export function saveSessionCostDraft(
  sessionId: number,
  totalCost: number,
  shuttleCost: number,
  shuttleBuyerId: number | null
): void {
  db.update(sessions)
    .set({
      totalCost,
      shuttleCost: shuttleCost > 0 ? shuttleCost : null,
      shuttleBuyerId: shuttleBuyerId || null,
    })
    .where(eq(sessions.sessionId, sessionId))
    .run();
}

// ─── Nhập chi phí buổi (dùng cho lệnh /setcost) ──────────────
export function setSessionCost(
  sessionId: number,
  totalCost: number
): { ok: boolean; reason?: string; costPerPerson?: number; count?: number } {
  const session = getSession(sessionId);
  if (!session) return { ok: false, reason: 'Buổi không tồn tại.' };
  if (session.status === 'open') {
    // Chỉ lưu chi phí, chưa tính (chưa chốt)
    db.update(sessions)
      .set({ totalCost })
      .where(eq(sessions.sessionId, sessionId))
      .run();
    return { ok: true };
  }

  // Nếu finalized hoặc calculated → tính tiền ngay (dùng shuttle đã lưu nếu có)
  return calculateSessionCost(sessionId, totalCost);
}

// ─── Tính tiền buổi ──────────────────────────────────────────
export function calculateSessionCost(
  sessionId: number,
  totalCost?: number,
  shuttleCost: number = 0,
  shuttleBuyerId?: number
): {
  ok: boolean;
  reason?: string;
  costPerPerson?: number; // backward compat
  perPerson?: number;
  buyerAmount?: number;
  buyerName?: string;
  count?: number;
} {
  const session = getSession(sessionId);
  if (!session) return { ok: false, reason: 'Buổi không tồn tại.' };
  if (session.status === 'open') {
    return { ok: false, reason: 'Buổi chưa được chốt. Dùng /finalize trước.' };
  }

  const cost = totalCost ?? session.totalCost;
  if (!cost || cost <= 0) {
    return { ok: false, reason: 'Chưa có tổng chi phí. Dùng /setcost để nhập.' };
  }

  // Dùng shuttle từ tham số hoặc từ DB
  const shuttle = shuttleCost > 0 ? shuttleCost : (session.shuttleCost ?? 0);
  const buyerId = shuttleBuyerId ?? session.shuttleBuyerId ?? undefined;

  const players = getRegisteredPlayers(sessionId, ['finalized']);
  if (players.length === 0) {
    return { ok: false, reason: 'Không có người trong danh sách chốt.' };
  }

  // Tổng headcount = mỗi người + số khách họ dẫn
  const totalHeadcount = players.reduce((sum, { reg }) => sum + 1 + (reg.guestCount ?? 0), 0);
  const perPerson = Math.ceil((cost + shuttle) / totalHeadcount);

  // Cập nhật session
  db.update(sessions)
    .set({
      totalCost: cost,
      shuttleCost: shuttle > 0 ? shuttle : null,
      shuttleBuyerId: buyerId ?? null,
      costPerPerson: perPerson,
      status: 'calculated',
    })
    .where(eq(sessions.sessionId, sessionId))
    .run();

  // Tạo payment records — mỗi user trả theo số đầu người họ chiếm
  players.forEach(({ user, reg }) => {
    const heads = 1 + (reg.guestCount ?? 0);
    const amount = heads * perPerson;
    if (amount > 0) {
      sqlite
        .prepare(
          `INSERT INTO payments (session_id, user_id, amount, status)
           VALUES (?, ?, ?, 'pending')
           ON CONFLICT(session_id, user_id) DO UPDATE SET amount = excluded.amount, status = 'pending'`
        )
        .run(sessionId, user.userId, amount);
    }
  });

  return { ok: true, costPerPerson: perPerson, perPerson, count: totalHeadcount };
}

// ─── Xóa buổi (và tất cả registrations + payments) ──────────
export function deleteSession(
  sessionId: number
): { ok: boolean; reason?: string } {
  const session = getSession(sessionId);
  if (!session) return { ok: false, reason: 'Buổi không tồn tại.' };

  sqlite.prepare('DELETE FROM payments WHERE session_id = ?').run(sessionId);
  sqlite.prepare('DELETE FROM registrations WHERE session_id = ?').run(sessionId);
  sqlite.prepare('DELETE FROM sessions WHERE session_id = ?').run(sessionId);

  return { ok: true };
}

// ─── Lấy tất cả buổi ─────────────────────────────────────────
export function getAllSessions(): Session[] {
  return db.select().from(sessions).all();
}

// ─── Lấy buổi cần tính tiền thứ 6 ───────────────────────────
export function getSessionsForFriday(): Session[] {
  const today = new Date().toISOString().split('T')[0];
  return sqlite
    .prepare(
      `SELECT * FROM sessions
       WHERE status IN ('open', 'finalized')
       AND session_date <= ?`
    )
    .all(today) as Session[];
}
