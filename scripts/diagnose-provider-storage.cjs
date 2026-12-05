const { app, BrowserWindow } = require("electron")
const { join } = require("node:path")

app.setName("Gora")
app.setPath(
  "userData",
  join(app.getPath("appData"), "gora-desktop"),
)

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      partition: "persist:main",
      contextIsolation: true,
      sandbox: false,
    },
  })
  await window.loadFile(
    "/Applications/Gora.app/Contents/Resources/app.asar/out/renderer/index.html",
  )
  const result = await window.webContents.executeJavaScript(`
    (() => {
      const raw = localStorage.getItem("cursor:api-key")
      let value = ""
      try { value = raw === null ? "" : JSON.parse(raw) } catch {}
      return {
        recordExists: raw !== null,
        configured: typeof value === "string" && value.trim().length > 0,
      }
    })()
  `)
  console.log(JSON.stringify(result))
  app.exit(0)
})
