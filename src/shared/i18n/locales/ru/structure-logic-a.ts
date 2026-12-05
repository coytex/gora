/** Strings of structure «logic» stage 2, owner A: what the server returns that the owner reads (headlines, lane names). */
export const structureLogicA = {
  logic: {
    actor: { client: "Клиент", api: "API", db: "БД" },
    seq: { validate: "проверка", transaction: "транзакция", loop: "для каждого" },
    headline: {
      empty: "пока без шагов",
      allOk: { one: "{count} шаг · всё работает", few: "{count} шага · всё работает", many: "{count} шагов · всё работает", other: "{count} шагов · всё работает" },
      planned: { one: "{count} шаг в планах", few: "{count} шага в планах", many: "{count} шагов в планах", other: "{count} шагов в планах" },
      mixed: { one: "{count} шаг · {planned} в планах", few: "{count} шага · {planned} в планах", many: "{count} шагов · {planned} в планах", other: "{count} шагов · {planned} в планах" },
      attention: { one: "{count} требует внимания", few: "{count} требуют внимания", many: "{count} требуют внимания", other: "{count} требуют внимания" },
    },
    rest: "Не вошло в процессы",
    siteFiles: "Файлы сайта",
    unresolved: "нет такого пути",
  },
}
