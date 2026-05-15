import { Bot, InlineKeyboard, Keyboard } from 'grammy';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { users, sessions, kvStore, type Session } from '../db/schema';
import { config } from '../config';
import * as sessionService from '../services/sessionService';
import * as paymentService from '../services/paymentService';
import * as conv from '../services/conversationService';
import {
  formatSessionMessage,
  formatDate,
  sessionTypeEmoji,
  vnd,
} from '../utils/formatters';
import {
  groupSessionKeyboard,
} from '../keyboards/inline';
import {
  userKeyboard,
  adminKeyboard,
  sessionTypeKeyboard,
  selectSessionKeyboard,
} from '../keyboards/reply';
import { parseDate, parseAmount, parseTime } from '../utils/validators';
import { inArray } from 'drizzle-orm';
import { buildUserListMsg } from './admin';

export function registerMessageHandlers(bot: Bot): void {
  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text.trim();
    const userId = ctx.from.id;
    const user = db.select().from(users).where(eq(users.userId, userId)).get();

    // ── Xử lý nếu đang ở giữa 1 flow hỏi từng bước ──────────────
    const state = conv.getState(userId);
    if (state) {
      await handleConversationStep(ctx, userId, text, state, bot);
      return;
    }

    // ── Nút user thường ──────────────────────────────────────────
    if (text === '📋 Xem buổi') {
      const isAdmin = user?.isAdmin === 1;
      const viewSessions = sessionService.getOpenSessions();

      if (viewSessions.length === 0) {
        await ctx.reply('📋 Hiện không có buổi nào.');
        return;
      }
      const showDelete = isAdmin && ctx.chat.type === 'private';
      for (const session of viewSessions) {
        const count = sessionService.getRegisteredCount(session.sessionId);
        const players = sessionService.getRegisteredPlayers(session.sessionId, [
          'registered', 'finalized',
        ]);
        const names = players.map((p) => p.user.fullName + (p.reg.guestCount ? ` +${p.reg.guestCount}` : ''));
        const msg = formatSessionMessage(session, names, count);
        let kb;
        if (session.status === 'open') {
          kb = groupSessionKeyboard(session.sessionId, showDelete);
        } else if (showDelete) {
          kb = new InlineKeyboard().text('🗑️ Xóa buổi này', `delete_select:${session.sessionId}`);
        }
        await ctx.reply(msg, { parse_mode: 'HTML', reply_markup: kb });
      }
      return;
    }

    if (text === '📊 Lịch của tôi') {
      const openSessions = sessionService.getOpenSessions();
      if (openSessions.length === 0) {
        await ctx.reply('📋 Hiện không có buổi nào đang mở.');
        return;
      }
      let msg = '📋 <b>LỊCH ĐĂNG KÝ CỦA BẠN</b>\n\n';
      for (const session of openSessions) {
        const isReg = sessionService.isUserRegistered(session.sessionId, userId);
        const emoji = sessionTypeEmoji(session.sessionType);
        const dateStr = formatDate(session.sessionDate);
        msg += `${emoji} ${session.sessionType.toUpperCase()} ${dateStr}: `;
        msg += isReg ? '✅ Đã đăng ký\n' : '❌ Chưa đăng ký\n';
      }
      await ctx.reply(msg, { parse_mode: 'HTML' });
      return;
    }

    if (text === '💰 Công nợ') {
      const balances = paymentService.getAllUserBalances();

      if (user?.isAdmin) {
        const negative = balances.filter((u) => u.balance < 0).sort((a, b) => a.balance - b.balance);
        const positive = balances.filter((u) => u.balance > 0).sort((a, b) => b.balance - a.balance);

        let msg = '<b>CÔNG NỢ QUỸ</b>\n─────────────────────\n';
        if (negative.length === 0) {
          msg += '\n✅ Không có ai âm quỹ.\n';
        } else {
          msg += '\n<b>🔴 Đang nợ quỹ (số dư âm):</b>\n';
          let total = 0;
          for (const u of negative) {
            msg += `  ${u.fullName}: <b>${vnd(u.balance)}</b>\n`;
            total += u.balance;
          }
          msg += `\nTổng nợ: <b>${vnd(total)}</b>\n`;
        }
        if (positive.length > 0) {
          msg += '\n<b>🟢 Đang có dư:</b>\n';
          for (const u of positive) {
            msg += `  ${u.fullName}: <b>${vnd(u.balance)}</b>\n`;
          }
        }
        await ctx.reply(msg, { parse_mode: 'HTML' });
      } else {
        const name = user?.fullName ?? ctx.from.first_name;
        const balance = balances.find((u) => u.userId === userId)?.balance ?? 0;
        const statusIcon = balance < 0 ? '🔴' : balance > 0 ? '🟢' : '⚪';
        const statusText = balance < 0 ? 'Đang nợ quỹ' : balance > 0 ? 'Đang có dư' : 'Số dư bằng 0';

        let msg = `<b>QUỸ CỦA ${name.toUpperCase()}</b>\n─────────────────────\n`;
        msg += `\n${statusIcon} ${statusText}\n💰 Số dư: <b>${vnd(balance)}</b>`;
        if (balance < 0) {
          msg += `\n\n⚠️ Vui lòng nạp thêm <b>${vnd(-balance)}</b> để bù số dư âm.`;
        }
        await ctx.reply(msg, { parse_mode: 'HTML' });
      }
      return;
    }

    if (text === '💸 Báo đã CK') {
      const name = user?.fullName ?? ctx.from.first_name;
      const now = new Date();
      const month = `${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
      const ckKey = `ck_${userId}_${month}`;
      const existing = db.select().from(kvStore).where(eq(kvStore.key, ckKey)).get();
      const pressCount = parseInt(existing?.value ?? '0') + 1;
      db.insert(kvStore).values({ key: ckKey, value: String(pressCount) })
        .onConflictDoUpdate({ target: kvStore.key, set: { value: String(pressCount) } })
        .run();

      if (pressCount > 3) {
        await ctx.reply('bấm ít thôi con vợ ơi admin nhận được thông báo rồi 😅');
        return;
      }

      const notif = `💸 <b>${name}</b> báo đã chuyển tiền quỹ tháng <b>${month}</b>`;
      for (const adminId of config.ADMIN_IDS) {
        try { await bot.api.sendMessage(adminId, notif, { parse_mode: 'HTML' }); } catch {}
      }
      await ctx.reply(
        `✅ Đã báo admin.\n📅 Tháng: <b>${month}</b>\n\nAdmin sẽ xác nhận và nạp quỹ cho bạn.`,
        { parse_mode: 'HTML' }
      );
      return;
    }

    // ── Nút admin ────────────────────────────────────────────────
    if (!user?.isAdmin) return;

    // Admin phải thao tác trong chat riêng (bot không nhận text trong group)
    if (ctx.chat.type === 'group' || ctx.chat.type === 'supergroup') {
      const me = await bot.api.getMe();
      await ctx.reply(
        '⚙️ Thao tác admin cần thực hiện trong <b>chat riêng</b> với bot.',
        {
          parse_mode: 'HTML',
          reply_markup: new InlineKeyboard().url('💬 Mở chat riêng', `https://t.me/${me.username}`),
        }
      );
      return;
    }

    if (text === '➕ Tạo buổi') {
      await ctx.reply('Chọn loại buổi:', { reply_markup: sessionTypeKeyboard });
      return;
    }

    if (text === '✏️ Sửa buổi') {
      const openSessions = db
        .select()
        .from(sessions)
        .where(eq(sessions.status, 'open'))
        .all();
      if (openSessions.length === 0) {
        await ctx.reply('Không có buổi nào đang mở để sửa.');
        return;
      }
      const kb = selectSessionKeyboard(openSessions, 'edit_select');
      await ctx.reply('Chọn buổi cần sửa thông tin:', { reply_markup: kb });
      return;
    }

    if (text === '🔒 Chốt danh sách') {
      const openSessions = db
        .select()
        .from(sessions)
        .where(eq(sessions.status, 'open'))
        .all();
      if (openSessions.length === 0) {
        await ctx.reply('Không có buổi nào đang mở để chốt.');
        return;
      }
      const kb = selectSessionKeyboard(openSessions, 'finalize_select');
      await ctx.reply('Chọn buổi cần chốt danh sách:', { reply_markup: kb });
      return;
    }

    if (text === '💵 Nhập chi phí') {
      const finalizedSessions = db
        .select()
        .from(sessions)
        .where(inArray(sessions.status, ['finalized', 'open']))
        .all();
      if (finalizedSessions.length === 0) {
        await ctx.reply('Không có buổi nào để nhập chi phí.');
        return;
      }
      const kb = selectSessionKeyboard(finalizedSessions, 'cost_select');
      await ctx.reply('Chọn buổi cần nhập chi phí:', { reply_markup: kb });
      return;
    }

    if (text === '📈 Tình trạng CK') {
      const calcSessions = db
        .select()
        .from(sessions)
        .where(eq(sessions.status, 'calculated'))
        .all();
      if (calcSessions.length === 0) {
        await ctx.reply('Chưa có buổi nào đã tính tiền.');
        return;
      }
      const kb = selectSessionKeyboard(calcSessions, 'paystatus_select');
      await ctx.reply('Chọn buổi xem tình trạng thanh toán:', { reply_markup: kb });
      return;
    }

    if (text === '👥 Danh sách users') {
      const allUsers = db.select().from(users).all();
      if (allUsers.length === 0) {
        await ctx.reply('Chưa có user nào.');
        return;
      }
      const { text: msg, keyboard } = buildUserListMsg(allUsers, 0);
      await ctx.reply(msg, { parse_mode: 'HTML', reply_markup: keyboard });
      return;
    }

    if (text === '✉️ Gửi tin nhắn') {
      const allUsers = db.select().from(users).all();
      const kb = new InlineKeyboard()
        .text('📢 Gửi tất cả', 'broadcast_target:all').row();
      allUsers.forEach((u) => {
        kb.text(u.fullName, `broadcast_target:${u.userId}`).row();
      });
      kb.text('❌ Hủy', 'cancel_flow');
      await ctx.reply('Chọn người nhận:', { reply_markup: kb });
      return;
    }

    if (text === '📣 Nhắc đóng quỹ tháng') {
      conv.setState(userId, { step: 'remind_fund_amount' });
      await ctx.reply('Nhập số tiền cần đóng quỹ tháng này:\nGõ /cancel để hủy.');
      return;
    }

    if (text === '💳 Nạp quỹ') {
      const balances = paymentService.getAllUserBalances();
      const kb = new InlineKeyboard()
        .text('Nạp cho tất cả', 'topup_target:all').row()
        .text('🔄 Reset tất cả về 0', 'reset_balance_confirm').row();
      balances.forEach((u) => {
        kb.text(`➕ ${u.fullName}  (${vnd(u.balance)})`, `topup_target:${u.userId}`)
          .text(`➖ Trừ`, `deduct_target:${u.userId}`).row();
      });
      kb.text('❌ Hủy', 'cancel_flow');
      await ctx.reply('Chọn đối tượng nạp quỹ:', { reply_markup: kb });
      return;
    }

  });
}

const BUTTON_TEXTS = [
  '📋 Xem buổi', '💸 Báo đã CK', '💰 Công nợ',
  '➕ Tạo buổi', '✏️ Sửa buổi', '🔒 Chốt danh sách', '💵 Nhập chi phí',
  '👥 Danh sách users', '💳 Nạp quỹ', '📣 Nhắc đóng quỹ tháng', '✉️ Gửi tin nhắn',
];

/** Xử lý bước tiếp theo trong flow hỏi từng bước */
async function handleConversationStep(
  ctx: any,
  userId: number,
  text: string,
  state: conv.ConvState,
  bot: Bot
): Promise<void> {
  // Conversation phải xảy ra trong chat riêng
  if (ctx.chat.type !== 'private') {
    const me = await bot.api.getMe();
    conv.clearState(userId);
    await ctx.reply(
      '⚠️ Vui lòng tiếp tục trong <b>chat riêng</b> với bot.',
      {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard().url('💬 Mở chat riêng', `https://t.me/${me.username}`),
      }
    );
    return;
  }

  // Ngăn nhấn nhầm nút bàn phím trong lúc nhập
  if (BUTTON_TEXTS.includes(text)) {
    await ctx.reply(
      '⚠️ Bạn đang trong quá trình nhập. Hãy nhập thông tin hoặc gõ /cancel để hủy.',
      { reply_markup: { remove_keyboard: true } }
    );
    return;
  }

  // Cho phép hủy bằng /cancel hoặc "Hủy"
  if (text === '/cancel' || text === 'Hủy' || text === '❌ Hủy') {
    conv.clearState(userId);
    await ctx.reply('Đã hủy.', {
      reply_markup: isAdmin(userId)
        ? adminKeyboard
        : userKeyboard,
    });
    return;
  }

  if (state.step === 'new_session_date') {
    const sessionDate = parseDate(text) ?? parseViDate(text);
    if (!sessionDate) {
      await ctx.reply(
        'Ngày không hợp lệ. Nhập lại theo định dạng YYYY-MM-DD hoặc DD/MM/YYYY:\nGõ /cancel để hủy.'
      );
      return;
    }
    conv.setState(userId, {
      step: 'new_session_time',
      sessionType: state.sessionType,
      sessionDate,
    });
    const times = state.sessionType === 'cau' ? ['19:30', '-'] : ['10:00', '16:00', '-'];
    const timeKb = new Keyboard();
    times.forEach((t) => timeKb.text(t));
    timeKb.resized().oneTime();
    await ctx.reply(
      'Nhập giờ bắt đầu (hoặc gửi <code>-</code> để bỏ qua):\nVí dụ: <code>7:00</code> hoặc <code>18:30</code>',
      { parse_mode: 'HTML', reply_markup: timeKb }
    );
    return;
  }

  if (state.step === 'new_session_time') {
    const sessionTime = text === '-' ? null : parseTime(text);
    if (text !== '-' && sessionTime === null) {
      await ctx.reply(
        'Giờ không hợp lệ. Nhập lại (ví dụ: <code>7:00</code> hoặc <code>18:30</code>) hoặc gửi <code>-</code> để bỏ qua:\nGõ /cancel để hủy.',
        { parse_mode: 'HTML' }
      );
      return;
    }
    conv.setState(userId, {
      step: 'new_session_venue',
      sessionType: state.sessionType,
      sessionDate: state.sessionDate,
      sessionTime,
    });
    const venues = state.sessionType === 'cau'
      ? ['Dương Đình Nghệ', '-']
      : ['Anh chú', 'Cây xoài', '-'];
    const venueKb = new Keyboard();
    venues.forEach((v) => venueKb.text(v));
    venueKb.resized().oneTime();
    await ctx.reply(
      'Nhập tên sân (hoặc gửi <code>-</code> để bỏ qua):',
      { parse_mode: 'HTML', reply_markup: venueKb }
    );
    return;
  }

  if (state.step === 'new_session_venue') {
    const venue = text === '-' ? null : text;
    const defaultMax = state.sessionType === 'cau' ? config.MAX_CAU : config.MAX_PICK;
    conv.setState(userId, {
      step: 'new_session_max',
      sessionType: state.sessionType,
      sessionDate: state.sessionDate,
      sessionTime: state.sessionTime,
      venue,
    });
    const maxKb = new Keyboard().text(String(defaultMax)).resized().oneTime();
    await ctx.reply(
      `Nhập số người tối đa (hoặc gửi <code>-</code> để dùng mặc định <b>${defaultMax}</b>):`,
      { parse_mode: 'HTML', reply_markup: maxKb }
    );
    return;
  }

  if (state.step === 'new_session_max') {
    const defaultMax = state.sessionType === 'cau' ? config.MAX_CAU : config.MAX_PICK;
    let maxSlots: number;
    if (text === '-') {
      maxSlots = defaultMax;
    } else {
      const parsed = parseInt(text);
      if (isNaN(parsed) || parsed < 2 || parsed > 50) {
        await ctx.reply('Số không hợp lệ. Nhập số từ 2–50 hoặc gửi <code>-</code> để dùng mặc định:\nGõ /cancel để hủy.', { parse_mode: 'HTML' });
        return;
      }
      maxSlots = parsed;
    }
    conv.clearState(userId);

    const chatId = config.GROUP_CHAT_ID ?? ctx.chat.id;
    const session = sessionService.createSession({
      sessionType: state.sessionType,
      sessionDate: state.sessionDate,
      sessionTime: state.sessionTime,
      maxSlots,
      venue: state.venue,
      createdBy: userId,
      chatId,
    });

    const emoji = sessionTypeEmoji(state.sessionType);
    const dateStr = formatDate(state.sessionDate);

    // Đăng thông báo vào nhóm
    const groupMsg = formatSessionMessage(session, [], 0);
    const groupKb = groupSessionKeyboard(session.sessionId);
    try {
      const sent = await bot.api.sendMessage(chatId, groupMsg, {
        parse_mode: 'HTML',
        reply_markup: groupKb,
      });
      sessionService.updateSessionMessage(session.sessionId, sent.message_id, chatId);
    } catch (groupErr: any) {
      console.error(`[createSession] Không gửi được vào group (chatId=${chatId}):`, groupErr?.description ?? groupErr);
      await ctx.reply(
        `⚠️ Đã tạo buổi #${session.sessionId} nhưng <b>không gửi được vào group</b> (${groupErr?.description ?? 'lỗi không xác định'}).\nKiểm tra lại GROUP_CHAT_ID và quyền bot trong group.`,
        { parse_mode: 'HTML', reply_markup: adminKeyboard }
      );
    }

    await ctx.reply(
      `✅ Đã tạo buổi #${session.sessionId} (${emoji} ${state.sessionType.toUpperCase()} ${dateStr}, tối đa ${maxSlots} người).`,
      { reply_markup: adminKeyboard }
    );

    // Gửi thông báo riêng kèm nút đăng ký đến từng user
    const allUsers = db.select().from(users).all();
    const notifMsg =
      `📣 <b>${state.sessionType.toUpperCase()} ${dateStr}</b>\n` +
      (session.sessionTime ? `⏰ ${session.sessionTime}\n` : '') +
      (session.venue ? `📍 ${session.venue}\n` : '') +
      `👥 Tối đa ${maxSlots} người\n\nBấm nút để đăng ký:`;
    const regKb = groupSessionKeyboard(session.sessionId);
    let sentCount = 0;
    for (const u of allUsers) {
      try {
        await bot.api.sendMessage(u.userId, notifMsg, { parse_mode: 'HTML', reply_markup: regKb });
        sentCount++;
      } catch { /* user chưa start bot */ }
    }
    if (sentCount > 0) {
      await ctx.reply(`📣 Đã gửi thông báo riêng đến ${sentCount} người.`, { reply_markup: adminKeyboard });
    }
    return;
  }

  if (state.step === 'register_guests') {
    const guestCount = parseInt(text);

    // Re-validate theo slot thực tế tại thời điểm submit
    const sessionNow = sessionService.getSession(state.sessionId);
    if (!sessionNow || sessionNow.status !== 'open') {
      conv.clearState(userId);
      await ctx.reply('Buổi đã chốt, không thể đăng ký.', { reply_markup: isAdmin(userId) ? adminKeyboard : userKeyboard });
      return;
    }
    const headcountNow = sessionService.getRegisteredCount(state.sessionId);
    const maxNow = Math.max(0, sessionNow.maxSlots - headcountNow - 1);

    if (isNaN(guestCount) || guestCount < 1 || guestCount > maxNow) {
      await ctx.reply(`Số không hợp lệ. Hiện chỉ còn ${maxNow} chỗ trống (nhập 1–${maxNow}):\nGõ /cancel để hủy.`);
      return;
    }
    conv.clearState(userId);

    const result = sessionService.registerUser(state.sessionId, userId, guestCount);
    if (!result.ok) {
      const msgs: Record<string, string> = {
        already_registered: 'Bạn đã đăng ký buổi này rồi!',
        finalized: 'Danh sách đã được chốt.',
      };
      await ctx.reply(msgs[result.reason] ?? 'Không thể đăng ký.', { reply_markup: isAdmin(userId) ? adminKeyboard : userKeyboard });
      return;
    }

    const session = sessionService.getSession(state.sessionId);
    const emoji = session ? sessionTypeEmoji(session.sessionType) : '';
    const dateStr = session ? formatDate(session.sessionDate) : '';
    await ctx.reply(
      `✅ Đã đăng ký ${emoji} ${dateStr} kèm <b>${guestCount} khách</b> (${1 + guestCount} suất).`,
      { parse_mode: 'HTML', reply_markup: isAdmin(userId) ? adminKeyboard : userKeyboard }
    );

    // Cập nhật tin nhắn group
    if (session?.messageId && session.chatId) {
      const count = sessionService.getRegisteredCount(state.sessionId);
      const players = sessionService.getRegisteredPlayers(state.sessionId, ['registered', 'finalized']);
      const names = players.map((p) => p.user.fullName + (p.reg.guestCount ? ` +${p.reg.guestCount}` : ''));
      const newText = formatSessionMessage(session, names, count);
      try { await bot.api.editMessageText(session.chatId, session.messageId, newText, { parse_mode: 'HTML' }); } catch {}
    }
    return;
  }

  if (state.step === 'set_cost_amount') {
    const amount = parseAmount(text);
    if (!amount) {
      await ctx.reply('Số tiền không hợp lệ. Nhập lại (ví dụ: 450000):\nGõ /cancel để hủy.');
      return;
    }
    conv.clearState(userId);

    const session = sessionService.getSession(state.sessionId);
    if (!session) {
      await ctx.reply('❌ Buổi không tồn tại.', { reply_markup: adminKeyboard });
      return;
    }

    if (session.status === 'open') {
      sessionService.saveSessionCostDraft(state.sessionId, amount, 0, null);
      await ctx.reply(
        `✅ Đã lưu chi phí: <b>${vnd(amount)}</b>.\nBot sẽ tính tiền sau khi chốt danh sách.`,
        { parse_mode: 'HTML', reply_markup: adminKeyboard }
      );
      return;
    }

    const result = sessionService.calculateSessionCost(state.sessionId, amount);
    if (!result.ok) {
      await ctx.reply(`❌ ${result.reason}`, { reply_markup: adminKeyboard });
      return;
    }
    await sendCostNotification(bot, ctx, sessionService.getSession(state.sessionId)!, result);
    return;
  }

  if (state.step === 'remind_fund_amount') {
    const amount = parseAmount(text);
    if (!amount) {
      await ctx.reply('Số tiền không hợp lệ. Nhập lại (ví dụ: 150000):\nGõ /cancel để hủy.');
      return;
    }
    conv.clearState(userId);

    const now = new Date();
    const month = `${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
    const reminder =
      `📣 <b>Nhắc nhở đóng quỹ tháng ${month}</b>\n\n` +
      `💰 Số tiền: <b>${vnd(amount)}</b>\n\n` +
      `Vui lòng chuyển khoản và bấm nút <b>💸 Báo đã CK</b> để thông báo cho admin.`;
    const allUsers = db.select().from(users).all();
    let sentCount = 0;
    for (const u of allUsers) {
      try {
        await bot.api.sendMessage(u.userId, reminder, { parse_mode: 'HTML' });
        sentCount++;
      } catch { /* user chưa start bot */ }
    }
    await ctx.reply(`✅ Đã gửi nhắc nhở đến <b>${sentCount} người</b>.`, { parse_mode: 'HTML', reply_markup: adminKeyboard });
    return;
  }

  if (state.step === 'broadcast_message') {
    conv.clearState(userId);

    if (state.target === 'all') {
      const allUsers = db.select().from(users).all();
      let sentCount = 0;
      for (const u of allUsers) {
        try {
          await bot.api.sendMessage(u.userId, text, { parse_mode: 'HTML' });
          sentCount++;
        } catch { /* user chưa start bot */ }
      }
      await ctx.reply(`✅ Đã gửi đến <b>${sentCount} người</b>.`, { parse_mode: 'HTML', reply_markup: adminKeyboard });
    } else {
      const targetUser = db.select().from(users).where(eq(users.userId, state.target)).get();
      try {
        await bot.api.sendMessage(state.target, text, { parse_mode: 'HTML' });
        await ctx.reply(
          `✅ Đã gửi đến <b>${targetUser?.fullName ?? `User#${state.target}`}</b>.`,
          { parse_mode: 'HTML', reply_markup: adminKeyboard }
        );
      } catch {
        await ctx.reply('❌ Không thể gửi tin (user chưa start bot).', { reply_markup: adminKeyboard });
      }
    }
    return;
  }

  if (state.step === 'deduct_amount') {
    const amount = parseAmount(text);
    if (!amount) {
      await ctx.reply('Số tiền không hợp lệ. Nhập lại:\nGõ /cancel để hủy.');
      return;
    }
    conv.clearState(userId);

    const targetUser = db.select().from(users).where(eq(users.userId, state.target)).get();
    const currentBalance = paymentService.getAllUserBalances().find((u) => u.userId === state.target)?.balance ?? 0;
    const newBalance = Math.max(0, currentBalance - amount);

    // Trừ trực tiếp bằng cách set balance mới
    db.update(users).set({ balance: newBalance }).where(eq(users.userId, state.target)).run();

    const name = targetUser?.fullName ?? `User#${state.target}`;
    await ctx.reply(
      `✅ Đã trừ <b>${vnd(amount)}</b> của <b>${name}</b>.\nSố dư còn lại: <b>${vnd(newBalance)}</b>`,
      { parse_mode: 'HTML', reply_markup: adminKeyboard }
    );
    try {
      await bot.api.sendMessage(
        state.target,
        `💸 Admin đã trừ quỹ <b>${vnd(amount)}</b>.\n💰 Số dư còn lại: <b>${vnd(newBalance)}</b>`,
        { parse_mode: 'HTML' }
      );
    } catch { /* user chưa start bot */ }
    return;
  }

  if (state.step === 'topup_amount') {
    const amount = parseAmount(text);
    if (!amount) {
      await ctx.reply('Số tiền không hợp lệ. Nhập lại:\nGõ /cancel để hủy.');
      return;
    }
    conv.clearState(userId);

    if (state.target === 'all') {
      const allUsers = db.select().from(users).all();
      paymentService.topUpAllUsers(amount);
      const balances = paymentService.getAllUserBalances();

      let adminMsg = `✅ <b>Đã nạp ${vnd(amount)} cho ${allUsers.length} người</b>\n─────────────────────\n`;
      for (const u of allUsers) {
        const newBalance = balances.find((b) => b.userId === u.userId)?.balance ?? 0;
        adminMsg += `• ${u.fullName}: +${vnd(amount)} → <b>${vnd(newBalance)}</b>\n`;
        try {
          await bot.api.sendMessage(
            u.userId,
            `💳 Admin đã nạp quỹ <b>${vnd(amount)}</b> cho bạn.\n💰 Số dư hiện tại: <b>${vnd(newBalance)}</b>`,
            { parse_mode: 'HTML' }
          );
        } catch { /* user chưa start bot */ }
      }
      await ctx.reply(adminMsg, { parse_mode: 'HTML', reply_markup: adminKeyboard });
    } else {
      const targetUser = db.select().from(users).where(eq(users.userId, state.target)).get();
      paymentService.topUpUser(state.target, amount);
      const newBalance = paymentService.getAllUserBalances().find((u) => u.userId === state.target)?.balance ?? 0;
      await ctx.reply(
        `✅ Đã nạp <b>${vnd(amount)}</b> cho <b>${targetUser?.fullName ?? `User#${state.target}`}</b>.\nSố dư hiện tại: <b>${vnd(newBalance)}</b>`,
        { parse_mode: 'HTML', reply_markup: adminKeyboard }
      );
      try {
        await bot.api.sendMessage(
          state.target,
          `💳 Admin đã nạp quỹ <b>${vnd(amount)}</b> cho bạn.\n💰 Số dư hiện tại: <b>${vnd(newBalance)}</b>`,
          { parse_mode: 'HTML' }
        );
      } catch { /* user chưa start bot */ }
    }
    return;
  }

  // ─── Sửa buổi: nhập ngày mới ─────────────────────────────────
  if (state.step === 'edit_session_date') {
    const sessionDate = parseDate(text) ?? parseViDate(text);
    if (!sessionDate) {
      await ctx.reply('Ngày không hợp lệ. Nhập lại (YYYY-MM-DD hoặc DD/MM/YYYY):\nGõ /cancel để hủy.');
      return;
    }
    conv.clearState(userId);
    const r = sessionService.updateSessionInfo(state.sessionId, { sessionDate });
    if (!r.ok) { await ctx.reply(`❌ ${r.reason}`, { reply_markup: adminKeyboard }); return; }
    await ctx.reply(`✅ Đã cập nhật ngày → <b>${formatDate(sessionDate)}</b>.`, { parse_mode: 'HTML', reply_markup: adminKeyboard });
    await refreshEditedSession(bot, state.sessionId);
    return;
  }

  // ─── Sửa buổi: nhập giờ mới ──────────────────────────────────
  if (state.step === 'edit_session_time') {
    const sessionTime = text === '-' ? null : parseTime(text);
    if (text !== '-' && sessionTime === null) {
      await ctx.reply('Giờ không hợp lệ. Nhập lại (ví dụ: <code>18:30</code>) hoặc gửi <code>-</code> để xóa:\nGõ /cancel để hủy.', { parse_mode: 'HTML' });
      return;
    }
    conv.clearState(userId);
    const r = sessionService.updateSessionInfo(state.sessionId, { sessionTime });
    if (!r.ok) { await ctx.reply(`❌ ${r.reason}`, { reply_markup: adminKeyboard }); return; }
    await ctx.reply(`✅ Đã cập nhật giờ → <b>${sessionTime ?? '(không có)'}</b>.`, { parse_mode: 'HTML', reply_markup: adminKeyboard });
    await refreshEditedSession(bot, state.sessionId);
    return;
  }

  // ─── Sửa buổi: nhập sân mới ──────────────────────────────────
  if (state.step === 'edit_session_venue') {
    const venue = text === '-' ? null : text;
    conv.clearState(userId);
    const r = sessionService.updateSessionInfo(state.sessionId, { venue });
    if (!r.ok) { await ctx.reply(`❌ ${r.reason}`, { reply_markup: adminKeyboard }); return; }
    await ctx.reply(`✅ Đã cập nhật sân → <b>${venue ?? '(không có)'}</b>.`, { parse_mode: 'HTML', reply_markup: adminKeyboard });
    await refreshEditedSession(bot, state.sessionId);
    return;
  }

  // ─── Sửa buổi: nhập số suất mới ──────────────────────────────
  if (state.step === 'edit_session_maxslots') {
    const maxSlots = parseInt(text);
    if (isNaN(maxSlots) || maxSlots < 2 || maxSlots > 50) {
      await ctx.reply('Số không hợp lệ. Nhập số từ 2–50:\nGõ /cancel để hủy.');
      return;
    }
    conv.clearState(userId);
    const r = sessionService.updateSessionInfo(state.sessionId, { maxSlots });
    if (!r.ok) { await ctx.reply(`❌ ${r.reason}`, { reply_markup: adminKeyboard }); return; }
    await ctx.reply(`✅ Đã cập nhật số suất → <b>${maxSlots}</b>.`, { parse_mode: 'HTML', reply_markup: adminKeyboard });
    await refreshEditedSession(bot, state.sessionId);
    return;
  }
}

/** Refresh tin nhắn buổi trong group sau khi sửa thông tin */
async function refreshEditedSession(bot: Bot, sessionId: number): Promise<void> {
  const session = sessionService.getSession(sessionId);
  if (!session || !session.messageId || !session.chatId) return;
  const count = sessionService.getRegisteredCount(sessionId);
  const players = sessionService.getRegisteredPlayers(sessionId, ['registered', 'finalized']);
  const names = players.map((p) => p.user.fullName + (p.reg.guestCount ? ` +${p.reg.guestCount}` : ''));
  const newText = formatSessionMessage(session, names, count);
  try {
    await bot.api.editMessageText(session.chatId, session.messageId, newText, { parse_mode: 'HTML' });
  } catch { /* bỏ qua nếu không đổi */ }
}

function isAdmin(userId: number): boolean {
  const user = db.select().from(users).where(eq(users.userId, userId)).get();
  return user?.isAdmin === 1;
}

/** Gửi thông báo tính tiền lên group + tự trừ quỹ + nhắn riêng từng người */
async function sendCostNotification(
  bot: Bot,
  ctx: any,
  session: Session,
  result: ReturnType<typeof sessionService.calculateSessionCost>
): Promise<void> {
  const emoji = sessionTypeEmoji(session.sessionType);
  const dateStr = formatDate(session.sessionDate);
  const perPerson = result.perPerson ?? result.costPerPerson!;

  const players = sessionService.getRegisteredPlayers(session.sessionId, ['finalized']);
  const allPayments = paymentService.getSessionPayments(session.sessionId);

  let msg = `✅ <b>Đã tính tiền buổi #${session.sessionId}</b>\n`;
  msg += `${emoji} ${session.sessionType.toUpperCase()} ${dateStr} | ${result.count} người | 💰 Tổng: <b>${vnd(session.totalCost!)}</b> | Mỗi suất: <b>${vnd(perPerson)}</b>\n\n`;
  players.forEach((p, i) => {
    const guestLabel = p.reg.guestCount ? ` +${p.reg.guestCount} khách` : '';
    const payment = allPayments.find((pay) => pay.userId === p.user.userId);
    const amountLabel = payment ? ` = <b>${vnd(payment.amount)}</b>` : '';
    msg += `${i + 1}. ${p.user.fullName}${guestLabel}${amountLabel}\n`;
  });

  if (session.chatId) {
    try {
      await bot.api.sendMessage(session.chatId, msg, { parse_mode: 'HTML' });
    } catch { /* bỏ qua */ }
  }
  await ctx.reply(msg, { parse_mode: 'HTML', reply_markup: adminKeyboard });

  // Tự động trừ quỹ và nhắn riêng từng người
  const deductSummary: Array<{ name: string; amount: number; newBalance: number }> = [];
  for (const { user } of players) {
    const deduct = paymentService.deductAndConfirm(session.sessionId, user.userId);
    if (!deduct.ok || deduct.amount! <= 0) continue;
    deductSummary.push({ name: user.fullName, amount: deduct.amount!, newBalance: deduct.newBalance! });
    try {
      await bot.api.sendMessage(
        user.userId,
        `${emoji} <b>${session.sessionType.toUpperCase()} ${dateStr}</b>\n` +
        `💸 Đã trừ quỹ: <b>${vnd(deduct.amount!)}</b>\n` +
        `💰 Số dư còn lại: <b>${vnd(deduct.newBalance!)}</b>`,
        { parse_mode: 'HTML' }
      );
    } catch { /* user chưa start bot */ }
  }

  // Báo admin tổng hợp số dư sau trừ
  if (deductSummary.length > 0) {
    let adminMsg = `💸 <b>Trừ quỹ buổi #${session.sessionId}</b> (${emoji} ${session.sessionType.toUpperCase()} ${dateStr})\n─────────────────────\n`;
    for (const s of deductSummary) {
      adminMsg += `• ${s.name}: −${vnd(s.amount)} → còn <b>${vnd(s.newBalance)}</b>\n`;
    }
    for (const adminId of config.ADMIN_IDS) {
      try { await bot.api.sendMessage(adminId, adminMsg, { parse_mode: 'HTML' }); } catch {}
    }
  }
}

/** Parse ngày dạng DD/MM/YYYY hoặc DD.MM.YYYY → YYYY-MM-DD */
function parseViDate(input: string): string | null {
  const normalized = input.replace(/[–—−]/g, '-').trim();
  const match = normalized.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})$/);
  if (!match) return null;
  const [, d, m, y] = match;
  // Dùng parseDate đã import ở đầu file để validate
  return parseDate(`${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`);
}
