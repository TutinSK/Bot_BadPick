import { Bot, GrammyError, HttpError } from 'grammy';
import { registerUserHandlers } from './user';
import { registerAdminHandlers } from './admin';
import { registerCallbackHandlers } from './callbacks';
import { registerMessageHandlers } from './messages';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { users } from '../db/schema';

const HARD_BANNED_USER_IDS = new Set<number>([
  1184990827,
]);

export function registerAllHandlers(bot: Bot): void {
  // Chặn im lặng toàn cục: danh sách cứng + cờ ban trong DB.
  bot.use(async (ctx, next) => {
    const userId = ctx.from?.id;
    if (!userId) {
      await next();
      return;
    }

    const isHardBanned = HARD_BANNED_USER_IDS.has(userId);
    const dbUser = db.select().from(users).where(eq(users.userId, userId)).get();
    const isDbBanned = !!dbUser?.isBanned;

    if (isHardBanned || isDbBanned) {
      if (ctx.callbackQuery) {
        await ctx.answerCallbackQuery().catch(() => {});
      }
      return;
    }
    await next();
  });

  registerUserHandlers(bot);
  registerAdminHandlers(bot);
  registerCallbackHandlers(bot);
  registerMessageHandlers(bot);

  // Error handler
  bot.catch((err) => {
    const ctx = err.ctx;
    const e = err.error;

    if (e instanceof GrammyError) {
      console.error(`[Bot] Telegram API error (${ctx.update.update_id}):`, e.description);
      if (e.error_code === 403) return; // Bot bị block — bỏ qua
    } else if (e instanceof HttpError) {
      console.error('[Bot] HTTP error:', e);
    } else {
      console.error('[Bot] Unknown error:', e);
    }

    // Cố gắng notify user
    ctx.reply('Đã có lỗi xảy ra, vui lòng thử lại sau.').catch(() => {});
  });
}
