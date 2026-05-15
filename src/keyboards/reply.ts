import { Keyboard, InlineKeyboard } from 'grammy';
import type { Session } from '../db/schema';
import { formatDate, sessionTypeEmoji } from '../utils/formatters';

/** Bàn phím thường trú cho user thường */
export const userKeyboard = new Keyboard()
  .text('📋 Xem buổi').text('💸 Báo đã CK').row()
  .text('💰 Công nợ')
  .resized()
  .persistent();

/** Bàn phím thường trú cho admin */
export const adminKeyboard = new Keyboard()
  .text('➕ Tạo buổi').text('🔒 Chốt danh sách').row()
  .text('✏️ Sửa buổi').text('📋 Xem buổi').text('💵 Nhập chi phí').row()
  .text('💰 Công nợ').text('💸 Báo đã CK').row()
  .text('💳 Nạp quỹ').text('👥 Danh sách users').row()
  .text('📣 Nhắc đóng quỹ tháng').text('✉️ Gửi tin nhắn').row()
  .resized()
  .persistent();

/** Chọn loại buổi khi tạo mới */
export const sessionTypeKeyboard = new InlineKeyboard()
  .text('🏸 Cầu lông (max 10)', 'newses_type:cau')
  .text('🏓 Pickleball (max 8)', 'newses_type:pick');

const STATUS_SHORT: Record<string, string> = {
  open: '🟢',
  finalized: '🔒',
  calculated: '✅',
};

/** Chọn buổi để thực hiện action */
export function selectSessionKeyboard(
  sessions: Session[],
  action: 'finalize_select' | 'cost_select' | 'paystatus_select' | 'delete_select' | 'edit_select'
): InlineKeyboard {
  const kb = new InlineKeyboard();
  sessions.forEach((s) => {
    const emoji = sessionTypeEmoji(s.sessionType);
    const date = formatDate(s.sessionDate);
    const statusIcon = STATUS_SHORT[s.status] ?? '';
    kb.text(
      `${statusIcon} ${emoji} #${s.sessionId} ${s.sessionType.toUpperCase()} ${date}`,
      `${action}:${s.sessionId}`
    ).row();
  });
  kb.text('❌ Hủy', 'cancel_flow');
  return kb;
}
