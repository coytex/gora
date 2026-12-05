/** Strings of structure «logic» stage 2, owner A: what the server returns that the owner reads (headlines, lane names). */
export const structureLogicA = {
  logic: {
    actor: { client: "Client", api: "API", db: "Database" },
    seq: { validate: "check", transaction: "transaction", loop: "for each" },
    headline: {
      empty: "no steps yet",
      allOk: { one: "{count} step · all working", other: "{count} steps · all working" },
      planned: { one: "{count} step planned", other: "{count} steps planned" },
      mixed: { one: "{count} step · {planned} planned", other: "{count} steps · {planned} planned" },
      attention: { one: "{count} needs attention", other: "{count} need attention" },
    },
    rest: "Not in any process",
    siteFiles: "Site files",
    unresolved: "no such path",
  },
}
