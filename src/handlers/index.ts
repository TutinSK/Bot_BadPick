import { Bot, GrammyError, HttpError } from 'grammy';
import { registerUserHandlers } from './user';
import { registerAdminHandlers } from './admin';
import { registerCallbackHandlers } from './callbacks';
import { registerMessageHandlers } from './messages';

export function registerAllHandlers(bot: Bot): void {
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
