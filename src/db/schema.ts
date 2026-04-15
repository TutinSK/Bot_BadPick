import {
  sqliteTable,
  integer,
  text,
  real,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const users = sqliteTable('users', {
  userId: integer('user_id').primaryKey(),
  username: text('username'),
  fullName: text('full_name').notNull(),
  isAdmin: integer('is_admin').notNull().default(0),
  isBanned: integer('is_banned').notNull().default(0),
  balance: real('balance').notNull().default(0),
  joinedAt: text('joined_at')
    .notNull()
    .default(sql`(datetime('now', 'localtime'))`),
});

export const sessions = sqliteTable('sessions', {
  sessionId: integer('session_id').primaryKey({ autoIncrement: true }),
  sessionType: text('session_type').notNull(), // 'cau' | 'pick'
  sessionDate: text('session_date').notNull(), // 'YYYY-MM-DD'
  sessionTime: text('session_time'),           // 'HH:MM' (nullable)
  maxSlots: integer('max_slots').notNull(),
  venue: text('venue'),
  status: text('status').notNull().default('open'), // 'open' | 'finalized' | 'calculated'
  totalCost: real('total_cost'),
  shuttleCost: real('shuttle_cost'),         // Chi phí cầu/bóng riêng
  shuttleBuyerId: integer('shuttle_buyer_id'), // Người mua cầu/bóng
  costPerPerson: real('cost_per_person'),
  messageId: integer('message_id'), // Telegram message ID trong group
  chatId: integer('chat_id'), // Group chat ID
  createdBy: integer('created_by').notNull(),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(datetime('now', 'localtime'))`),
});

export const registrations = sqliteTable(
  'registrations',
  {
    regId: integer('reg_id').primaryKey({ autoIncrement: true }),
    sessionId: integer('session_id').notNull(),
    userId: integer('user_id').notNull(),
    voteOrder: integer('vote_order').notNull(),
    status: text('status').notNull().default('registered'), // 'registered' | 'cancelled' | 'finalized'
    registeredAt: text('registered_at')
      .notNull()
      .default(sql`(datetime('now', 'localtime'))`),
    cancelledAt: text('cancelled_at'),
    addedByAdmin: integer('added_by_admin').notNull().default(0),
    guestCount: integer('guest_count').notNull().default(0),
  },
  (table) => ({
    uniqueSessionUser: uniqueIndex('unique_session_user').on(
      table.sessionId,
      table.userId
    ),
  })
);

export const payments = sqliteTable(
  'payments',
  {
    paymentId: integer('payment_id').primaryKey({ autoIncrement: true }),
    sessionId: integer('session_id').notNull(),
    userId: integer('user_id').notNull(),
    amount: real('amount').notNull(),
    status: text('status').notNull().default('pending'), // 'pending' | 'transferred' | 'confirmed'
    transferredAt: text('transferred_at'),
    confirmedAt: text('confirmed_at'),
    confirmedBy: integer('confirmed_by'),
  },
  (table) => ({
    uniquePaymentSessionUser: uniqueIndex('unique_payment_session_user').on(
      table.sessionId,
      table.userId
    ),
  })
);

export const kvStore = sqliteTable('kv_store', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

// TypeScript types
export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;
export type Registration = typeof registrations.$inferSelect;
export type NewRegistration = typeof registrations.$inferInsert;
export type Payment = typeof payments.$inferSelect;
export type NewPayment = typeof payments.$inferInsert;
