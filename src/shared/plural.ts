/**
 * Russian plural form for a count: plural(5, "файл", "файла", "файлов") -> "файлов".
 * one = 1, 21, 31 (not 11); few = 2-4, 22-24 (not 12-14); many = everything else.
 */
export function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10, mod100 = n % 100
  if (mod10 === 1 && mod100 !== 11) return one
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few
  return many
}
