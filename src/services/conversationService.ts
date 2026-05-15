/** State machine đơn giản lưu trong memory để xử lý flow hỏi từng bước */

export type ConvState =
  | { step: 'new_session_date'; sessionType: 'cau' | 'pick' }
  | { step: 'new_session_time'; sessionType: 'cau' | 'pick'; sessionDate: string }
  | { step: 'new_session_venue'; sessionType: 'cau' | 'pick'; sessionDate: string; sessionTime: string | null }
  | { step: 'new_session_max'; sessionType: 'cau' | 'pick'; sessionDate: string; sessionTime: string | null; venue: string | null }
  | { step: 'set_cost_amount'; sessionId: number }
  | { step: 'topup_amount'; target: 'all' | number }
  | { step: 'register_guests'; sessionId: number; maxGuests: number }
  | { step: 'remind_fund_amount' }
  | { step: 'deduct_amount'; target: number }
  | { step: 'broadcast_message'; target: 'all' | number }
  | { step: 'edit_session_date'; sessionId: number }
  | { step: 'edit_session_time'; sessionId: number }
  | { step: 'edit_session_venue'; sessionId: number }
  | { step: 'edit_session_maxslots'; sessionId: number };

// userId → state hiện tại
const states = new Map<number, ConvState>();

export function getState(userId: number): ConvState | undefined {
  return states.get(userId);
}

export function setState(userId: number, state: ConvState): void {
  states.set(userId, state);
}

export function clearState(userId: number): void {
  states.delete(userId);
}

export function hasState(userId: number): boolean {
  return states.has(userId);
}
