import { describe, expect, it } from "vitest"
import { assessQuestionRisk, isPlanModeExit, getQuestionRouting, isQuestionRouting, questionRoutingContextLine, routeQuestion, setQuestionRouting } from "../question-risk"

const ask = (question: string, options: string[] = []) => [{ question, header: "Q", options: options.map((label) => ({ label, description: "" })) }]

/** A tiny key/value stand-in for the profile's hub_runtime table. */
function fakeKv() {
  const store = new Map<string, string>()
  return {
    store,
    prepare(sql: string) {
      return {
        get: (key: unknown) => (sql.startsWith("SELECT") && store.has(String(key)) ? { value: store.get(String(key)) } : undefined),
        all: () => [],
        run: (...params: unknown[]) => { store.set(String(params[0]), String(params[1])) },
      }
    },
  }
}

describe("question risk rules", () => {
  it.each([
    ["Should I buy the paid plan for the API?", "money"],
    ["Delete the old uploads folder?", "delete"],
    ["Publish the release to production now?", "publish"],
    ["I need the API key for the payment provider", "credentials"],
    ["This migration cannot be undone. Continue?", "irreversible"],
    ["Удалить таблицу пользователей?", "delete"],
    ["Оплатить подписку на сервис?", "money"],
    ["Опубликовать сайт?", "publish"],
    ["Нужен пароль от админки", "credentials"],
  ])("sends %j to the owner (%s)", (text, rule) => {
    const route = routeQuestion(ask(text))
    expect(route.to).toBe("owner")
    expect(route.risk).toBe("high")
    expect(route.reasons).toContain(rule)
  })

  it("reads the options and the header too", () => {
    expect(routeQuestion([{ question: "How to proceed?", options: [{ label: "Drop the database", description: "" }, { label: "Keep it", description: "" }] }]).to).toBe("owner")
  })

  it.each([
    "Which test runner should I use: vitest or jest?",
    "Use tabs or spaces in the new file?",
    "Rename the helper to formatDate?",
    "Какой отступ использовать в новом файле?",
  ])("leaves the technical question %j to the main agent", (text) => {
    expect(routeQuestion(ask(text))).toEqual({ to: "main", risk: "normal", reasons: [] })
  })

  it("believes an agent that calls its own question high-risk, never one that calls it low", () => {
    expect(routeQuestion(ask("Which color?"), { declared: { risk: "high" } }).to).toBe("owner")
    expect(routeQuestion(ask("Delete everything?"), { declared: { risk: "low" } }).to).toBe("owner")
  })

  it("«always ask me» sends every question to the owner", () => {
    const route = routeQuestion(ask("Tabs or spaces?"), { routing: "always-owner" })
    expect(route.to).toBe("owner")
    expect(route.reasons).toContain("owner_policy")
  })

  it("assessQuestionRisk lists every rule that fired", () => {
    expect(assessQuestionRisk(ask("Pay to delete the account")).reasons.sort()).toEqual(["delete", "money"])
  })

  it("stores the policy per project over the global one", () => {
    const sqlite = fakeKv()
    expect(getQuestionRouting("chat-a", sqlite)).toBe("main-first")
    setQuestionRouting("always-owner", undefined, sqlite)
    expect(getQuestionRouting("chat-a", sqlite)).toBe("always-owner")
    setQuestionRouting("main-first", "chat-a", sqlite)
    expect(getQuestionRouting("chat-a", sqlite)).toBe("main-first")
    expect(getQuestionRouting("chat-b", sqlite)).toBe("always-owner")
    expect(() => setQuestionRouting("nope" as never, undefined, sqlite)).toThrow(/Unknown question routing/)
  })
})

describe("«autonomous» mode", () => {
  it("keeps every stored value valid and accepts the new one", () => {
    for (const value of ["main-first", "always-owner", "autonomous"]) expect(isQuestionRouting(value)).toBe(true)
    expect(isQuestionRouting("nope")).toBe(false)
  })

  it("sends everything to the main agent, the hard-rule questions too, keeping the risk for it to read", () => {
    expect(routeQuestion(ask("Tabs or spaces?"), { routing: "autonomous" })).toEqual({ to: "main", risk: "normal", reasons: [] })
    const money = routeQuestion(ask("Should I buy the paid plan?"), { routing: "autonomous" })
    expect(money).toMatchObject({ to: "main", risk: "high", reasons: ["money"] })
    expect(routeQuestion(ask("Delete the uploads folder?"), { routing: "autonomous", declared: { risk: "high" } }).to).toBe("main")
  })

  it("the context line names the active mode", () => {
    expect(questionRoutingContextLine("autonomous")).toMatch(/^Question mode: AUTONOMOUS.*ask_owner only for .*password/)
    expect(questionRoutingContextLine("main-first")).toMatch(/^Question mode: MAIN AGENT FIRST/)
    expect(questionRoutingContextLine("always-owner")).toMatch(/^Question mode: ALWAYS ASK THE OWNER/)
  })
})

describe("plan mode exit is a technical question (the lead answers it)", () => {
  const planBody = "## Plan\n1. Fix the payment page copy and delete the unused invoice stub. Spend no money.\n2. Run tests."
  it("an ACP request to restore the previous mode is normal whatever the plan text says", () => {
    const questions = ask(planBody, ["Yes, restore previous mode (auto)", "Yes, and auto-accept edits", "Yes, and manually approve edits"])
    expect(assessQuestionRisk(questions)).toEqual({ risk: "normal", reasons: [] })
    expect(routeQuestion(questions, { routing: "main-first" })).toMatchObject({ to: "main", risk: "normal" })
  })
  it("an approve-the-plan question is normal too, but an agent that declares it high-risk is believed", () => {
    expect(assessQuestionRisk(ask("Ready to implement? Approve the plan.", ["Yes", "No"]))).toEqual({ risk: "normal", reasons: [] })
    expect(assessQuestionRisk(ask("Ready to implement?", ["Yes", "No"]), { risk: "high" }).risk).toBe("high")
  })
  it("a risky question that only says «ready to implement» or has an Exit plan mode option is not a plan exit", () => {
    expect(assessQuestionRisk(ask("Ready to implement? Charge the customer's credit card $500 and drop the production database", ["Yes", "No"])).reasons).toEqual(expect.arrayContaining(["money", "irreversible"]))
    expect(assessQuestionRisk(ask("Charge the customer's credit card now?", ["Exit plan mode", "Yes"])).reasons).toContain("money")
    expect(isPlanModeExit(ask("x", ["Yes", "No"]))).toBe(false)
  })
  it("an ordinary question about payments is still the owner's", () => {
    expect(assessQuestionRisk(ask("Charge the customer's credit card now?", ["Yes", "No"])).reasons).toContain("money")
  })
})
