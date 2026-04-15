import type { Session, Payment } from '../db/schema';

export function vnd(amount: number): string {
  return amount.toLocaleString('vi-VN') + 'đ';
}

export function formatDate(dateStr: string): string {
  // dateStr: 'YYYY-MM-DD'
  const [year, month, day] = dateStr.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  const days = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  const dayName = days[date.getDay()];
  const d = String(day).padStart(2, '0');
  const m = String(month).padStart(2, '0');
  return `${dayName} ${d}/${m}/${year}`;
}

export function sessionTypeName(type: string): string {
  return type === 'cau' ? 'CẦU LÔNG' : 'PICKLEBALL';
}

export function sessionTypeEmoji(type: string): string {
  return type === 'cau' ? '🏸' : '🏓';
}

export function statusLabel(status: string): string {
  if (status === 'open') return '🟢 Đang mở';
  if (status === 'finalized') return '🔒 Đã chốt';
  return '✅ Đã tính tiền';
}

/** Tạo nội dung tin nhắn buổi (dùng để post và edit) */
export function formatSessionMessage(
  session: Session,
  names: string[],
  registeredCount: number
): string {
  const emoji = sessionTypeEmoji(session.sessionType);
  const typeName = sessionTypeName(session.sessionType);
  const dateStr = formatDate(session.sessionDate);

  let msg = `${emoji} <b>BUỔI ${typeName}</b>\n`;
  msg += `📅 ${dateStr}`;
  if (session.sessionTime) msg += `  ⏰ ${session.sessionTime}`;
  msg += '\n';
  if (session.venue) msg += `📍 Sân: ${session.venue}\n`;
  msg += `👥 Đăng ký: ${registeredCount}/${session.maxSlots}  |  ${statusLabel(session.status)}\n`;

  if (names.length > 0) {
    msg += `\n<b>Danh sách:</b>\n`;
    names.forEach((name, i) => {
      msg += `${i + 1}. ${name}\n`;
    });
  }

  if (session.status === 'calculated' && session.costPerPerson) {
    msg += `\n💰 Chi phí mỗi người: <b>${vnd(session.costPerPerson)}</b>`;
    if (session.shuttleCost) {
      msg += ` (gồm ${vnd(session.shuttleCost)} cầu/bóng)`;
    }
  }

  return msg;
}

/** Tạo nội dung danh sách để show popup */
export function formatPlayerListPopup(
  session: Session,
  names: string[],
  registeredCount: number
): string {
  const emoji = sessionTypeEmoji(session.sessionType);
  const dateStr = formatDate(session.sessionDate);
  let msg = `${emoji} ${session.sessionType.toUpperCase()} ${dateStr}\n`;
  msg += `Đăng ký: ${registeredCount}/${session.maxSlots}\n\n`;
  if (names.length === 0) {
    msg += '(Chưa có ai đăng ký)';
  } else {
    names.forEach((name, i) => {
      msg += `${i + 1}. ${name}\n`;
    });
  }
  return msg;
}

/** Tổng kết thanh toán một buổi */
export function formatPaymentStatus(
  session: Session,
  payments: Array<Payment & { fullName: string }>,
  shuttleBuyerName?: string
): string {
  const emoji = sessionTypeEmoji(session.sessionType);
  const typeName = sessionTypeName(session.sessionType);
  const dateStr = formatDate(session.sessionDate);

  const pending = payments.filter((p) => p.status === 'pending');
  const transferred = payments.filter((p) => p.status === 'transferred');
  const confirmed = payments.filter((p) => p.status === 'confirmed');

  let msg = `💰 <b>THANH TOÁN - ${emoji} ${typeName} ${dateStr}</b>\n`;
  if (session.totalCost) {
    msg += `💰 Sân: <b>${vnd(session.totalCost)}</b>`;
    if (session.shuttleCost) {
      msg += ` | 🏸 Cầu/bóng: <b>${vnd(session.shuttleCost)}</b>`;
    }
    if (session.costPerPerson) {
      msg += ` | ${session.costPerPerson && payments.length > 0 ? payments.length : '?'} người | Mỗi người: <b>${vnd(session.costPerPerson)}</b>`;
    }
    msg += '\n';
  }
  if (session.shuttleCost && (shuttleBuyerName || session.shuttleBuyerId)) {
    const buyerDisplay = shuttleBuyerName ?? `User#${session.shuttleBuyerId}`;
    const perPerson = session.costPerPerson ?? 0;
    const buyerNet = perPerson - session.shuttleCost;
    if (buyerNet < 0) {
      msg += `🏸 ${buyerDisplay} mua cầu/bóng → được hoàn lại: <b>${vnd(-buyerNet)}</b>\n`;
    } else if (buyerNet === 0) {
      msg += `🏸 ${buyerDisplay} mua cầu/bóng → không cần chuyển khoản\n`;
    } else {
      msg += `🏸 ${buyerDisplay} mua cầu/bóng → chỉ trả: <b>${vnd(buyerNet)}</b>\n`;
    }
  }
  msg += '─────────────────────\n';

  if (pending.length > 0) {
    msg += '\n⏳ <b>CHƯA CHUYỂN:</b>\n';
    pending.forEach((p) => (msg += `  • ${p.fullName} — ${vnd(p.amount)}\n`));
  }
  if (transferred.length > 0) {
    msg += '\n🔄 <b>CHỜ XÁC NHẬN:</b>\n';
    transferred.forEach(
      (p) => (msg += `  • ${p.fullName} — ${vnd(p.amount)}\n`)
    );
  }
  if (confirmed.length > 0) {
    msg += '\n✅ <b>ĐÃ XONG:</b>\n';
    confirmed.forEach(
      (p) => (msg += `  • ${p.fullName} — ${vnd(p.amount)} ✓\n`)
    );
  }

  return msg;
}

/** Công nợ của user */
export function formatMyPayments(
  payments: Array<
    Payment & {
      sessionType: string;
      sessionDate: string;
      sessionStatus: string;
    }
  >
): string {
  if (payments.length === 0) return '✅ Bạn không có khoản nợ nào!';

  const pending = payments.filter((p) => p.status === 'pending');
  const transferred = payments.filter((p) => p.status === 'transferred');
  const confirmed = payments.filter((p) => p.status === 'confirmed');

  let msg = '💰 <b>CÔNG NỢ CỦA BẠN</b>\n─────────────────────\n';

  if (pending.length > 0) {
    msg += '\n⏳ <b>CÒN NỢ:</b>\n';
    pending.forEach((p) => {
      const dateStr = formatDate(p.sessionDate);
      const emoji = sessionTypeEmoji(p.sessionType);
      msg += `  • ${emoji} ${p.sessionType.toUpperCase()} ${dateStr}: <b>${vnd(p.amount)}</b>\n`;
    });
  }

  if (transferred.length > 0) {
    msg += '\n🔄 <b>CHỜ XÁC NHẬN:</b>\n';
    transferred.forEach((p) => {
      const dateStr = formatDate(p.sessionDate);
      const emoji = sessionTypeEmoji(p.sessionType);
      msg += `  • ${emoji} ${p.sessionType.toUpperCase()} ${dateStr}: ${vnd(p.amount)}\n`;
    });
  }

  if (confirmed.length > 0) {
    msg += '\n✅ <b>ĐÃ XONG:</b>\n';
    confirmed.forEach((p) => {
      const dateStr = formatDate(p.sessionDate);
      const emoji = sessionTypeEmoji(p.sessionType);
      msg += `  • ${emoji} ${p.sessionType.toUpperCase()} ${dateStr}: ${vnd(p.amount)} ✓\n`;
    });
  }

  const totalOwed = pending.reduce((sum, p) => sum + p.amount, 0);
  if (totalOwed > 0) {
    msg += `\n<b>Tổng còn nợ: ${vnd(totalOwed)}</b>`;
  }

  return msg;
}

/** Tổng kết tuần post lên group */
export function formatWeeklySummary(
  items: Array<{
    session: Session;
    playerCount: number;
    costPerPerson: number;
    paidCount: number;
    unpaidNames: string[];
  }>
): string {
  if (items.length === 0) return '📋 Không có buổi nào để tổng kết.';

  let msg = '📊 <b>TỔNG KẾT TUẦN</b>\n══════════════════════\n\n';

  items.forEach(({ session, playerCount, costPerPerson, paidCount }) => {
    const emoji = sessionTypeEmoji(session.sessionType);
    const typeName = sessionTypeName(session.sessionType);
    const dateStr = formatDate(session.sessionDate);

    msg += `${emoji} <b>${typeName} - ${dateStr}</b>\n`;
    if (session.totalCost) msg += `💰 Tổng: ${vnd(session.totalCost)}\n`;
    msg += `👥 ${playerCount} người | Mỗi người: <b>${vnd(costPerPerson)}</b>\n`;
    msg += `✅ Đã thanh toán: ${paidCount}/${playerCount}\n\n`;
  });

  const allUnpaid = items.flatMap(({ session, costPerPerson, unpaidNames }) =>
    unpaidNames.map((name) => ({
      name,
      amount: costPerPerson,
      label: `${session.sessionType.toUpperCase()} ${formatDate(session.sessionDate)}`,
    }))
  );

  if (allUnpaid.length > 0) {
    msg += '⏳ <b>DANH SÁCH CẦN CHUYỂN KHOẢN:</b>\n';
    allUnpaid.forEach(({ name, amount, label }) => {
      msg += `  • ${name}: <b>${vnd(amount)}</b> (${label})\n`;
    });
  } else {
    msg += '🎉 Tất cả mọi người đã thanh toán đầy đủ!';
  }

  return msg;
}
