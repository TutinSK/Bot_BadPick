import { Context, NextFunction } from 'grammy';
import { db } from '../db';
import { users } from '../db/schema';
import { eq } from 'drizzle-orm';

export async function adminOnly(
  ctx: Context,
  next: NextFunction
): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) {
    await ctx.reply('Không thể xác định người dùng.');
    return;
  }
  const user = db.select().from(users).where(eq(users.userId, userId)).get();
  if (!user) {
    await ctx.reply(
      '⛔ Bạn chưa đăng ký. Dùng /start trước.'
    );
    return;
  }
  if (user.isBanned) {
    await ctx.reply('⛔ Tài khoản của bạn đã bị chặn.');
    return;
  }
  if (!user.isAdmin) {
    await ctx.reply('⛔ Bạn không có quyền thực hiện lệnh này.');
    return;
  }
  return next();
}

export async function registeredOnly(
  ctx: Context,
  next: NextFunction
): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) {
    await ctx.reply('Không thể xác định người dùng.');
    return;
  }
  const user = db.select().from(users).where(eq(users.userId, userId)).get();
  if (!user) {
    await ctx.reply('Vui lòng dùng /start để đăng ký trước!');
    return;
  }
  if (user.isBanned) {
    await ctx.reply('⛔ Tài khoản của bạn đã bị chặn.');
    return;
  }
  return next();
}
