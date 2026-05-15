import { Bot, InlineKeyboard } from 'grammy';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { users } from '../db/schema';
import { adminOnly } from '../utils/middleware';
import { config } from '../config';
import * as sessionService from '../services/sessionService';
import * as paymentService from '../services/paymentService';
import {
  formatSessionMessage,
  formatPaymentStatus,
  vnd,
  formatDate,
  sessionTypeEmoji,
  sessionTypeName,
} from '../utils/formatters';
import {
  sessionKeyboard,
  paymentStatusKeyboard,
} from '../keyboards/inline';
import { parseDate, parseSessionType, parseAmount } from '../utils/validators';

const PAGE_SIZE = 8;

export function buildUserListMsg(
  allUsers: { userId: number; fullName: string; username: string | null; isAdmin: number; isBanned: number }[],
  page: number = 0
): { text: string; keyboard: InlineKeyboard } {
  const totalPages = Math.ceil(allUsers.length / PAGE_SIZE);
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = allUsers.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  let text = `👥 <b>DANH SÁCH USERS (${allUsers.length})</b>`;
  if (totalPages > 1) text += ` — trang ${safePage + 1}/${totalPages}`;
  text += `\n\n`;

  const keyboard = new InlineKeyboard();
  slice.forEach((u) => {
    const adminBadge = u.isAdmin ? ' 🔑' : '';
    const bannedLabel = u.isBanned ? ' <b>[ĐÃ BAN ⛔]</b>' : '';
    const username = u.username ? ` @${u.username}` : '';
    text += `• <b>${u.fullName}</b>${username}${adminBadge}${bannedLabel}\n`;
    text += `  ID: <code>${u.userId}</code>\n`;
    if (u.isBanned) {
      keyboard.text(`✅ Unban: ${u.fullName}`, `unban_user:${u.userId}`).row();
    } else {
      keyboard.text(`⛔ Ban: ${u.fullName}`, `ban_user:${u.userId}`).row();
    }
  });

  // Nút phân trang
  if (totalPages > 1) {
    const prevBtn = safePage > 0 ? `◀️ Trước` : `·`;
    const nextBtn = safePage < totalPages - 1 ? `Tiếp ▶️` : `·`;
    keyboard.row()
      .text(prevBtn, safePage > 0 ? `listusers_page:${safePage - 1}` : `noop`)
      .text(nextBtn, safePage < totalPages - 1 ? `listusers_page:${safePage + 1}` : `noop`);
  }

  return { text, keyboard };
}

export function registerAdminHandlers(bot: Bot): void {
  // ─── /newsession <type> <date> [venue] ────────────────────────
  bot.command('newsession', adminOnly, async (ctx) => {
    const text = ctx.message?.text ?? '';
    const args = text.split(/\s+/).slice(1);

    const sessionType = parseSessionType(args[0] ?? '');
    const sessionDate = parseDate(args[1] ?? '');
    const venue = args.slice(2).join(' ') || null;

    if (!sessionType) {
      await ctx.reply(
        'Sai cú pháp. Ví dụ:\n/newsession cau 2026-03-26\n/newsession pick 2026-03-26 Sân ABC'
      );
      return;
    }
    if (!sessionDate) {
      await ctx.reply('Ngày không hợp lệ. Dùng định dạng YYYY-MM-DD.');
      return;
    }

    const maxSlots = sessionType === 'cau' ? config.MAX_CAU : config.MAX_PICK;

    // Xác định chat để post buổi
    const chatType = ctx.chat?.type;
    const isGroup = chatType === 'group' || chatType === 'supergroup';
    const targetChatId = isGroup
      ? ctx.chat!.id
      : (config.GROUP_CHAT_ID ?? ctx.chat!.id);

    // Tạo buổi trong DB
    const session = sessionService.createSession({
      sessionType,
      sessionDate,
      maxSlots,
      venue,
      createdBy: ctx.from!.id,
      chatId: targetChatId,
    });

    // Build message
    const msg = formatSessionMessage(session, [], 0);
    const kb = sessionKeyboard(session.sessionId, false);

    // Post lên group (hoặc chat hiện tại)
    const sent = await ctx.api.sendMessage(targetChatId, msg, {
      parse_mode: 'HTML',
      reply_markup: kb,
    });

    // Lưu message_id để sau này edit
    sessionService.updateSessionMessage(
      session.sessionId,
      sent.message_id,
      targetChatId
    );

    // Nếu admin gửi lệnh từ private thì xác nhận
    if (!isGroup) {
      const emoji = sessionTypeEmoji(sessionType);
      await ctx.reply(
        `✅ Đã tạo buổi #${session.sessionId} (${emoji} ${sessionType.toUpperCase()} ${formatDate(sessionDate)}) và đăng vào group.`
      );
    }
  });

  // ─── /finalize <session_id> ────────────────────────────────────
  bot.command('finalize', adminOnly, async (ctx) => {
    const args = (ctx.message?.text ?? '').split(/\s+/).slice(1);
    const sessionId = parseInt(args[0] ?? '');

    if (isNaN(sessionId)) {
      await ctx.reply('Dùng: /finalize <session_id>');
      return;
    }

    const result = sessionService.finalizeSession(sessionId);
    if (!result.ok) {
      await ctx.reply(`❌ ${result.reason}`);
      return;
    }

    const session = sessionService.getSession(sessionId)!;
    const players = sessionService.getRegisteredPlayers(sessionId, ['finalized']);
    const names = players.map((p) => p.user.fullName);

    // Post danh sách chính thức lên group
    const emoji = sessionTypeEmoji(session.sessionType);
    const typeName = sessionTypeName(session.sessionType);
    const dateStr = formatDate(session.sessionDate);

    let officialMsg = `🔒 <b>DANH SÁCH CHÍNH THỨC</b>\n`;
    officialMsg += `${emoji} ${typeName} - ${dateStr}\n`;
    officialMsg += `👥 ${result.count} người\n\n`;
    names.forEach((name, i) => {
      officialMsg += `${i + 1}. ${name}\n`;
    });
    officialMsg += `\nChờ admin nhập chi phí sau buổi.`;

    if (session.chatId) {
      await ctx.api.sendMessage(session.chatId, officialMsg, {
        parse_mode: 'HTML',
      });
    }

    // Edit tin nhắn gốc
    if (session.messageId && session.chatId) {
      const updatedMsg = formatSessionMessage(session, names, result.count!);
      try {
        await ctx.api.editMessageText(
          session.chatId,
          session.messageId,
          updatedMsg,
          { parse_mode: 'HTML' }
        );
      } catch {
        // Bỏ qua
      }
    }

    await ctx.reply(
      `✅ Đã chốt danh sách buổi #${sessionId}: ${result.count} người.`
    );
  });

  // ─── /addplayer <session_id> <user_id> ────────────────────────
  bot.command('addplayer', adminOnly, async (ctx) => {
    const args = (ctx.message?.text ?? '').split(/\s+/).slice(1);
    const sessionId = parseInt(args[0] ?? '');
    const userId = parseInt(args[1] ?? '');

    if (isNaN(sessionId) || isNaN(userId)) {
      await ctx.reply('Dùng: /addplayer <session_id> <user_id>');
      return;
    }

    const targetUser = db
      .select()
      .from(users)
      .where(eq(users.userId, userId))
      .get();
    if (!targetUser) {
      await ctx.reply(
        `❌ Không tìm thấy user ${userId}. Họ cần /start bot trước.`
      );
      return;
    }

    const result = sessionService.adminAddPlayer(sessionId, userId);
    if (!result.ok) {
      await ctx.reply(`❌ ${result.reason}`);
      return;
    }

    // Refresh tin nhắn group
    const session = sessionService.getSession(sessionId)!;
    const count = sessionService.getRegisteredCount(sessionId);
    const players = sessionService.getRegisteredPlayers(sessionId, [
      'registered',
      'finalized',
    ]);
    const names = players.map((p) => p.user.fullName);
    const updatedMsg = formatSessionMessage(session, names, count);

    if (session.messageId && session.chatId) {
      try {
        const kb =
          session.status === 'open'
            ? sessionKeyboard(sessionId, false)
            : undefined;
        await ctx.api.editMessageText(
          session.chatId,
          session.messageId,
          updatedMsg,
          { parse_mode: 'HTML', reply_markup: kb }
        );
      } catch {
        // Bỏ qua
      }
    }

    await ctx.reply(`✅ Đã thêm <b>${targetUser.fullName}</b> vào buổi #${sessionId}.`, {
      parse_mode: 'HTML',
    });
  });

  // ─── /removeplayer <session_id> <user_id> ─────────────────────
  bot.command('removeplayer', adminOnly, async (ctx) => {
    const args = (ctx.message?.text ?? '').split(/\s+/).slice(1);
    const sessionId = parseInt(args[0] ?? '');
    const userId = parseInt(args[1] ?? '');

    if (isNaN(sessionId) || isNaN(userId)) {
      await ctx.reply('Dùng: /removeplayer <session_id> <user_id>');
      return;
    }

    const targetUser = db
      .select()
      .from(users)
      .where(eq(users.userId, userId))
      .get();

    const result = sessionService.adminRemovePlayer(sessionId, userId);
    if (!result.ok) {
      await ctx.reply(`❌ ${result.reason}`);
      return;
    }

    // Refresh tin nhắn group
    const session = sessionService.getSession(sessionId)!;
    const count = sessionService.getRegisteredCount(sessionId);
    const players = sessionService.getRegisteredPlayers(sessionId, [
      'registered',
      'finalized',
    ]);
    const names = players.map((p) => p.user.fullName);
    const updatedMsg = formatSessionMessage(session, names, count);

    if (session.messageId && session.chatId) {
      try {
        const kb =
          session.status === 'open'
            ? sessionKeyboard(sessionId, false)
            : undefined;
        await ctx.api.editMessageText(
          session.chatId,
          session.messageId,
          updatedMsg,
          { parse_mode: 'HTML', reply_markup: kb }
        );
      } catch {
        // Bỏ qua
      }
    }

    const name = targetUser?.fullName ?? `User#${userId}`;
    await ctx.reply(`✅ Đã xóa <b>${name}</b> khỏi buổi #${sessionId}.`, {
      parse_mode: 'HTML',
    });
  });

  // ─── /setcost <session_id> <amount> ───────────────────────────
  bot.command('setcost', adminOnly, async (ctx) => {
    const args = (ctx.message?.text ?? '').split(/\s+/).slice(1);
    const sessionId = parseInt(args[0] ?? '');
    const amount = parseAmount(args[1] ?? '');

    if (isNaN(sessionId) || !amount) {
      await ctx.reply('Dùng: /setcost <session_id> <số tiền>\nVí dụ: /setcost 3 450000');
      return;
    }

    const result = sessionService.setSessionCost(sessionId, amount);
    if (!result.ok) {
      await ctx.reply(`❌ ${result.reason}`);
      return;
    }

    if (result.costPerPerson) {
      // Đã tính tiền luôn
      const session = sessionService.getSession(sessionId)!;
      const emoji = sessionTypeEmoji(session.sessionType);
      const dateStr = formatDate(session.sessionDate);

      let msg = `✅ Đã nhập chi phí và tính tiền cho buổi #${sessionId}\n`;
      msg += `${emoji} ${session.sessionType.toUpperCase()} ${dateStr}\n`;
      msg += `💰 Tổng: <b>${vnd(amount)}</b> | ${result.count} người\n`;
      msg += `👤 Mỗi người: <b>${vnd(result.costPerPerson)}</b>`;

      await ctx.reply(msg, { parse_mode: 'HTML' });

      // Post thông báo lên group
      if (session.chatId) {
        await ctx.api.sendMessage(session.chatId, msg, { parse_mode: 'HTML' });
      }
    } else {
      // Chỉ lưu, chưa tính (buổi chưa chốt)
      await ctx.reply(
        `✅ Đã lưu tổng chi phí ${vnd(amount)} cho buổi #${sessionId}.\n` +
          `Dùng /finalize ${sessionId} để chốt danh sách rồi bot sẽ tự tính.`
      );
    }
  });

  // ─── /calculate <session_id> ──────────────────────────────────
  bot.command('calculate', adminOnly, async (ctx) => {
    const args = (ctx.message?.text ?? '').split(/\s+/).slice(1);
    const sessionId = parseInt(args[0] ?? '');

    if (isNaN(sessionId)) {
      await ctx.reply('Dùng: /calculate <session_id>');
      return;
    }

    const result = sessionService.calculateSessionCost(sessionId);
    if (!result.ok) {
      await ctx.reply(`❌ ${result.reason}`);
      return;
    }

    const session = sessionService.getSession(sessionId)!;
    const emoji = sessionTypeEmoji(session.sessionType);
    const dateStr = formatDate(session.sessionDate);

    let msg = `✅ Đã tính tiền cho buổi #${sessionId}\n`;
    msg += `${emoji} ${session.sessionType.toUpperCase()} ${dateStr}\n`;
    msg += `💰 Tổng: <b>${vnd(session.totalCost!)}</b> | ${result.count} người\n`;
    msg += `👤 Mỗi người: <b>${vnd(result.costPerPerson!)}</b>`;

    await ctx.reply(msg, { parse_mode: 'HTML' });

    if (session.chatId) {
      await ctx.api.sendMessage(session.chatId, msg, { parse_mode: 'HTML' });
    }
  });

  // ─── /paymentstatus <session_id> ──────────────────────────────
  bot.command('paymentstatus', adminOnly, async (ctx) => {
    const args = (ctx.message?.text ?? '').split(/\s+/).slice(1);
    const sessionId = parseInt(args[0] ?? '');

    if (isNaN(sessionId)) {
      await ctx.reply('Dùng: /paymentstatus <session_id>');
      return;
    }

    const session = sessionService.getSession(sessionId);
    if (!session) {
      await ctx.reply('❌ Buổi không tồn tại.');
      return;
    }
    if (session.status !== 'calculated') {
      await ctx.reply('❌ Buổi chưa được tính tiền.');
      return;
    }

    const allPayments = paymentService.getSessionPayments(sessionId);
    const buyerName = session.shuttleBuyerId
      ? db.select().from(users).where(eq(users.userId, session.shuttleBuyerId)).get()?.fullName
      : undefined;
    const msg = formatPaymentStatus(session, allPayments, buyerName);
    const transferred = paymentService.getTransferredPayments(sessionId);
    const kb = paymentStatusKeyboard(transferred);

    await ctx.reply(msg, {
      parse_mode: 'HTML',
      reply_markup: kb.inline_keyboard.length > 0 ? kb : undefined,
    });
  });

  // ─── /confirmpayment <session_id> <user_id> ───────────────────
  bot.command('confirmpayment', adminOnly, async (ctx) => {
    const args = (ctx.message?.text ?? '').split(/\s+/).slice(1);
    const sessionId = parseInt(args[0] ?? '');
    const userId = parseInt(args[1] ?? '');

    if (isNaN(sessionId) || isNaN(userId)) {
      await ctx.reply('Dùng: /confirmpayment <session_id> <user_id>');
      return;
    }

    const result = paymentService.confirmPayment(
      sessionId,
      userId,
      ctx.from!.id
    );
    if (!result.ok) {
      await ctx.reply(`❌ ${result.reason}`);
      return;
    }

    const targetUser = db
      .select()
      .from(users)
      .where(eq(users.userId, userId))
      .get();
    await ctx.reply(
      `✅ Đã xác nhận thanh toán ${vnd(result.amount!)} của <b>${targetUser?.fullName ?? `User#${userId}`}</b>.`,
      { parse_mode: 'HTML' }
    );

    // Notify user
    const session = sessionService.getSession(sessionId);
    if (session) {
      const emoji = sessionTypeEmoji(session.sessionType);
      const dateStr = formatDate(session.sessionDate);
      try {
        await bot.api.sendMessage(
          userId,
          `✅ Admin đã xác nhận nhận được <b>${vnd(result.amount!)}</b> của bạn cho buổi ${emoji} ${session.sessionType.toUpperCase()} ${dateStr}. Cảm ơn!`,
          { parse_mode: 'HTML' }
        );
      } catch {
        // User chưa start bot
      }
    }
  });

  // ─── /friday (trigger thủ công) ───────────────────────────────
  bot.command('friday', adminOnly, async (ctx) => {
    await ctx.reply('⏳ Đang chạy tổng kết tuần...');
    const { runFridayJob } = await import('../services/schedulerService');
    await runFridayJob(bot);
    await ctx.reply('✅ Tổng kết tuần đã chạy xong.');
  });

  // ─── /balancereport (trigger thủ công) ────────────────────────
  bot.command('balancereport', adminOnly, async (ctx) => {
    await ctx.reply('⏳ Đang gửi báo cáo số dư...');
    const { runWeeklyBalanceReport } = await import('../services/schedulerService');
    await runWeeklyBalanceReport(bot);
    await ctx.reply('✅ Đã gửi báo cáo số dư.');
  });

  // ─── /topup <user_id> <số tiền> ───────────────────────────────
  bot.command('topup', adminOnly, async (ctx) => {
    const args = (ctx.message?.text ?? '').split(/\s+/).slice(1);
    const userId = parseInt(args[0] ?? '');
    const amount = parseAmount(args[1] ?? '');
    if (isNaN(userId) || !amount) {
      await ctx.reply('Dùng: /topup <user_id> <số tiền>\nVí dụ: /topup 123456 500000');
      return;
    }
    const targetUser = db.select().from(users).where(eq(users.userId, userId)).get();
    if (!targetUser) { await ctx.reply('❌ User không tồn tại.'); return; }
    paymentService.topUpUser(userId, amount);
    const newBal = db.select().from(users).where(eq(users.userId, userId)).get()?.balance ?? 0;
    await ctx.reply(
      `✅ Nạp <b>${vnd(amount)}</b> cho <b>${targetUser.fullName}</b>.\nSố dư: <b>${vnd(newBal)}</b>`,
      { parse_mode: 'HTML' }
    );
    try {
      await bot.api.sendMessage(userId, `💰 Admin đã nạp <b>${vnd(amount)}</b> vào quỹ của bạn.\nSố dư hiện tại: <b>${vnd(newBal)}</b>`, { parse_mode: 'HTML' });
    } catch {}
  });

  // ─── /makeadmin <user_id> ─────────────────────────────────────
  bot.command('makeadmin', adminOnly, async (ctx) => {
    const args = (ctx.message?.text ?? '').split(/\s+/).slice(1);
    const userId = parseInt(args[0] ?? '');

    if (isNaN(userId)) {
      await ctx.reply('Dùng: /makeadmin <user_id>');
      return;
    }

    const targetUser = db
      .select()
      .from(users)
      .where(eq(users.userId, userId))
      .get();
    if (!targetUser) {
      await ctx.reply('❌ User không tồn tại. Họ cần /start bot trước.');
      return;
    }

    db.update(users)
      .set({ isAdmin: 1 })
      .where(eq(users.userId, userId))
      .run();

    await ctx.reply(
      `✅ Đã cấp quyền admin cho <b>${targetUser.fullName}</b>.`,
      { parse_mode: 'HTML' }
    );
  });

  // ─── /createtestusers ─────────────────────────────────────────
  bot.command('createtestusers', adminOnly, async (ctx) => {
    const testUsers = [
      { userId: 1000001, fullName: 'Nguyễn Văn An', username: null },
      { userId: 1000002, fullName: 'Trần Thị Bình', username: null },
      { userId: 1000003, fullName: 'Lê Văn Cường', username: null },
      { userId: 1000004, fullName: 'Phạm Thị Dung', username: null },
      { userId: 1000005, fullName: 'Hoàng Văn Em', username: null },
      { userId: 1000006, fullName: 'Vũ Thị Phương', username: null },
      { userId: 1000007, fullName: 'Đỗ Văn Giang', username: null },
      { userId: 1000008, fullName: 'Ngô Thị Hoa', username: null },
      { userId: 1000009, fullName: 'Bùi Văn Khánh', username: null },
      { userId: 1000010, fullName: 'Đinh Thị Lan', username: null },
    ];

    for (const u of testUsers) {
      db.insert(users)
        .values({ userId: u.userId, fullName: u.fullName, username: u.username })
        .onConflictDoUpdate({ target: users.userId, set: { fullName: u.fullName } })
        .run();
    }

    let msg = `✅ Đã tạo <b>${testUsers.length} user test</b>:\n\n`;
    testUsers.forEach((u) => {
      msg += `• ${u.fullName} — ID: <code>${u.userId}</code>\n`;
    });
    msg += `\nDùng /addplayer &lt;session_id&gt; &lt;user_id&gt; để thêm vào buổi.`;
    await ctx.reply(msg, { parse_mode: 'HTML' });
  });

  // ─── /listusers ───────────────────────────────────────────────
  bot.command('listusers', adminOnly, async (ctx) => {
    const allUsers = db.select().from(users).all();

    if (allUsers.length === 0) {
      await ctx.reply('Chưa có user nào.');
      return;
    }

    const { text, keyboard } = buildUserListMsg(allUsers, 0);
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: keyboard });
  });

  // ─── /ban <user_id> (lệnh văn bản, nút inline xử lý qua callback) ────────
  bot.command('ban', adminOnly, async (ctx) => {
    const args = (ctx.message?.text ?? '').split(/\s+/).slice(1);
    const userId = parseInt(args[0] ?? '');

    if (isNaN(userId)) {
      await ctx.reply('Dùng: /ban <user_id>\nVí dụ: /ban 123456789');
      return;
    }

    if (userId === ctx.from!.id) {
      await ctx.reply('❌ Không thể tự ban chính mình.');
      return;
    }

    const targetUser = db.select().from(users).where(eq(users.userId, userId)).get();
    if (!targetUser) {
      await ctx.reply(`❌ Không tìm thấy user ID <code>${userId}</code>.`, { parse_mode: 'HTML' });
      return;
    }
    if (targetUser.isBanned) {
      await ctx.reply(`⚠️ User <b>${targetUser.fullName}</b> đã bị ban rồi.`, { parse_mode: 'HTML' });
      return;
    }

    db.update(users).set({ isBanned: 1 }).where(eq(users.userId, userId)).run();

    await ctx.reply(
      `⛔ Đã ban <b>${targetUser.fullName}</b> (ID: <code>${userId}</code>).\nUser này không thể dùng bot nữa.`,
      { parse_mode: 'HTML' }
    );
  });

  // ─── /unban <user_id> ─────────────────────────────────────────
  bot.command('unban', adminOnly, async (ctx) => {
    const args = (ctx.message?.text ?? '').split(/\s+/).slice(1);
    const userId = parseInt(args[0] ?? '');

    if (isNaN(userId)) {
      await ctx.reply('Dùng: /unban <user_id>\nVí dụ: /unban 123456789');
      return;
    }

    const targetUser = db.select().from(users).where(eq(users.userId, userId)).get();
    if (!targetUser) {
      await ctx.reply(`❌ Không tìm thấy user ID <code>${userId}</code>.`, { parse_mode: 'HTML' });
      return;
    }
    if (!targetUser.isBanned) {
      await ctx.reply(`⚠️ User <b>${targetUser.fullName}</b> không bị ban.`, { parse_mode: 'HTML' });
      return;
    }

    db.update(users).set({ isBanned: 0 }).where(eq(users.userId, userId)).run();

    await ctx.reply(
      `✅ Đã unban <b>${targetUser.fullName}</b> (ID: <code>${userId}</code>).\nUser này có thể dùng bot lại.`,
      { parse_mode: 'HTML' }
    );
  });
}
