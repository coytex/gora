import { describe, expect, it } from "vitest"
import { parseBoardShareUrl } from "./remote-share"

describe("parseBoardShareUrl", () => {
  it("preserves HTTPS origin and explicit non-standard port", () => {
    expect(parseBoardShareUrl(
      "https://crm.lan:3000/boards/v1/boards/board_123?access=secret#ignored",
    )).toEqual({
      origin: "https://crm.lan:3000",
      boardId: "board_123",
      accessToken: "secret",
      normalizedUrl: "https://crm.lan:3000/boards/v1/boards/board_123",
    })
  })

  it("allows plain HTTP only for loopback development servers", () => {
    expect(parseBoardShareUrl(
      "http://localhost:3000/boards/v1/boards/board_123",
    ).origin).toBe("http://localhost:3000")
    expect(parseBoardShareUrl(
      "http://127.0.0.1:3000/boards/v1/boards/board_123",
    ).origin).toBe("http://127.0.0.1:3000")
    expect(() => parseBoardShareUrl(
      "http://crm.lan:3000/boards/v1/boards/board_123?access=secret",
    )).toThrow(/HTTPS/u)
  })

  it.each([
    "ftp://crm.example/boards/v1/boards/board_123",
    "https:///boards/v1/boards/board_123",
    "https://crm.example/boards/v1/boards/board_123/extra",
    "https://crm.example/boards/v1/boards/not valid",
    " https://crm.example/boards/v1/boards/board_123",
    "https://user@crm.example/boards/v1/boards/board_123",
  ])("rejects invalid share URL %s", (url) => {
    expect(() => parseBoardShareUrl(url)).toThrow()
  })
})
