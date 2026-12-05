import { describe, expect, it } from "vitest"
import { parseNativeMounts } from "../native-mount"

describe("native mount table", () => {
  it("decodes mount table escapes without accepting another filesystem or endpoint", () => {
    expect(
      parseNativeMounts(
        "http://127.0.0.1:24845/ on /tmp/Gora\\040Drive (webdav, nodev, nosuid)\n/dev/disk on / (apfs, local)",
      ),
    ).toEqual([
      {
        source: "http://127.0.0.1:24845/",
        mountPoint: "/tmp/Gora Drive",
        filesystem: "webdav",
      },
      { source: "/dev/disk", mountPoint: "/", filesystem: "apfs" },
    ])
  })
})
