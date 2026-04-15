import { eq, and, inArray, sql } from 'drizzle-orm';
import { db } from '../db';
import { payments, users, sessions, registrations } from '../db/schema';
import type { Payment, Session } from '../db/schema';

// ─── Lấy tất cả payment của một buổi kèm tên user ─────────────
export function getSessionPayments(
  sessionId: number
): Array<Payment & { fullName: string }> {
  const rows = db
    .select()
    .from(payments)
    .where(eq(payments.sessionId, sessionId))
    .all();

  return rows.map((p) => {
    const user = db
      .select()
      .from(users)
      .where(eq(users.userId, p.userId))
      .get();
    return { ...p, fullName: user?.fullName ?? `User#${p.userId}` };
  });
}

// ─── Lấy payment pending của user (để báo CK) ─────────────────
export function getPendingPayments(userId: number): Array<
  Payment & {
    sessionType: string;
    sessionDate: string;
    sessionStatus: string;
  }
> {
  const rows = db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.userId, userId),
        eq(payments.status, 'pending')
      )
    )
    .all();

  return rows
    .filter((p) => p.amount > 0) // Bỏ qua người mua cầu/bóng không cần nộp tiền
    .map((p) => {
      const session = db
        .select()
        .from(sessions)
        .where(eq(sessions.sessionId, p.sessionId))
        .get();
      return {
        ...p,
        sessionType: session?.sessionType ?? '',
        sessionDate: session?.sessionDate ?? '',
        sessionStatus: session?.status ?? '',
      };
    });
}

// ─── Lấy tất cả payment của user ─────────────────────────────
export function getAllUserPayments(userId: number): Array<
  Payment & {
    sessionType: string;
    sessionDate: string;
    sessionStatus: string;
  }
> {
  const rows = db
    .select()
    .from(payments)
    .where(eq(payments.userId, userId))
    .all();

  return rows.map((p) => {
    const session = db
      .select()
      .from(sessions)
      .where(eq(sessions.sessionId, p.sessionId))
      .get();
    return {
      ...p,
      sessionType: session?.sessionType ?? '',
      sessionDate: session?.sessionDate ?? '',
      sessionStatus: session?.status ?? '',
    };
  });
}

// ─── Tổng nợ chưa chuyển của từng user (cho admin) ───────────
export function getAllPendingDebts(): Array<{
  userId: number;
  fullName: string;
  totalAmount: number;
  sessions: Array<{ sessionId: number; sessionType: string; sessionDate: string; amount: number }>;
}> {
  const allPending = db
    .select()
    .from(payments)
    .where(eq(payments.status, 'pending'))
    .all()
    .filter((p) => p.amount > 0);

  const byUser = new Map<number, { amount: number; sessions: typeof allPending }>();
  for (const p of allPending) {
    const entry = byUser.get(p.userId) ?? { amount: 0, sessions: [] };
    entry.amount += p.amount;
    entry.sessions.push(p);
    byUser.set(p.userId, entry);
  }

  const result = [];
  for (const [userId, data] of byUser.entries()) {
    const user = db.select().from(users).where(eq(users.userId, userId)).get();
    const sessionDetails = data.sessions.map((p) => {
      const s = db.select().from(sessions).where(eq(sessions.sessionId, p.sessionId)).get();
      return {
        sessionId: p.sessionId,
        sessionType: s?.sessionType ?? '',
        sessionDate: s?.sessionDate ?? '',
        amount: p.amount,
      };
    });
    result.push({ userId, fullName: user?.fullName ?? `User#${userId}`, totalAmount: data.amount, sessions: sessionDetails });
  }
  return result.sort((a, b) => b.totalAmount - a.totalAmount);
}

// ─── Danh sách user đã báo chuyển khoản (chờ xác nhận) ───────
export function getTransferredUsers(): Array<{ userId: number; fullName: string }> {
  const rows = db
    .select()
    .from(payments)
    .where(eq(payments.status, 'transferred'))
    .all()
    .filter((p) => p.amount > 0);

  const seen = new Set<number>();
  const result: Array<{ userId: number; fullName: string }> = [];
  for (const p of rows) {
    if (!seen.has(p.userId)) {
      seen.add(p.userId);
      const user = db.select().from(users).where(eq(users.userId, p.userId)).get();
      result.push({ userId: p.userId, fullName: user?.fullName ?? `User#${p.userId}` });
    }
  }
  return result;
}

// ─── User báo đã chuyển khoản ─────────────────────────────────
export function reportTransferred(
  sessionId: number,
  userId: number
): { ok: boolean; reason?: string; amount?: number } {
  const payment = db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.sessionId, sessionId),
        eq(payments.userId, userId)
      )
    )
    .get();

  if (!payment) {
    return { ok: false, reason: 'Không tìm thấy khoản nợ cho buổi này.' };
  }
  if (payment.status === 'confirmed') {
    return { ok: false, reason: 'Khoản này đã được xác nhận rồi.' };
  }
  if (payment.status === 'transferred') {
    return { ok: false, reason: 'Bạn đã báo chuyển khoản rồi, đang chờ admin xác nhận.' };
  }

  db.update(payments)
    .set({
      status: 'transferred',
      transferredAt: sql`(datetime('now', 'localtime'))`,
    })
    .where(
      and(eq(payments.sessionId, sessionId), eq(payments.userId, userId))
    )
    .run();

  return { ok: true, amount: payment.amount };
}

// ─── Admin xác nhận thanh toán ────────────────────────────────
export function confirmPayment(
  sessionId: number,
  userId: number,
  confirmedBy: number
): { ok: boolean; reason?: string; amount?: number } {
  const payment = db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.sessionId, sessionId),
        eq(payments.userId, userId)
      )
    )
    .get();

  if (!payment) {
    return { ok: false, reason: 'Không tìm thấy khoản thanh toán.' };
  }
  if (payment.status === 'confirmed') {
    return { ok: false, reason: 'Đã xác nhận rồi.' };
  }
  if (payment.status === 'pending') {
    return { ok: false, reason: 'User chưa báo chuyển khoản.' };
  }

  db.update(payments)
    .set({
      status: 'confirmed',
      confirmedAt: sql`(datetime('now', 'localtime'))`,
      confirmedBy,
    })
    .where(
      and(eq(payments.sessionId, sessionId), eq(payments.userId, userId))
    )
    .run();

  return { ok: true, amount: payment.amount };
}

// ─── Lấy payment "transferred" (chờ xác nhận) kèm info ───────
export function getTransferredPayments(sessionId: number): Array<
  Payment & { fullName: string; sessionType: string; sessionDate: string }
> {
  const session = db
    .select()
    .from(sessions)
    .where(eq(sessions.sessionId, sessionId))
    .get();

  const rows = db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.sessionId, sessionId),
        eq(payments.status, 'transferred')
      )
    )
    .all();

  return rows.map((p) => {
    const user = db
      .select()
      .from(users)
      .where(eq(users.userId, p.userId))
      .get();
    return {
      ...p,
      fullName: user?.fullName ?? `User#${p.userId}`,
      sessionType: session?.sessionType ?? '',
      sessionDate: session?.sessionDate ?? '',
    };
  });
}

// ─── Nạp tiền vào quỹ user ────────────────────────────────────
export function topUpUser(userId: number, amount: number): void {
  db.update(users)
    .set({ balance: sql`balance + ${amount}` })
    .where(eq(users.userId, userId))
    .run();
}

export function topUpAllUsers(amount: number): number {
  const allUsers = db.select().from(users).all();
  for (const u of allUsers) {
    db.update(users)
      .set({ balance: sql`balance + ${amount}` })
      .where(eq(users.userId, u.userId))
      .run();
  }
  return allUsers.length;
}

// ─── Trừ tiền từ quỹ user khi báo CK ─────────────────────────
export function deductAndConfirm(
  sessionId: number,
  userId: number
): { ok: boolean; reason?: string; amount?: number; newBalance?: number } {
  const payment = db
    .select()
    .from(payments)
    .where(and(eq(payments.sessionId, sessionId), eq(payments.userId, userId)))
    .get();

  if (!payment) return { ok: false, reason: 'Không tìm thấy khoản nợ cho buổi này.' };
  if (payment.status === 'confirmed') return { ok: false, reason: 'Khoản này đã được xác nhận rồi.' };

  // Trừ balance
  db.update(users)
    .set({ balance: sql`balance - ${payment.amount}` })
    .where(eq(users.userId, userId))
    .run();

  // Mark confirmed
  db.update(payments)
    .set({
      status: 'confirmed',
      transferredAt: sql`(datetime('now', 'localtime'))`,
      confirmedAt: sql`(datetime('now', 'localtime'))`,
    })
    .where(and(eq(payments.sessionId, sessionId), eq(payments.userId, userId)))
    .run();

  const newBalance = db.select().from(users).where(eq(users.userId, userId)).get()?.balance ?? 0;
  return { ok: true, amount: payment.amount, newBalance };
}

// ─── Lấy số dư của tất cả user (cho admin) ───────────────────
export function getAllUserBalances(): Array<{ userId: number; fullName: string; balance: number }> {
  return db
    .select()
    .from(users)
    .all()
    .map((u) => ({ userId: u.userId, fullName: u.fullName, balance: u.balance ?? 0 }))
    .sort((a, b) => a.balance - b.balance);
}

// ─── Reset quỹ tất cả user về giá trị cụ thể ─────────────────
export function resetAllBalancesTo(amount: number): number {
  const allUsers = db.select().from(users).all();
  for (const u of allUsers) {
    db.update(users)
      .set({ balance: amount })
      .where(eq(users.userId, u.userId))
      .run();
  }
  return allUsers.length;
}

// ─── Xóa user (kèm đăng ký và thanh toán) ────────────────────
export function deleteUser(userId: number): { ok: boolean; fullName?: string } {
  const user = db.select().from(users).where(eq(users.userId, userId)).get();
  if (!user) return { ok: false };
  db.delete(payments).where(eq(payments.userId, userId)).run();
  db.delete(registrations).where(eq(registrations.userId, userId)).run();
  db.delete(users).where(eq(users.userId, userId)).run();
  return { ok: true, fullName: user.fullName };
}
