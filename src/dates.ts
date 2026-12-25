const pad = (value: number, size: number) => String(value).padStart(size, "0");

function daysIn(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

const parts = (text: string) => text.split("-").map(Number) as [number, number, number];

export const isPeriod = (text: string): boolean => /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(text);

export function isDate(text: string): boolean {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(text) || !isPeriod(text.slice(0, 7))) return false;
  const [year, month, day] = parts(text);
  return day >= 1 && day <= daysIn(year, month);
}

export const periodOf = (date: string): string => date.slice(0, 7);

export function lastDay(period: string): string {
  const [year, month] = parts(period);
  return `${period}-${daysIn(year, month)}`;
}

export function nextPeriod(period: string): string {
  const [year, month] = parts(period);
  return month === 12 ? `${pad(year + 1, 4)}-01` : `${pad(year, 4)}-${pad(month + 1, 2)}`;
}

/** First month of the fiscal year that contains `period`. */
export function fiscalYearStart(period: string, startMonth: number): string {
  const [year, month] = parts(period);
  return `${pad(month >= startMonth ? year : year - 1, 4)}-${pad(startMonth, 2)}`;
}
