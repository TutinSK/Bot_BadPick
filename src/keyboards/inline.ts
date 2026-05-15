import { InlineKeyboard } from 'grammy';
import type { Payment, Session } from '../db/schema';
import { vnd, formatDate, sessionTypeEmoji } from '../utils/formatters';

/** Keyboard thống nhất cho mọi tin nhắn buổi (group + DM notification + Xem buổi) */
export function groupSessionKeyboard(
  sessionId: number,
  showDelete: boolean = false
): InlineKeyboard {
  const kb = new InlineKeyboard()
    .text('✅ Đăng ký', `reg:${sessionId}`)
    .text('👥 Đi cùng...', `reg_multi:${sessionId}`)
    .text('❌ Hủy', `cancel:${sessionId}`).row()
    .text('📋 Xem DS', `view:${sessionId}`);
  if (showDelete) {
    kb.row().text('➖ Xóa người', `remove_select:${sessionId}`);
    kb.row().text('🗑️ Xóa buổi này', `delete_select:${sessionId}`);
  }
  return kb;
}

/** Nút đăng ký/hủy cho chat RIÊNG (hiện theo trạng thái user) */
export function sessionKeyboard(
  sessionId: number,
  isRegistered: boolean,
  showDelete: boolean = false
): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (isRegistered) {
    kb.text('❌ Hủy đăng ký', `cancel:${sessionId}`);
  } else {
    kb.text('✅ Đăng ký', `reg:${sessionId}`)
      .text('👥 Đi cùng mấy bạn?', `reg_multi:${sessionId}`);
  }
  kb.text('📋 Xem DS', `view:${sessionId}`);
  if (showDelete) {
    kb.row().text('➖ Xóa người', `remove_select:${sessionId}`);
    kb.row().text('🗑️ Xóa buổi này', `delete_select:${sessionId}`);
  }
  return kb;
}

/** Xác nhận hủy đăng ký */
export function cancelConfirmKeyboard(sessionId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text('Có, hủy đăng ký', `confirmcancel:${sessionId}`)
    .text('Không, giữ lại', `abortcancel:${sessionId}`);
}

/** Chọn buổi để báo chuyển khoản */
export function paymentSessionsKeyboard(
  pendingPayments: Array<{
    sessionId: number;
    sessionType: string;
    sessionDate: string;
    amount: number;
  }>
): InlineKeyboard {
  const kb = new InlineKeyboard();
  pendingPayments.forEach((p) => {
    const emoji = sessionTypeEmoji(p.sessionType);
    const type = p.sessionType.toUpperCase();
    const date = formatDate(p.sessionDate);
    kb.text(
      `${emoji} ${type} ${date} — ${vnd(p.amount)}`,
      `reportpaid:${p.sessionId}`
    ).row();
  });
  kb.text('❌ Hủy', 'cancelpaid');
  return kb;
}

/** Chọn người mua cầu/bóng */
export function shuttleBuyerKeyboard(
  sessionId: number,
  players: Array<{ userId: number; fullName: string }>
): InlineKeyboard {
  const kb = new InlineKeyboard();
  players.forEach((p) => {
    kb.text(p.fullName, `shuttle_buyer:${sessionId}:${p.userId}`).row();
  });
  return kb;
}

/** Nút xác nhận cho admin trong /paymentstatus */
export function paymentStatusKeyboard(
  transferredPayments: Array<
    Payment & { fullName: string; sessionType: string; sessionDate: string }
  >
): InlineKeyboard {
  const kb = new InlineKeyboard();
  transferredPayments.forEach((p) => {
    const emoji = sessionTypeEmoji(p.sessionType);
    const date = formatDate(p.sessionDate);
    kb.text(
      `✅ Xác nhận: ${p.fullName} (${emoji} ${date}) — ${vnd(p.amount)}`,
      `confirmpay:${p.sessionId}:${p.userId}`
    ).row();
  });
  return kb;
}
