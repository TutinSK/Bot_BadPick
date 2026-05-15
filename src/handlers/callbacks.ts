import { Bot, InlineKeyboard, Keyboard } from 'grammy';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { users } from '../db/schema';
import { config } from '../config';
import * as sessionService from '../services/sessionService';
import * as paymentService from '../services/paymentService';
import * as conv from '../services/conversationService';
import {
  formatSessionMessage,
  formatPlayerListPopup,
  formatPaymentStatus,
  vnd,
  formatDate,
  sessionTypeEmoji,
  sessionTypeName,
} from '../utils/formatters';
import { paymentStatusKeyboard } from '../keyboards/inline';
import { buildUserListMsg } from './admin';
import { adminKeyboard } from '../keyboards/reply';

/** Upsert user khi họ tương tác qua callback (có thể chưa /start) */
function ensureUser(tgUser: {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
}): boolean {
  const fullName = [tgUser.first_name, tgUser.last_name]
    .filter(Boolean)
    .join(' ');
  db.insert(users)
    .values({
      userId: tgUser.id,
      username: tgUser.username ?? null,
      fullName,
      isAdmin: config.ADMIN_IDS.includes(tgUser.id) ? 1 : 0,
    })
    .onConflictDoUpdate({
      target: users.userId,
      set: { username: tgUser.username ?? null, fullName },
    })
    .run();
  // Trả về false nếu user bị ban (không cho tương tác)
  const saved = db.select().from(users).where(eq(users.userId, tgUser.id)).get();
  return !saved?.isBanned;
}

/** Edit tin nhắn buổi trong group để cập nhật số lượng */
async function refreshSessionMessage(
  bot: Bot,
  sessionId: number
): Promise<void> {
  const session = sessionService.getSession(sessionId);
  if (!session || !session.messageId || !session.chatId) return;

  const count = sessionService.getRegisteredCount(sessionId);
  const players = sessionService.getRegisteredPlayers(sessionId, [
    'registered',
    'finalized',
  ]);
  const names = players.map((p) => p.user.fullName + (p.reg.guestCount ? ` +${p.reg.guestCount}` : ''));
  const newText = formatSessionMessage(session, names, count);

  try {
    await bot.api.editMessageText(
      session.chatId,
      session.messageId,
      newText,
      { parse_mode: 'HTML' }
    );
  } catch (err: any) {
    const code = err?.error_code;
    // 400 "message is not modified" → bỏ qua (nội dung không đổi)
    if (code !== 400) {
      console.error(`[refresh #${sessionId}] chatId=${session.chatId} msgId=${session.messageId} →`, err?.description ?? err);
    }
  }
}

function buildRemovePlayerPanel(sessionId: number): {
  text: string;
  keyboard: InlineKeyboard;
  hasPlayers: boolean;
} {
  const session = sessionService.getSession(sessionId);
  if (!session) {
    return {
      text: '❌ Buổi không tồn tại.',
      keyboard: new InlineKeyboard().text('❌ Đóng', 'cancel_flow'),
      hasPlayers: false,
    };
  }

  const players = sessionService.getRegisteredPlayers(sessionId, ['registered', 'finalized']);
  const count = sessionService.getRegisteredCount(sessionId);
  const emoji = sessionTypeEmoji(session.sessionType);
  const dateStr = formatDate(session.sessionDate);

  let text = `➖ <b>XÓA NGƯỜI KHỎI BUỔI #${sessionId}</b>\n`;
  text += `${emoji} ${session.sessionType.toUpperCase()} ${dateStr} | ${count} suất\n\n`;

  const keyboard = new InlineKeyboard();
  if (players.length === 0) {
    text += 'Hiện chưa có ai đăng ký.';
    keyboard.text('❌ Đóng', 'cancel_flow');
    return { text, keyboard, hasPlayers: false };
  }

  text += 'Chọn người cần xóa:';
  players.forEach((p) => {
    const guest = p.reg.guestCount ? ` (+${p.reg.guestCount} khách)` : '';
    const label = `${p.user.fullName}${guest}`;
    const btn = label.length > 48 ? `${label.slice(0, 45)}...` : label;
    keyboard.text(`➖ ${btn}`, `remove_player:${sessionId}:${p.user.userId}`).row();
  });
  keyboard.text('❌ Đóng', 'cancel_flow');

  return { text, keyboard, hasPlayers: true };
}

export function registerCallbackHandlers(bot: Bot): void {
  // ─── Đăng ký buổi ─────────────────────────────────────────────
  bot.callbackQuery(/^reg:(\d+)$/, async (ctx) => {
    const sessionId = parseInt(ctx.match[1]);
    const tgUser = ctx.from;
    if (!tgUser) return ctx.answerCallbackQuery();

    ensureUser(tgUser);

    // Kiểm tra banned sau khi ensureUser
    const regUser = db.select().from(users).where(eq(users.userId, tgUser.id)).get();
    if (regUser?.isBanned) {
      return ctx.answerCallbackQuery({ text: '⛔ Tài khoản của bạn đã bị chặn.', show_alert: true });
    }

    const result = sessionService.registerUser(sessionId, tgUser.id);

    if (!result.ok) {
      const maxSlots = sessionService.getSession(sessionId)?.maxSlots ?? '?';
      const msgs: Record<string, string> = {
        already_registered: 'Bạn đã đăng ký buổi này rồi!',
        finalized: 'Danh sách đã được chốt. Liên hệ admin để được thêm vào.',
        full: `Buổi đã đủ ${maxSlots} người. Liên hệ admin nếu muốn được thêm vào.`,
      };
      await ctx.answerCallbackQuery({
        text: msgs[result.reason] ?? 'Không thể đăng ký.',
        show_alert: true,
      });
      return;
    }

    await ctx.answerCallbackQuery({
      text: `✅ Đăng ký thành công! Bạn là người thứ #${result.voteOrder}.`,
      show_alert: true,
    });

    await refreshSessionMessage(bot, sessionId);
  });

  // ─── Click Hủy → hủy luôn (không cần xác nhận) ─────────────
  bot.callbackQuery(/^cancel:(\d+)$/, async (ctx) => {
    const sessionId = parseInt(ctx.match[1]);
    const tgUser = ctx.from;
    if (!tgUser) return ctx.answerCallbackQuery();

    const session = sessionService.getSession(sessionId);
    if (session?.status !== 'open') {
      await ctx.answerCallbackQuery({
        text: 'Danh sách đã chốt, không thể hủy. Liên hệ admin.',
        show_alert: true,
      });
      return;
    }

    const ok = sessionService.cancelRegistration(sessionId, tgUser.id);
    if (!ok) {
      await ctx.answerCallbackQuery({
        text: 'Bạn chưa đăng ký buổi này.',
        show_alert: true,
      });
      return;
    }

    await ctx.answerCallbackQuery({ text: '✅ Đã hủy đăng ký.', show_alert: true });
    await refreshSessionMessage(bot, sessionId);
  });

  // ─── (confirmcancel/abortcancel đã bỏ — hủy trực tiếp) ───────
  bot.callbackQuery(/^abortcancel:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery({ text: 'Đã giữ lại đăng ký.' });
    try {
      await ctx.deleteMessage();
    } catch {
      // Bỏ qua
    }
  });

  // ─── Đăng ký + khách ─────────────────────────────────────────
  bot.callbackQuery(/^reg_multi:(\d+)$/, async (ctx) => {
    const sessionId = parseInt(ctx.match[1]);
    const tgUser = ctx.from;
    if (!tgUser) return ctx.answerCallbackQuery();

    ensureUser(tgUser);

    // Kiểm tra banned sau khi ensureUser
    const multiUser = db.select().from(users).where(eq(users.userId, tgUser.id)).get();
    if (multiUser?.isBanned) {
      return ctx.answerCallbackQuery({ text: '⛔ Tài khoản của bạn đã bị chặn.', show_alert: true });
    }

    const session = sessionService.getSession(sessionId);
    if (!session || session.status !== 'open') {
      return ctx.answerCallbackQuery({ text: 'Buổi đã chốt hoặc không tồn tại.', show_alert: true });
    }
    if (sessionService.isUserRegistered(sessionId, tgUser.id)) {
      return ctx.answerCallbackQuery({ text: 'Bạn đã đăng ký buổi này rồi!', show_alert: true });
    }

    const currentHeadcount = sessionService.getRegisteredCount(sessionId);
    const maxGuests = Math.max(0, session.maxSlots - currentHeadcount - 1);

    if (maxGuests <= 0) {
      return ctx.answerCallbackQuery({
        text: `Không còn chỗ trống để dẫn thêm bạn (tối đa ${session.maxSlots} người).`,
        show_alert: true,
      });
    }

    conv.setState(tgUser.id, { step: 'register_guests', sessionId, maxGuests });
    await ctx.answerCallbackQuery();

    const prompt =
      `👥 Bạn đi cùng bao nhiêu người?\n` +
      `(Còn <b>${maxGuests}</b> chỗ, nhập số từ 1–${maxGuests})\n` +
      `Gõ /cancel để hủy.`;

    if (ctx.chat?.type !== 'private') {
      try { await bot.api.sendMessage(tgUser.id, prompt, { parse_mode: 'HTML' }); } catch {}
    } else {
      await ctx.reply(prompt, { parse_mode: 'HTML' });
    }
  });

  // ─── Xem danh sách ────────────────────────────────────────────
  bot.callbackQuery(/^view:(\d+)$/, async (ctx) => {
    const sessionId = parseInt(ctx.match[1]);
    const session = sessionService.getSession(sessionId);
    if (!session) {
      return ctx.answerCallbackQuery({ text: 'Buổi không tồn tại.' });
    }

    const count = sessionService.getRegisteredCount(sessionId);
    const players = sessionService.getRegisteredPlayers(sessionId, [
      'registered',
      'finalized',
    ]);
    const names = players.map((p) => p.user.fullName + (p.reg.guestCount ? ` +${p.reg.guestCount}` : ''));
    const text = formatPlayerListPopup(session, names, count);

    await ctx.answerCallbackQuery({ text, show_alert: true });
  });

  // ─── User báo đã chuyển khoản → trừ quỹ tự động ──────────────
  bot.callbackQuery(/^reportpaid:(\d+)$/, async (ctx) => {
    const sessionId = parseInt(ctx.match[1]);
    const tgUser = ctx.from;
    if (!tgUser) return ctx.answerCallbackQuery();

    const result = paymentService.deductAndConfirm(sessionId, tgUser.id);

    if (!result.ok) {
      await ctx.answerCallbackQuery({ text: result.reason ?? 'Lỗi.', show_alert: true });
      return;
    }

    const session = sessionService.getSession(sessionId);
    const dateStr = session ? formatDate(session.sessionDate) : '';
    const typeStr = session ? session.sessionType.toUpperCase() : '';

    await ctx.answerCallbackQuery({
      text: `✅ Đã trừ ${vnd(result.amount!)}. Số dư còn: ${vnd(result.newBalance!)}`,
      show_alert: true,
    });

    if (ctx.chat?.type === 'private') {
      try { await ctx.deleteMessage(); } catch { /* bỏ qua */ }
    }

    // Notify admins (informational only, no confirm button needed)
    const user = db.select().from(users).where(eq(users.userId, tgUser.id)).get();
    if (session) {
      const notif = `💸 <b>${user?.fullName ?? tgUser.first_name}</b> báo CK <b>${vnd(result.amount!)}</b> — ${typeStr} ${dateStr}\nSố dư còn lại: <b>${vnd(result.newBalance!)}</b>`;
      for (const adminId of config.ADMIN_IDS) {
        try { await bot.api.sendMessage(adminId, notif, { parse_mode: 'HTML' }); } catch { /* bỏ qua */ }
      }
    }

    // Notify user with updated balance in private
    try {
      await bot.api.sendMessage(
        tgUser.id,
        `✅ Đã trừ <b>${vnd(result.amount!)}</b> cho buổi ${typeStr} ${dateStr}\n💰 Số dư còn lại: <b>${vnd(result.newBalance!)}</b>`,
        { parse_mode: 'HTML' }
      );
    } catch { /* bỏ qua */ }
  });

  // ─── Hủy chọn buổi CK ─────────────────────────────────────────
  bot.callbackQuery('cancelpaid', async (ctx) => {
    await ctx.answerCallbackQuery({ text: 'Đã hủy.' });
    try {
      await ctx.deleteMessage();
    } catch {
      // Bỏ qua
    }
  });

  // ─── Chọn loại buổi (từ nút "➕ Tạo buổi") ──────────────────
  bot.callbackQuery(/^newses_type:(cau|pick)$/, async (ctx) => {
    const sessionType = ctx.match[1] as 'cau' | 'pick';
    const userId = ctx.from.id;
    const user = db.select().from(users).where(eq(users.userId, userId)).get();
    if (!user?.isAdmin) {
      return ctx.answerCallbackQuery({ text: '⛔ Không có quyền.', show_alert: true });
    }
    conv.setState(userId, { step: 'new_session_date', sessionType });
    await ctx.answerCallbackQuery();
    try { await ctx.deleteMessage(); } catch { /* bỏ qua */ }
    const label = sessionType === 'cau' ? '🏸 Cầu lông' : '🏓 Pickleball';
    const suggestedDate = nextWeekday(sessionType === 'cau' ? 4 : 6); // T5=4, T7=6
    const dateKb = new Keyboard().text(suggestedDate).resized().oneTime();
    await ctx.reply(
      `${label} đã chọn.\n\n📅 Chọn ngày gợi ý hoặc nhập ngày khác (DD/MM/YYYY):\nGõ /cancel để hủy.`,
      { parse_mode: 'HTML', reply_markup: dateKb }
    );
  });

  // ─── Chọn buổi để finalize ───────────────────────────────────
  bot.callbackQuery(/^finalize_select:(\d+)$/, async (ctx) => {
    const sessionId = parseInt(ctx.match[1]);
    const userId = ctx.from.id;
    const user = db.select().from(users).where(eq(users.userId, userId)).get();
    if (!user?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });

    const result = sessionService.finalizeSession(sessionId);
    if (!result.ok) {
      await ctx.answerCallbackQuery({ text: `❌ ${result.reason}`, show_alert: true });
      return;
    }

    const session = sessionService.getSession(sessionId)!;
    const players = sessionService.getRegisteredPlayers(sessionId, ['finalized']);
    const emoji = sessionTypeEmoji(session.sessionType);
    const dateStr = formatDate(session.sessionDate);

    let officialMsg = `🔒 <b>DANH SÁCH CHÍNH THỨC</b>\n${emoji} ${sessionTypeName(session.sessionType)} - ${dateStr}\n👥 ${result.count} người\n\n`;
    players.forEach((p, i) => {
      const guest = p.reg.guestCount ? ` <i>(+${p.reg.guestCount} khách)</i>` : '';
      officialMsg += `${i + 1}. ${p.user.fullName}${guest}\n`;
    });
    officialMsg += `\nChờ admin nhập chi phí sau buổi.`;

    if (session.chatId) {
      await bot.api.sendMessage(session.chatId, officialMsg, { parse_mode: 'HTML' });
      if (session.messageId) {
        const displayNames = players.map((p) => p.user.fullName + (p.reg.guestCount ? ` +${p.reg.guestCount}` : ''));
        const updatedMsg = formatSessionMessage(session, displayNames, result.count!);
        try { await bot.api.editMessageText(session.chatId, session.messageId, updatedMsg, { parse_mode: 'HTML' }); } catch { /* bỏ qua */ }
      }
    }

    await ctx.answerCallbackQuery({ text: `✅ Đã chốt ${result.count} người.`, show_alert: true });
    try { await ctx.deleteMessage(); } catch { /* bỏ qua */ }
    await ctx.reply(`✅ Đã chốt danh sách buổi #${sessionId}: ${result.count} người.`, { reply_markup: adminKeyboard });
  });

  // ─── Chọn buổi để nhập chi phí ──────────────────────────────
  bot.callbackQuery(/^cost_select:(\d+)$/, async (ctx) => {
    const sessionId = parseInt(ctx.match[1]);
    const userId = ctx.from.id;
    const user = db.select().from(users).where(eq(users.userId, userId)).get();
    if (!user?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });

    const session = sessionService.getSession(sessionId);
    if (!session) return ctx.answerCallbackQuery({ text: 'Buổi không tồn tại.', show_alert: true });

    conv.setState(userId, { step: 'set_cost_amount', sessionId });
    await ctx.answerCallbackQuery();
    try { await ctx.deleteMessage(); } catch { /* bỏ qua */ }

    const emoji = sessionTypeEmoji(session.sessionType);
    const dateStr = formatDate(session.sessionDate);
    const count = sessionService.getRegisteredCount(sessionId);
    await ctx.reply(
      `${emoji} <b>${session.sessionType.toUpperCase()} ${dateStr}</b> — ${count} người\n\nNhập tổng chi phí (VND):\nVí dụ: <code>450000</code>\n\nGõ /cancel để hủy.`,
      { parse_mode: 'HTML' }
    );
  });

  // ─── Chọn buổi xem tình trạng CK ────────────────────────────
  bot.callbackQuery(/^paystatus_select:(\d+)$/, async (ctx) => {
    const sessionId = parseInt(ctx.match[1]);
    const userId = ctx.from.id;
    const user = db.select().from(users).where(eq(users.userId, userId)).get();
    if (!user?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });

    const session = sessionService.getSession(sessionId);
    if (!session) return ctx.answerCallbackQuery({ text: 'Buổi không tồn tại.', show_alert: true });

    const allPayments = paymentService.getSessionPayments(sessionId);
    const buyerName = session.shuttleBuyerId
      ? db.select().from(users).where(eq(users.userId, session.shuttleBuyerId)).get()?.fullName
      : undefined;
    const msg = formatPaymentStatus(session, allPayments, buyerName);
    const transferred = paymentService.getTransferredPayments(sessionId);
    const kb = paymentStatusKeyboard(transferred);

    await ctx.answerCallbackQuery();
    try { await ctx.deleteMessage(); } catch { /* bỏ qua */ }
    await ctx.reply(msg, {
      parse_mode: 'HTML',
      reply_markup: kb.inline_keyboard.length > 0 ? kb : undefined,
    });
  });

  // ─── Hủy flow ─────────────────────────────────────────────────
  bot.callbackQuery('cancel_flow', async (ctx) => {
    conv.clearState(ctx.from.id);
    await ctx.answerCallbackQuery({ text: 'Đã hủy.' });
    try { await ctx.deleteMessage(); } catch { /* bỏ qua */ }
  });

  // ─── Admin xác nhận thanh toán — graceful fallback (đã tự động xác nhận) ──
  bot.callbackQuery(/^confirmpay:(\d+):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery({
      text: 'Đã tự động xác nhận khi user báo CK.',
      show_alert: true,
    });
  });

  // ─── Chọn đối tượng nạp quỹ ──────────────────────────────────
  bot.callbackQuery(/^topup_target:(.+)$/, async (ctx) => {
    const target = ctx.match[1];
    const userId = ctx.from.id;
    const user = db.select().from(users).where(eq(users.userId, userId)).get();
    if (!user?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });

    const targetVal: 'all' | number = target === 'all' ? 'all' : parseInt(target);
    conv.setState(userId, { step: 'topup_amount', target: targetVal });
    await ctx.answerCallbackQuery();
    try { await ctx.deleteMessage(); } catch {}

    const label = target === 'all'
      ? 'tất cả mọi người'
      : (db.select().from(users).where(eq(users.userId, parseInt(target))).get()?.fullName ?? `User#${target}`);
    await ctx.reply(
      `Nhập số tiền nạp cho <b>${label}</b> (VND):\nVí dụ: <code>500000</code>\n\nGõ /cancel để hủy.`,
      { parse_mode: 'HTML' }
    );
  });

  // ─── Chọn người nhận tin nhắn thủ công ──────────────────────
  bot.callbackQuery(/^broadcast_target:(.+)$/, async (ctx) => {
    const target = ctx.match[1];
    const userId = ctx.from.id;
    const user = db.select().from(users).where(eq(users.userId, userId)).get();
    if (!user?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });

    const targetVal: 'all' | number = target === 'all' ? 'all' : parseInt(target);
    const label = target === 'all'
      ? 'tất cả mọi người'
      : (db.select().from(users).where(eq(users.userId, parseInt(target))).get()?.fullName ?? `User#${target}`);

    conv.setState(userId, { step: 'broadcast_message', target: targetVal });
    await ctx.answerCallbackQuery();
    try { await ctx.deleteMessage(); } catch {}
    await ctx.reply(
      `Nhập nội dung tin nhắn gửi đến <b>${label}</b>:\n\n<i>Hỗ trợ HTML: &lt;b&gt;, &lt;i&gt;, &lt;code&gt;</i>\nGõ /cancel để hủy.`,
      { parse_mode: 'HTML' }
    );
  });

  // ─── Chọn user để trừ tiền thủ công ─────────────────────────
  bot.callbackQuery(/^deduct_target:(\d+)$/, async (ctx) => {
    const targetId = parseInt(ctx.match[1]);
    const userId = ctx.from.id;
    const user = db.select().from(users).where(eq(users.userId, userId)).get();
    if (!user?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });

    const targetUser = db.select().from(users).where(eq(users.userId, targetId)).get();
    conv.setState(userId, { step: 'deduct_amount', target: targetId });
    await ctx.answerCallbackQuery();
    try { await ctx.deleteMessage(); } catch {}
    await ctx.reply(
      `Nhập số tiền cần trừ của <b>${targetUser?.fullName ?? `User#${targetId}`}</b> (VND):\nVí dụ: <code>50000</code>\n\nGõ /cancel để hủy.`,
      { parse_mode: 'HTML' }
    );
  });

  // ─── Reset quỹ tất cả về 0 ───────────────────────────────────
  bot.callbackQuery('reset_balance_confirm', async (ctx) => {
    const user = db.select().from(users).where(eq(users.userId, ctx.from.id)).get();
    if (!user?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });
    await ctx.answerCallbackQuery();
    try { await ctx.deleteMessage(); } catch {}
    await ctx.reply(
      '⚠️ Xác nhận reset quỹ tất cả mọi người về <b>0đ</b>?',
      {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard()
          .text('✅ Xác nhận', 'reset_balance')
          .text('❌ Hủy', 'cancel_flow'),
      }
    );
  });

  bot.callbackQuery('reset_balance', async (ctx) => {
    const user = db.select().from(users).where(eq(users.userId, ctx.from.id)).get();
    if (!user?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });
    const count = paymentService.resetAllBalancesTo(0);
    await ctx.answerCallbackQuery({ text: `✅ Đã reset ${count} người về 0đ.`, show_alert: true });
    try { await ctx.deleteMessage(); } catch {}
    await ctx.reply(`✅ Đã reset quỹ <b>${count} người</b> về <b>0đ</b>.`, { parse_mode: 'HTML', reply_markup: adminKeyboard });
  });

  // ─── Phân trang danh sách users ───────────────────────────────
  bot.callbackQuery(/^listusers_page:(\d+)$/, async (ctx) => {
    const page = parseInt(ctx.match[1]);
    const admin = db.select().from(users).where(eq(users.userId, ctx.from.id)).get();
    if (!admin?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });
    await ctx.answerCallbackQuery();
    const allUsers = db.select().from(users).all();
    const { text, keyboard } = buildUserListMsg(allUsers, page);
    try { await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard }); } catch { /* bỏ qua */ }
  });

  bot.callbackQuery('noop', async (ctx) => { await ctx.answerCallbackQuery(); });

  // ─── Ban user ─────────────────────────────────────────────────
  bot.callbackQuery(/^ban_user:(\d+)$/, async (ctx) => {
    const targetId = parseInt(ctx.match[1]);
    const admin = db.select().from(users).where(eq(users.userId, ctx.from.id)).get();
    if (!admin?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });
    if (targetId === ctx.from.id) return ctx.answerCallbackQuery({ text: '⛔ Không thể tự ban chính mình.', show_alert: true });

    const target = db.select().from(users).where(eq(users.userId, targetId)).get();
    if (!target) return ctx.answerCallbackQuery({ text: 'User không tồn tại.', show_alert: true });

    db.update(users).set({ isBanned: 1 }).where(eq(users.userId, targetId)).run();
    await ctx.answerCallbackQuery({ text: `⛔ Đã ban ${target.fullName}.`, show_alert: true });

    const allUsers = db.select().from(users).all();
    const { text, keyboard } = buildUserListMsg(allUsers, 0);
    try { await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard }); } catch { /* bỏ qua */ }
  });

  // ─── Unban user ───────────────────────────────────────────────
  bot.callbackQuery(/^unban_user:(\d+)$/, async (ctx) => {
    const targetId = parseInt(ctx.match[1]);
    const admin = db.select().from(users).where(eq(users.userId, ctx.from.id)).get();
    if (!admin?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });

    const target = db.select().from(users).where(eq(users.userId, targetId)).get();
    if (!target) return ctx.answerCallbackQuery({ text: 'User không tồn tại.', show_alert: true });

    db.update(users).set({ isBanned: 0 }).where(eq(users.userId, targetId)).run();
    await ctx.answerCallbackQuery({ text: `✅ Đã unban ${target.fullName}.`, show_alert: true });

    const allUsers = db.select().from(users).all();
    const { text, keyboard } = buildUserListMsg(allUsers, 0);
    try { await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard }); } catch { /* bỏ qua */ }
  });

  // ─── Xóa user ─────────────────────────────────────────────────
  bot.callbackQuery(/^delete_user:(\d+)$/, async (ctx) => {
    const targetId = parseInt(ctx.match[1]);
    const admin = db.select().from(users).where(eq(users.userId, ctx.from.id)).get();
    if (!admin?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });
    if (targetId === ctx.from.id) {
      return ctx.answerCallbackQuery({ text: '⛔ Không thể tự xóa chính mình.', show_alert: true });
    }
    const target = db.select().from(users).where(eq(users.userId, targetId)).get();
    if (!target) return ctx.answerCallbackQuery({ text: 'User không tồn tại.', show_alert: true });
    await ctx.answerCallbackQuery();
    try { await ctx.deleteMessage(); } catch {}
    await ctx.reply(
      `⚠️ Xác nhận xóa user <b>${target.fullName}</b>?\nTất cả đăng ký và thanh toán của user này sẽ bị xóa.`,
      {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard()
          .text('🗑️ Xóa', `confirm_delete_user:${targetId}`)
          .text('❌ Hủy', 'cancel_flow'),
      }
    );
  });

  bot.callbackQuery(/^confirm_delete_user:(\d+)$/, async (ctx) => {
    const targetId = parseInt(ctx.match[1]);
    const admin = db.select().from(users).where(eq(users.userId, ctx.from.id)).get();
    if (!admin?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });
    const result = paymentService.deleteUser(targetId);
    if (!result.ok) return ctx.answerCallbackQuery({ text: 'User không tồn tại.', show_alert: true });
    await ctx.answerCallbackQuery({ text: `✅ Đã xóa ${result.fullName}.`, show_alert: true });
    try { await ctx.deleteMessage(); } catch {}
    await ctx.reply(`✅ Đã xóa user <b>${result.fullName}</b>.`, { parse_mode: 'HTML', reply_markup: adminKeyboard });
  });

  // ─── Chọn buổi để xóa ────────────────────────────────────────
  bot.callbackQuery(/^delete_select:(\d+)$/, async (ctx) => {
    const sessionId = parseInt(ctx.match[1]);
    const userId = ctx.from.id;
    const user = db.select().from(users).where(eq(users.userId, userId)).get();
    if (!user?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });

    const session = sessionService.getSession(sessionId);
    if (!session) return ctx.answerCallbackQuery({ text: 'Buổi không tồn tại.', show_alert: true });

    const emoji = sessionTypeEmoji(session.sessionType);
    const dateStr = formatDate(session.sessionDate);
    const count = sessionService.getRegisteredCount(sessionId);

    await ctx.answerCallbackQuery();
    try { await ctx.deleteMessage(); } catch { /* bỏ qua */ }
    await ctx.reply(
      `🗑️ Xác nhận xóa buổi #${sessionId}?\n` +
      `${emoji} ${session.sessionType.toUpperCase()} ${dateStr} | ${count} người\n\n` +
      `⚠️ Tất cả đăng ký và thanh toán sẽ bị xóa vĩnh viễn!`,
      {
        reply_markup: new InlineKeyboard()
          .text('🗑️ Xóa', `confirm_delete:${sessionId}`)
          .text('❌ Hủy', 'cancel_flow'),
      }
    );
  });

  // ─── Chọn người để xóa khỏi buổi ────────────────────────────
  bot.callbackQuery(/^remove_select:(\d+)$/, async (ctx) => {
    const sessionId = parseInt(ctx.match[1]);
    const user = db.select().from(users).where(eq(users.userId, ctx.from.id)).get();
    if (!user?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });

    const panel = buildRemovePlayerPanel(sessionId);
    await ctx.answerCallbackQuery();
    try { await ctx.deleteMessage(); } catch { /* bỏ qua */ }
    await ctx.reply(panel.text, {
      parse_mode: 'HTML',
      reply_markup: panel.keyboard,
    });
  });

  // ─── Xóa 1 người khỏi buổi ──────────────────────────────────
  bot.callbackQuery(/^remove_player:(\d+):(\d+)$/, async (ctx) => {
    const sessionId = parseInt(ctx.match[1]);
    const targetId = parseInt(ctx.match[2]);
    const user = db.select().from(users).where(eq(users.userId, ctx.from.id)).get();
    if (!user?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });

    const targetUser = db.select().from(users).where(eq(users.userId, targetId)).get();
    const result = sessionService.adminRemovePlayer(sessionId, targetId);
    if (!result.ok) {
      await ctx.answerCallbackQuery({ text: `❌ ${result.reason}`, show_alert: true });
      return;
    }

    await refreshSessionMessage(bot, sessionId);
    await ctx.answerCallbackQuery({
      text: `✅ Đã xóa ${targetUser?.fullName ?? `User#${targetId}`} khỏi buổi.`,
      show_alert: false,
    });

    const panel = buildRemovePlayerPanel(sessionId);
    try {
      await ctx.editMessageText(panel.text, {
        parse_mode: 'HTML',
        reply_markup: panel.keyboard,
      });
    } catch {
      // Bỏ qua nếu message không còn edit được
    }
  });

  // ─── Xác nhận xóa buổi ───────────────────────────────────────
  bot.callbackQuery(/^confirm_delete:(\d+)$/, async (ctx) => {
    const sessionId = parseInt(ctx.match[1]);
    const userId = ctx.from.id;
    const user = db.select().from(users).where(eq(users.userId, userId)).get();
    if (!user?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });

    const result = sessionService.deleteSession(sessionId);
    if (!result.ok) {
      await ctx.answerCallbackQuery({ text: `❌ ${result.reason}`, show_alert: true });
      return;
    }

    await ctx.answerCallbackQuery({ text: `✅ Đã xóa buổi #${sessionId}.`, show_alert: true });
    try { await ctx.deleteMessage(); } catch { /* bỏ qua */ }
    await ctx.reply(`✅ Đã xóa buổi #${sessionId}.`, { reply_markup: adminKeyboard });
  });

  // ─── Chọn buổi để sửa thông tin ─────────────────────────────
  bot.callbackQuery(/^edit_select:(\d+)$/, async (ctx) => {
    const sessionId = parseInt(ctx.match[1]);
    const user = db.select().from(users).where(eq(users.userId, ctx.from.id)).get();
    if (!user?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });

    const session = sessionService.getSession(sessionId);
    if (!session) return ctx.answerCallbackQuery({ text: 'Buổi không tồn tại.', show_alert: true });
    if (session.status !== 'open') return ctx.answerCallbackQuery({ text: 'Chỉ sửa được buổi đang mở.', show_alert: true });

    const emoji = sessionTypeEmoji(session.sessionType);
    const dateStr = formatDate(session.sessionDate);
    const timeStr = session.sessionTime ?? '–';
    const venueStr = session.venue ?? '–';

    const kb = new InlineKeyboard()
      .text(`📅 Ngày  (${dateStr})`, `edit_field:${sessionId}:date`).row()
      .text(`⏰ Giờ  (${timeStr})`, `edit_field:${sessionId}:time`).row()
      .text(`📍 Sân  (${venueStr})`, `edit_field:${sessionId}:venue`).row()
      .text(`👥 Số suất  (${session.maxSlots})`, `edit_field:${sessionId}:maxslots`).row()
      .text('❌ Đóng', 'cancel_flow');

    await ctx.answerCallbackQuery();
    try { await ctx.deleteMessage(); } catch { /* bỏ qua */ }
    await ctx.reply(
      `✏️ <b>SỬA BUỔI #${sessionId}</b>\n${emoji} ${session.sessionType.toUpperCase()} ${dateStr}\n\nChọn thông tin cần sửa:`,
      { parse_mode: 'HTML', reply_markup: kb }
    );
  });

  // ─── Chọn trường cần sửa ─────────────────────────────────────
  bot.callbackQuery(/^edit_field:(\d+):(date|time|venue|maxslots)$/, async (ctx) => {
    const sessionId = parseInt(ctx.match[1]);
    const field = ctx.match[2] as 'date' | 'time' | 'venue' | 'maxslots';
    const userId = ctx.from.id;
    const user = db.select().from(users).where(eq(users.userId, userId)).get();
    if (!user?.isAdmin) return ctx.answerCallbackQuery({ text: '⛔', show_alert: true });

    const session = sessionService.getSession(sessionId);
    if (!session) return ctx.answerCallbackQuery({ text: 'Buổi không tồn tại.', show_alert: true });
    if (session.status !== 'open') return ctx.answerCallbackQuery({ text: 'Chỉ sửa được buổi đang mở.', show_alert: true });

    const stepMap = {
      date: 'edit_session_date',
      time: 'edit_session_time',
      venue: 'edit_session_venue',
      maxslots: 'edit_session_maxslots',
    } as const;
    const promptMap: Record<string, string> = {
      date: `📅 Nhập ngày mới (DD/MM/YYYY hoặc YYYY-MM-DD):\nHiện tại: <b>${formatDate(session.sessionDate)}</b>`,
      time: `⏰ Nhập giờ mới (ví dụ: <code>18:30</code>) hoặc <code>-</code> để xóa:\nHiện tại: <b>${session.sessionTime ?? '–'}</b>`,
      venue: `📍 Nhập tên sân mới hoặc <code>-</code> để xóa:\nHiện tại: <b>${session.venue ?? '–'}</b>`,
      maxslots: `👥 Nhập số suất mới (2–50):\nHiện tại: <b>${session.maxSlots}</b>`,
    };

    conv.setState(userId, { step: stepMap[field], sessionId });
    await ctx.answerCallbackQuery();
    try { await ctx.deleteMessage(); } catch { /* bỏ qua */ }
    await ctx.reply(promptMap[field] + '\n\nGõ /cancel để hủy.', { parse_mode: 'HTML' });
  });

}

/** Trả về ngày YYYY-MM-DD của thứ tiếp theo (target=4: thứ 5, target=6: thứ 7).
 *  Nếu hôm nay đúng thứ đó thì lấy tuần sau. */
function nextWeekday(target: number): string {
  const now = new Date();
  const day = now.getDay(); // 0=CN,1=T2,...,6=T7
  let diff = target - day;
  if (diff <= 0) diff += 7;
  const next = new Date(now);
  next.setDate(now.getDate() + diff);
  const y = next.getFullYear();
  const m = String(next.getMonth() + 1).padStart(2, '0');
  const d = String(next.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
