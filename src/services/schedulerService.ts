import cron from 'node-cron';
import { Bot } from 'grammy';
import { config } from '../config';
import * as sessionService from './sessionService';
import * as paymentService from './paymentService';
import {
  formatWeeklySummary,
  vnd,
  formatDate,
  sessionTypeEmoji,
} from '../utils/formatters';

/** Logic tổng kết tuần — chạy tự động thứ 6 hoặc trigger thủ công */
export async function runFridayJob(bot: Bot): Promise<void> {
  console.log('[Scheduler] Chạy tổng kết tuần...');

  const pendingSessions = sessionService.getSessionsForFriday();

  if (pendingSessions.length === 0) {
    console.log('[Scheduler] Không có buổi nào cần xử lý.');
    return;
  }

  const summaryItems: Array<{
    session: ReturnType<typeof sessionService.getSession> & {};
    playerCount: number;
    costPerPerson: number;
    paidCount: number;
    unpaidNames: string[];
  }> = [];

  for (const session of pendingSessions) {
    // Tự động finalize nếu còn open
    if (session.status === 'open') {
      const count = sessionService.getRegisteredCount(session.sessionId);
      if (count > 0) {
        sessionService.finalizeSession(session.sessionId);
        console.log(
          `[Scheduler] Đã tự finalize buổi #${session.sessionId} (${count} người).`
        );
      } else {
        console.log(
          `[Scheduler] Buổi #${session.sessionId} không có ai đăng ký, bỏ qua.`
        );
        continue;
      }
    }

    // Tính tiền nếu đã có total_cost
    const freshSession = sessionService.getSession(session.sessionId)!;

    if (!freshSession.totalCost || freshSession.totalCost <= 0) {
      // Nhắn admin nhập chi phí
      const emoji = sessionTypeEmoji(freshSession.sessionType);
      const dateStr = formatDate(freshSession.sessionDate);
      const warn =
        `⚠️ Buổi #${freshSession.sessionId} (${emoji} ${freshSession.sessionType.toUpperCase()} ${dateStr}) chưa có chi phí.\n` +
        `Dùng /setcost ${freshSession.sessionId} <số tiền> để nhập.`;

      for (const adminId of config.ADMIN_IDS) {
        try {
          await bot.api.sendMessage(adminId, warn);
        } catch {
          // Admin chưa start bot
        }
      }
      continue;
    }

    if (freshSession.status !== 'calculated') {
      const result = sessionService.calculateSessionCost(freshSession.sessionId);
      if (!result.ok) {
        console.error(
          `[Scheduler] Lỗi tính tiền buổi #${freshSession.sessionId}: ${result.reason}`
        );
        continue;
      }

      // Auto-deduct và nhắn riêng từng người
      const emoji = sessionTypeEmoji(freshSession.sessionType);
      const dateStr = formatDate(freshSession.sessionDate);
      const players = sessionService.getRegisteredPlayers(freshSession.sessionId, ['finalized']);
      const deductSummary: Array<{ name: string; amount: number; newBalance: number }> = [];
      for (const { user } of players) {
        const deduct = paymentService.deductAndConfirm(freshSession.sessionId, user.userId);
        if (!deduct.ok || deduct.amount! <= 0) continue;
        deductSummary.push({ name: user.fullName, amount: deduct.amount!, newBalance: deduct.newBalance! });
        try {
          await bot.api.sendMessage(
            user.userId,
            `${emoji} <b>${freshSession.sessionType.toUpperCase()} ${dateStr}</b>\n` +
            `💸 Đã trừ quỹ: <b>${vnd(deduct.amount!)}</b>\n` +
            `💰 Số dư còn lại: <b>${vnd(deduct.newBalance!)}</b>`,
            { parse_mode: 'HTML' }
          );
        } catch { /* user chưa start bot */ }
      }
      if (deductSummary.length > 0) {
        let adminMsg = `💸 <b>Trừ quỹ buổi #${freshSession.sessionId}</b> (${emoji} ${freshSession.sessionType.toUpperCase()} ${dateStr})\n─────────────────────\n`;
        for (const s of deductSummary) {
          adminMsg += `• ${s.name}: −${vnd(s.amount)} → còn <b>${vnd(s.newBalance)}</b>\n`;
        }
        for (const adminId of config.ADMIN_IDS) {
          try { await bot.api.sendMessage(adminId, adminMsg, { parse_mode: 'HTML' }); } catch {}
        }
      }
    }

    // Thu thập dữ liệu summary
    const calculated = sessionService.getSession(freshSession.sessionId)!;
    const players = sessionService.getRegisteredPlayers(
      freshSession.sessionId,
      ['finalized']
    );
    const sessionPayments = paymentService.getSessionPayments(
      freshSession.sessionId
    );
    const paidCount = sessionPayments.filter(
      (p) => p.status === 'confirmed'
    ).length;
    const unpaidPlayers = sessionPayments
      .filter((p) => p.status !== 'confirmed')
      .map((p) => p.fullName);

    summaryItems.push({
      session: calculated,
      playerCount: players.length,
      costPerPerson: calculated.costPerPerson ?? 0,
      paidCount,
      unpaidNames: unpaidPlayers,
    });
  }

  if (summaryItems.length === 0) return;

  // Post tổng kết lên group
  const summaryMsg = formatWeeklySummary(summaryItems);
  const targetChatId = config.GROUP_CHAT_ID;

  if (targetChatId) {
    try {
      await bot.api.sendMessage(targetChatId, summaryMsg, {
        parse_mode: 'HTML',
      });
    } catch (e) {
      console.error('[Scheduler] Không gửi được tổng kết lên group:', e);
    }
  }

  // Notify từng admin
  for (const adminId of config.ADMIN_IDS) {
    try {
      await bot.api.sendMessage(adminId, summaryMsg, { parse_mode: 'HTML' });
    } catch {
      // Admin chưa start bot
    }
  }

  console.log('[Scheduler] Tổng kết tuần hoàn tất.');
}

/** Gửi báo cáo số dư hàng tuần */
export async function runWeeklyBalanceReport(bot: Bot): Promise<void> {
  console.log('[Scheduler] Gửi báo cáo số dư tuần...');
  const balances = paymentService.getAllUserBalances();

  // Gửi cho từng user số dư của họ
  for (const u of balances) {
    try {
      await bot.api.sendMessage(
        u.userId,
        `💰 <b>Số dư quỹ của bạn:</b> <b>${vnd(u.balance)}</b>`,
        { parse_mode: 'HTML' }
      );
    } catch { /* user chưa start bot */ }
  }

  // Gửi cho admin danh sách tất cả
  let adminMsg = '💰 <b>SỐ DƯ QUỸ TUẦN NÀY</b>\n─────────────────────\n\n';
  for (const u of balances) {
    adminMsg += `• ${u.fullName}: <b>${vnd(u.balance)}</b>\n`;
  }
  for (const adminId of config.ADMIN_IDS) {
    try {
      await bot.api.sendMessage(adminId, adminMsg, { parse_mode: 'HTML' });
    } catch {}
  }
}


/** Khởi động scheduler */
export function setupScheduler(bot: Bot): void {
  // Thứ 6 lúc 20:00 giờ Việt Nam
  const task = cron.schedule(
    '0 20 * * 5',
    async () => {
      try {
        await runFridayJob(bot);
      } catch (e) {
        console.error('[Scheduler] Lỗi job thứ 6:', e);
      }
    },
    { timezone: config.TIMEZONE }
  );

  console.log('[Scheduler] Đã đặt lịch tổng kết thứ 6 lúc 20:00 giờ VN.');
  task.start();

  // Thứ 2 lúc 8:00 sáng — báo cáo số dư tuần
  cron.schedule('0 8 * * 1', async () => {
    try { await runWeeklyBalanceReport(bot); } catch (e) { console.error('[Scheduler] Lỗi balance report:', e); }
  }, { timezone: config.TIMEZONE });
  console.log('[Scheduler] Đã đặt lịch báo cáo số dư thứ 2 lúc 08:00 giờ VN.');


}
