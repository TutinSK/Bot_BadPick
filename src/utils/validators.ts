/** Chuẩn hóa dấu gạch ngang — điện thoại hay tự đổi – (en-dash) hoặc — (em-dash) */
function normalizeDashes(input: string): string {
  return input.replace(/[–—−]/g, '-');
}

/** Kiểm tra và trả về ngày hợp lệ, hoặc null */
export function parseDate(input: string): string | null {
  const normalized = normalizeDashes(input).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return null;
  input = normalized;
  const [year, month, day] = input.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() + 1 !== month ||
    date.getDate() !== day
  )
    return null;
  return input;
}

/** Kiểm tra session type */
export function parseSessionType(input: string): 'cau' | 'pick' | null {
  const lower = input.toLowerCase();
  if (lower === 'cau') return 'cau';
  if (lower === 'pick') return 'pick';
  return null;
}

/** Parse giờ → HH:MM hoặc null. Chấp nhận: 7:00 / 07:00 / 7h / 7h30 / 7.30 */
export function parseTime(input: string): string | null {
  const s = input.trim().toLowerCase();
  // Thử các dạng: HH:MM, HH.MM, HHhMM, H, HH
  const match = s.match(/^(\d{1,2})(?:[:.h](\d{0,2}))?$/);
  if (!match) return null;
  const h = parseInt(match[1]);
  const m = match[2] !== undefined && match[2] !== '' ? parseInt(match[2]) : 0;
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Parse số tiền (chấp nhận 450000 hoặc 450,000) */
export function parseAmount(input: string): number | null {
  const cleaned = input.replace(/,/g, '').trim();
  const amount = parseFloat(cleaned);
  if (isNaN(amount) || amount <= 0) return null;
  return amount;
}
