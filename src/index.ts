import { Bot } from 'grammy';
import { config } from './config';
import { registerAllHandlers } from './handlers';
import { setupScheduler } from './services/schedulerService';

// DB init (side-effect import — tạo tables nếu chưa có)
import './db';

async function main(): Promise<void> {
  const bot = new Bot(config.BOT_TOKEN);

  // Đăng ký tất cả handlers
  registerAllHandlers(bot);

  // Khởi động scheduler thứ 6
  setupScheduler(bot);

  // Set command menu
  await bot.api.setMyCommands([
    { command: 'start', description: 'Đăng ký / xem bàn phím' },
    { command: 'menu', description: 'Khôi phục bàn phím nút bấm' },
    { command: 'sessions', description: 'Xem các buổi đang mở' },
    { command: 'mypayments', description: 'Xem công nợ của tôi' },
    { command: 'paid', description: 'Báo đã chuyển khoản' },
    { command: 'help', description: 'Hướng dẫn sử dụng' },
    { command: 'createtestusers', description: '(Admin) Tạo 10 user test' },
  ]);

  // Start bot
  await bot.start({
    onStart: (info) => {
      console.log(`✅ Bot khởi động: @${info.username}`);
      console.log(`👥 Admin IDs: ${config.ADMIN_IDS.join(', ') || '(chưa cấu hình)'}`);
      console.log(`📦 DB: ${config.DB_PATH}`);
      if (config.GROUP_CHAT_ID) {
        console.log(`💬 Group: ${config.GROUP_CHAT_ID}`);
      }
    },
  });
}

main().catch((e) => {
  console.error('Fatal error:', e);
  process.exit(1);
});
