import { describe, expect, it } from "vitest"
import { AdbError, checkDeepLink, createAdb, filterLogcat, isPackageId, parseUiDump, shellQuote, textArgument } from "../adb"

describe("quoting", () => {
  it("quotes for the phone's shell", () => {
    expect(shellQuote("a b")).toBe("'a b'")
    expect(shellQuote("it's")).toBe(`'it'\\''s'`)
    expect(shellQuote("$(reboot); rm -rf /")).toBe("'$(reboot); rm -rf /'")
  })
  it("turns a space into %s and keeps text printable ASCII", () => {
    expect(textArgument("hello world")).toBe("'hello%sworld'")
    expect(textArgument("100%")).toBe("'100%25'")
    expect(() => textArgument("привет")).toThrow(AdbError)
    expect(() => textArgument("")).toThrow(AdbError)
    expect(() => textArgument("x".repeat(1001))).toThrow(AdbError)
  })
  it("accepts links with a scheme and nothing that splits the command", () => {
    expect(checkDeepLink(" myapp://home/1 ")).toBe("myapp://home/1")
    expect(checkDeepLink("https://example.com/a?b=1")).toBe("https://example.com/a?b=1")
    expect(() => checkDeepLink("example.com")).toThrow(AdbError)
    expect(() => checkDeepLink("https://a.b/x y")).toThrow(AdbError)
    expect(() => checkDeepLink("https://a.b/\n--es x y")).toThrow(AdbError)
  })
  it("recognizes package ids", () => {
    expect(isPackageId("com.example.app")).toBe(true)
    expect(isPackageId("com.example.app; reboot")).toBe(false)
    expect(isPackageId("single")).toBe(false)
  })
})

const DUMP = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" content-desc="" clickable="false" enabled="true" bounds="[0,0][720,1440]" />
<node index="1" text="Sign in" resource-id="com.x:id/btn" class="android.widget.Button" content-desc="" clickable="true" enabled="true" bounds="[100,200][300,260]" />
<node index="2" text="" resource-id="com.x:id/email" class="android.widget.EditText" content-desc="Email &amp; phone" clickable="true" enabled="false" bounds="[100,300][500,360]" />
<node index="3" text="Title" class="android.widget.TextView" clickable="false" bounds="[0,0][0,0]" />
</hierarchy>`

describe("parseUiDump", () => {
  it("lists named or tappable elements with their centre", () => {
    const elements = parseUiDump(DUMP)
    expect(elements.map((e) => [e.ref, e.role, e.name, e.x, e.y, e.flags])).toEqual([
      ["ref_1", "button", "Sign in", 200, 230, ["tap"]],
      ["ref_2", "edittext", "Email & phone", 300, 330, ["tap", "input", "disabled"]],
    ])
  })
  it("caps the list", () => {
    const many = Array.from({ length: 50 }, (_, i) => `<node text="t${i}" class="a.B" bounds="[0,0][10,10]" />`).join("")
    expect(parseUiDump(many, 10)).toHaveLength(10)
  })
})

describe("filterLogcat", () => {
  const raw = ["--------- beginning of main", "12-03 I/A: one", "12-03 E/B: Exception here", "12-03 I/C: three"].join("\n")
  it("keeps the newest lines and applies the filter", () => {
    expect(filterLogcat(raw, 2)).toEqual(["12-03 E/B: Exception here", "12-03 I/C: three"])
    expect(filterLogcat(raw, 50, "exception")).toEqual(["12-03 E/B: Exception here"])
    expect(filterLogcat(raw, 99999)).toHaveLength(3)
  })
})

describe("createAdb", () => {
  function fake(reply: (args: string[]) => string = () => "") {
    const calls: string[][] = []
    const exec = async (args: string[]) => { calls.push(args); return { stdout: reply(args), stderr: "" } }
    return { adb: createAdb(exec, "c1", { sleep: async () => undefined }), calls }
  }
  it("runs adb in the container with an argument list", async () => {
    const { adb, calls } = fake()
    await adb.tap(10.4, 20.6)
    await adb.key("back")
    await adb.swipe(1, 2, 3, 4, 10)
    expect(calls[0]).toEqual(["exec", "c1", "/opt/android-sdk/platform-tools/adb", "-s", "emulator-5554", "shell", "input", "tap", "10", "21"])
    expect(calls[1]!.slice(-3)).toEqual(["input", "keyevent", "KEYCODE_BACK"])
    expect(calls[2]!.slice(-2)).toEqual(["4", "50"])
  })
  it("quotes a link and refuses a bad package id", async () => {
    const { adb, calls } = fake()
    await adb.openUrl("https://a.b/c?d=1&e=2")
    expect(calls[0]!.at(-1)).toBe("'https://a.b/c?d=1&e=2'")
    await expect(adb.launch("x; reboot")).rejects.toThrow(AdbError)
  })
  it("reports the package the install added", async () => {
    let installed = false
    const { adb } = fake((args) => {
      if (args.includes("install")) { installed = true; return "Performing Streamed Install\nSuccess\n" }
      if (args.includes("list")) return installed ? "package:com.old.app\npackage:com.new.app\n" : "package:com.old.app\n"
      return ""
    })
    expect(await adb.install("/state/inbox/app.apk")).toBe("com.new.app")
  })
  it("fails an install that does not say Success", async () => {
    const { adb } = fake((args) => (args.includes("install") ? "Failure [INSTALL_FAILED_OLDER_SDK]" : ""))
    await expect(adb.install("/state/inbox/app.apk")).rejects.toThrow(/INSTALL_FAILED_OLDER_SDK/)
  })
  it("turns the phone through the emulator's sensor and reports the orientation the screen reached", async () => {
    const { adb, calls } = fake((args) => (args.includes("dumpsys") ? "mViewports=[DisplayViewport{type=INTERNAL, valid=true, orientation=1, logicalFrame=Rect(0, 0 - 1440, 720)}]" : ""))
    expect(await adb.rotate(true)).toBe(true)
    const emu = calls.find((c) => c.includes("emu"))!
    expect(emu.slice(0, 4)).toEqual(["exec", "-e", "HOME=/state/home", "c1"])
    expect(emu.at(-1)).toBe("9.81:0:0")
    const stuck = fake((args) => (args.includes("dumpsys") ? "DisplayViewport{orientation=0}" : ""))
    expect(await stuck.adb.rotate(true)).toBe(false)
  })
  it("only writes screenshots inside /state", async () => {
    const { adb, calls } = fake()
    await adb.screenshot("/state/shot-1.png")
    expect(calls[0]!.slice(2, 4)).toEqual(["sh", "-c"])
    await expect(adb.screenshot("/etc/passwd")).rejects.toThrow(AdbError)
    await expect(adb.screenshot("/state/../x.png")).rejects.toThrow(AdbError)
  })
  it("reads logcat of one app by its pid, and nothing when it is not running", async () => {
    const { adb, calls } = fake((args) => (args.includes("pidof") ? "4242\n" : "x I/T: hello\n"))
    expect(await adb.logcat(10, { packageId: "com.new.app" })).toEqual(["x I/T: hello"])
    expect(calls.at(-1)).toContain("--pid=4242")
    const none = fake(() => "")
    expect(await none.adb.logcat(10, { packageId: "com.new.app" })).toEqual([])
  })
})
