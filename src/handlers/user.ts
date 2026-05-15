import { Bot, InlineKeyboard } from 'grammy';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { users, sessions } from '../db/schema';
import { registeredOnly } from '../utils/middleware';
import { config } from '../config';
import * as sessionService from '../services/sessionService';
import * as paymentService from '../services/paymentService';
import {
  formatSessionMessage,
  formatMyPayments,
  formatDate,
  sessionTypeEmoji,
} from '../utils/formatters';
import {
  sessionKeyboard,
  paymentSessionsKeyboard,
} from '../keyboards/inline';
import { userKeyboard, adminKeyboard } from '../keyboards/reply';

/** Gửi tin nhắn vào private chat. Nếu đang ở group thì nhắc user mở DM. */
async function sendPrivate(
  ctx: any,
  bot: Bot,
  text: string,
  options?: object
): Promise<boolean> {
  if (ctx.chat?.type === 'private') {
    await ctx.reply(text, options ?? {});
    return true;
  }
  try {
    await bot.api.sendMessage(ctx.from!.id, text, options ?? {});
    return true;
  } catch {
    // User chưa start bot → nhắc mở DM
    const me = await bot.api.getMe();
    await ctx.reply('💬 Vui lòng mở chat riêng với bot để xem thông tin.', {
      reply_markup: new InlineKeyboard().url('💬 Mở chat', `https://t.me/${me.username}`),
    });
    return false;
  }
}

export function registerUserHandlers(bot: Bot): void {
  // ─── /start ───────────────────────────────────────────────────
  bot.command('start', async (ctx) => {
    const tgUser = ctx.from;
    if (!tgUser) return;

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

    // Kiểm tra sau khi upsert — nếu bị ban thì chặn
    const savedUser = db.select().from(users).where(eq(users.userId, tgUser.id)).get();
    if (savedUser?.isBanned) {
      await ctx.reply('⛔ Tài khoản của bạn đã bị chặn. Liên hệ admin để được hỗ trợ.');
      return;
    }

    const isAdmin = config.ADMIN_IDS.includes(tgUser.id);
    let msg = `🏸 Chào <b>${fullName}</b>! Đã đăng ký thành công.\n\n`;
    msg += isAdmin
      ? '🔑 Bạn là <b>admin</b>. Dùng các nút bên dưới để quản lý buổi chơi.'
      : 'Dùng các nút bên dưới để đăng ký buổi và kiểm tra công nợ.';

    await ctx.reply(msg, {
      parse_mode: 'HTML',
      reply_markup: isAdmin ? adminKeyboard : userKeyboard,
    });
  });

  // ─── /menu (khôi phục bàn phím) ──────────────────────────────
  bot.command('menu', async (ctx) => {
    const tgUser = ctx.from;
    if (!tgUser) return;
    const user = db.select().from(users).where(eq(users.userId, tgUser.id)).get();
    const isAdmin = user?.isAdmin === 1;
    const { clearState } = await import('../services/conversationService');
    clearState(tgUser.id);
    await ctx.reply('Bàn phím đã được khôi phục.', {
      reply_markup: isAdmin ? adminKeyboard : userKeyboard,
    });
  });

  // ─── /help ────────────────────────────────────────────────────
  bot.command('help', async (ctx) => {
    const tgUser = ctx.from;
    const user = tgUser
      ? db.select().from(users).where(eq(users.userId, tgUser.id)).get()
      : null;
    const isAdmin = user?.isAdmin === 1;

    let msg = `📖 <b>HƯỚNG DẪN SỬ DỤNG BOT</b>\n\n`;
    msg += `<b>Lệnh người dùng:</b>\n`;
    msg += `/sessions — Xem các buổi đang mở\n`;
    msg += `/mystatus — Lịch đăng ký của bạn\n`;
    msg += `/mypayments — Công nợ của bạn\n`;
    msg += `/paid — Báo đã chuyển khoản\n\n`;

    if (isAdmin) {
      msg += `<b>Lệnh admin:</b>\n`;
      msg += `/newsession &lt;cau|pick&gt; &lt;YYYY-MM-DD&gt; [tên sân] — Tạo buổi\n`;
      msg += `/finalize &lt;id&gt; — Chốt danh sách\n`;
      msg += `/addplayer &lt;session_id&gt; &lt;user_id&gt; — Thêm người\n`;
      msg += `/removeplayer &lt;session_id&gt; &lt;user_id&gt; — Xóa người\n`;
      msg += `/setcost &lt;id&gt; &lt;số tiền&gt; — Nhập chi phí\n`;
      msg += `/calculate &lt;id&gt; — Tính tiền thủ công\n`;
      msg += `/paymentstatus &lt;id&gt; — Thống kê thanh toán\n`;
      msg += `/confirmpayment &lt;session_id&gt; &lt;user_id&gt; — Xác nhận CK\n`;
      msg += `/friday — Trigger tổng kết thứ 6\n`;
      msg += `/listusers — Danh sách users\n`;
      msg += `/makeadmin &lt;user_id&gt; — Cấp quyền admin\n`;
    }

    await sendPrivate(ctx, bot, msg, { parse_mode: 'HTML' });
  });

  // ─── /sessions ────────────────────────────────────────────────
  bot.command('sessions', registeredOnly, async (ctx) => {
    const tgUser = ctx.from!;
    const user = db.select().from(users).where(eq(users.userId, tgUser.id)).get();
    const isAdmin = user?.isAdmin === 1;

    const viewSessions = isAdmin
      ? sessionService.getAllSessions()
      : sessionService.getOpenSessions();

    if (viewSessions.length === 0) {
      await sendPrivate(ctx, bot, '📋 Hiện không có buổi nào.');
      return;
    }

    const isPrivate = ctx.chat?.type === 'private';
    const showDelete = isAdmin && isPrivate;

    for (const session of viewSessions) {
      const count = sessionService.getRegisteredCount(session.sessionId);
      const players = sessionService.getRegisteredPlayers(session.sessionId, ['registered', 'finalized']);
      const names = players.map((p) => p.user.fullName + (p.reg.guestCount ? ` +${p.reg.guestCount}` : ''));
      const msg = formatSessionMessage(session, names, count);
      const isRegistered = sessionService.isUserRegistered(session.sessionId, tgUser.id);

      let kb;
      if (session.status === 'open') {
        kb = sessionKeyboard(session.sessionId, isRegistered, showDelete);
      } else if (showDelete) {
        kb = new InlineKeyboard().text('🗑️ Xóa buổi này', `delete_select:${session.sessionId}`);
      }

      await sendPrivate(ctx, bot, msg, { parse_mode: 'HTML', reply_markup: kb });
    }
  });

  // ─── /mystatus ────────────────────────────────────────────────
  bot.command('mystatus', registeredOnly, async (ctx) => {
    const userId = ctx.from!.id;
    const openSessions = sessionService.getOpenSessions();

    if (openSessions.length === 0) {
      await sendPrivate(ctx, bot, '📋 Hiện không có buổi nào đang mở.');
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

    await sendPrivate(ctx, bot, msg, { parse_mode: 'HTML' });
  });

  // ─── /mypayments ─────────────────────────────────────────────
  bot.command('mypayments', registeredOnly, async (ctx) => {
    const userId = ctx.from!.id;
    const allPayments = paymentService.getAllUserPayments(userId);
    const msg = formatMyPayments(allPayments);
    await sendPrivate(ctx, bot, msg, { parse_mode: 'HTML' });
  });

  // ─── /paid ───────────────────────────────────────────────────
  bot.command('paid', registeredOnly, async (ctx) => {
    const userId = ctx.from!.id;
    const pending = paymentService.getPendingPayments(userId);

    if (pending.length === 0) {
      await sendPrivate(ctx, bot, '✅ Bạn không có khoản nào cần chuyển khoản!');
      return;
    }

    const kb = paymentSessionsKeyboard(
      pending.map((p) => ({
        sessionId: p.sessionId,
        sessionType: p.sessionType,
        sessionDate: p.sessionDate,
        amount: p.amount,
      }))
    );

    await sendPrivate(ctx, bot, '💸 Chọn buổi bạn muốn báo đã chuyển khoản:', { reply_markup: kb });
  });
}
