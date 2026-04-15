import 'dotenv/config';

function required(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`Thiếu biến môi trường bắt buộc: ${key}`);
  return value;
}

export const config = {
  BOT_TOKEN: required('BOT_TOKEN'),
  ADMIN_IDS: (process.env.ADMIN_IDS || '')
    .split(',')
    .map((id) => parseInt(id.trim()))
    .filter((id) => !isNaN(id)),
  DB_PATH: process.env.DB_PATH || './data/badminton.db',
  TIMEZONE: process.env.TIMEZONE || 'Asia/Ho_Chi_Minh',
  GROUP_CHAT_ID: process.env.GROUP_CHAT_ID
    ? parseInt(process.env.GROUP_CHAT_ID)
    : null,
  LOG_LEVEL: process.env.LOG_LEVEL || 'info',
  MAX_CAU: 10,
  MAX_PICK: 8,
} as const;
