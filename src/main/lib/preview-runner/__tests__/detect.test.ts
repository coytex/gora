import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { detectPreview, type Detection } from "../detect"
import { expandArgv, validateRecipe } from "../recipe"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A project folder from `{ path: content }`. */
function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "gora-detect-"))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

const pkg = (value: Record<string, unknown>) => JSON.stringify(value)
const uv = { python: { uv: true, venv: false } }
const venv = { python: { uv: false, venv: true } }
const bare = { python: { uv: false, venv: false } }

function recipeOf(detection: Detection) {
  if (detection.kind !== "recipe") throw new Error(`expected a recipe, got ${JSON.stringify(detection)}`)
  return detection
}

/** The command the runner would run with port 5301. */
const argvOf = (detection: Detection) => expandArgv(recipeOf(detection).recipe.command, { port: 5301 })

describe("node stacks", () => {
  it("vite with npm: the dev script with vite's own port and host flags", async () => {
    const root = project({ "package.json": pkg({ scripts: { dev: "vite" }, devDependencies: { vite: "^6" } }), "package-lock.json": "{}" })
    const found = recipeOf(await detectPreview(root))
    expect(found.source).toBe("stack")
    expect(found.recipe.label).toBe("Vite")
    expect(argvOf(found)).toEqual(["npm", "run", "dev", "--", "--port", "5301", "--host", "127.0.0.1", "--strictPort"])
    expect(found.recipe.install).toEqual([{ command: ["npm", "install", "--no-audit", "--no-fund"] }])
    expect(found.recipe.installUnless).toBe("node_modules")
    await expect(validateRecipe(found.recipe, root)).resolves.toBeTruthy()
  })

  it("takes the package manager from the lockfile: pnpm, yarn, bun", async () => {
    const files = { "package.json": pkg({ scripts: { dev: "vite" } }) }
    expect(argvOf(await detectPreview(project({ ...files, "pnpm-lock.yaml": "" })))).toEqual(["pnpm", "run", "dev", "--port", "5301", "--host", "127.0.0.1", "--strictPort"])
    expect(argvOf(await detectPreview(project({ ...files, "yarn.lock": "" })))[0]).toBe("yarn")
    expect(argvOf(await detectPreview(project({ ...files, "yarn.lock": "" })))[1]).toBe("dev")
    expect(argvOf(await detectPreview(project({ ...files, "bun.lock": "" })))).toEqual(["bun", "run", "dev", "--port", "5301", "--host", "127.0.0.1", "--strictPort"])
    const declared = await detectPreview(project({ "package.json": pkg({ scripts: { dev: "vite" }, packageManager: "pnpm@9.1.0" }) }))
    expect(argvOf(declared)[0]).toBe("pnpm")
  })

  it.each([
    ["next", { dev: "next dev" }, ["-p", "5301", "-H", "127.0.0.1"], "Next.js"],
    ["nuxt", { dev: "nuxt dev" }, ["--port", "5301", "--host", "127.0.0.1"], "Nuxt"],
    ["astro", { dev: "astro dev" }, ["--port", "5301", "--host", "127.0.0.1"], "Astro"],
    ["sveltekit", { dev: "vite dev" }, ["--port", "5301", "--host", "127.0.0.1", "--strictPort"], "Vite"],
    ["remix", { dev: "remix vite:dev" }, ["--port", "5301", "--host", "127.0.0.1", "--strictPort"], "Vite"],
    ["angular", { start: "ng serve" }, ["--port", "5301", "--host", "127.0.0.1"], "Angular"],
  ])("%s", async (_name, scripts, flags, label) => {
    const found = recipeOf(await detectPreview(project({ "package.json": pkg({ scripts }), "package-lock.json": "{}" })))
    expect(found.recipe.label).toBe(label)
    expect(argvOf(found).slice(-flags.length)).toEqual(flags)
    expect(argvOf(found).slice(0, 2)).toEqual(["npm", "run"])
  })

  it("create-react-app and a plain node server take the port from env", async () => {
    const cra = recipeOf(await detectPreview(project({ "package.json": pkg({ scripts: { start: "react-scripts start" }, dependencies: { "react-scripts": "5" } }), "package-lock.json": "{}" })))
    expect(cra.recipe.label).toBe("Create React App")
    expect(argvOf(cra)).toEqual(["npm", "run", "start"])
    expect(cra.recipe.env).toEqual(["PORT", "HOST", "HOSTNAME"])
  })

  it("expo prefers its web script", async () => {
    const found = recipeOf(await detectPreview(project({ "package.json": pkg({ scripts: { start: "expo start", web: "expo start --web" }, dependencies: { expo: "52" } }), "package-lock.json": "{}" })))
    expect(argvOf(found)).toEqual(["npm", "run", "web", "--", "--port", "5301"])
  })

  it("expo without a web script: its start gets --web", async () => {
    const found = await detectPreview(project({ "package.json": pkg({ scripts: { start: "expo start" }, dependencies: { expo: "52", "react-native": "0.76" } }), "package-lock.json": "{}" }))
    expect(argvOf(found)).toEqual(["npm", "run", "start", "--", "--web", "--port", "5301"])
  })

  it("a bare React Native app uses its react-native-web preview script, never Metro", async () => {
    const web = recipeOf(await detectPreview(project({ "package.json": pkg({ scripts: { start: "react-native start", "preview:ui": "vite --host 127.0.0.1 --port 3112" }, dependencies: { "react-native": "0.87", "react-native-web": "0.21" }, devDependencies: { vite: "6" } }), "package-lock.json": "{}" })))
    expect(web.recipe.command.slice(0, 3)).toEqual(["npm", "run", "preview:ui"])
    const metroOnly = await detectPreview(project({ "package.json": pkg({ scripts: { start: "react-native start", android: "react-native run-android" }, dependencies: { "react-native": "0.87" } }), "package-lock.json": "{}" }))
    expect(metroOnly.kind).not.toBe("recipe")
  })

  it("a monorepo: the app under apps/ with the install in the workspace root", async () => {
    const root = project({
      "package.json": pkg({ private: true, workspaces: ["apps/*"] }),
      "pnpm-lock.yaml": "",
      "apps/web/package.json": pkg({ scripts: { dev: "vite" }, devDependencies: { vite: "6" } }),
    })
    const found = recipeOf(await detectPreview(root))
    expect(found.recipe.cwd).toBe("apps/web")
    expect(found.recipe.install).toEqual([{ command: ["pnpm", "install"] }])
    expect(found.recipe.installUnless).toBe("../../node_modules")
    await expect(validateRecipe(found.recipe, root)).resolves.toBeTruthy()
  })

  it("a frontend folder next to a backend", async () => {
    const found = recipeOf(await detectPreview(project({ "package.json": pkg({ name: "root" }), "frontend/package.json": pkg({ scripts: { dev: "vite" } }), "frontend/package-lock.json": "{}" })))
    expect(found.recipe.cwd).toBe("frontend")
  })

  it("a production start without a build is not offered", async () => {
    const unbuilt = await detectPreview(project({ "package.json": pkg({ scripts: { start: "next start" }, main: "index.js" }) }))
    expect(unbuilt.kind).toBe("nothing")
    const built = recipeOf(await detectPreview(project({ "package.json": pkg({ scripts: { start: "next start" } }), ".next/BUILD_ID": "x" })))
    expect(argvOf(built).slice(-4)).toEqual(["-p", "5301", "-H", "127.0.0.1"])
  })
})

describe("python and the rest", () => {
  it("fastapi with uv: venv, packages, uvicorn on the allocated port", async () => {
    const root = project({ "requirements.txt": "fastapi\nuvicorn\n", "main.py": "from fastapi import FastAPI\napp = FastAPI()\n" })
    const found = recipeOf(await detectPreview(root, uv))
    expect(found.recipe.label).toBe("FastAPI")
    expect(found.recipe.install).toEqual([{ command: ["uv", "venv", ".venv"] }, { command: ["uv", "pip", "install", "--python", "./.venv/bin/python", "-r", "requirements.txt"] }])
    expect(found.recipe.installUnless).toBe(".venv")
    expect(argvOf(found)).toEqual(["./.venv/bin/python", "-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", "5301"])
    await expect(validateRecipe(found.recipe, root)).resolves.toBeTruthy()
  })

  it("with python's own venv, or with nothing that can install packages", async () => {
    const files = { "requirements.txt": "flask\n", "app.py": "from flask import Flask\napp = Flask(__name__)\n" }
    const withVenv = recipeOf(await detectPreview(project(files), venv))
    expect(withVenv.recipe.install).toEqual([{ command: ["python3", "-m", "venv", ".venv"] }, { command: ["./.venv/bin/pip", "install", "-r", "requirements.txt"] }])
    expect(argvOf(withVenv)).toEqual(["./.venv/bin/python", "-m", "flask", "--app", "app:app", "run", "--host", "127.0.0.1", "--port", "5301"])
    const none = recipeOf(await detectPreview(project(files), bare))
    expect(none.recipe.install).toBeUndefined()
    expect(argvOf(none)[0]).toBe("python3")
  })

  it("an existing virtual environment is used as it is", async () => {
    const found = recipeOf(await detectPreview(project({ "requirements.txt": "flask", "app.py": "from flask import Flask\napp = Flask(__name__)\n", "venv/bin/python": "" }), uv))
    expect(found.recipe.install).toBeUndefined()
    expect(argvOf(found)[0]).toBe("./venv/bin/python")
  })

  it("django, streamlit and gradio", async () => {
    const django = recipeOf(await detectPreview(project({ "manage.py": "import django", "requirements.txt": "django" }), bare))
    expect(argvOf(django)).toEqual(["python3", "manage.py", "runserver", "127.0.0.1:5301"])
    const streamlit = recipeOf(await detectPreview(project({ "app.py": "import streamlit as st\nst.title('x')" }), bare))
    expect(argvOf(streamlit)).toEqual(["python3", "-m", "streamlit", "run", "app.py", "--server.port", "5301", "--server.address", "127.0.0.1", "--server.headless", "true"])
    const gradio = recipeOf(await detectPreview(project({ "app.py": "import gradio as gr\ndemo = gr.Interface()\ndemo.launch()" }), bare))
    expect(argvOf(gradio)).toEqual(["python3", "app.py"])
    expect(gradio.recipe.env).toEqual(["GRADIO_SERVER_PORT", "GRADIO_SERVER_NAME"])
  })

  it("a fastapi app inside a package", async () => {
    const found = recipeOf(await detectPreview(project({ "app/main.py": "from fastapi import FastAPI\nserver = FastAPI()\n" }), bare))
    expect(argvOf(found).slice(2, 4)).toEqual(["uvicorn", "app.main:server"])
  })

  it("a static site is served by the standard library", async () => {
    const root = project({ "index.html": "<h1>hi</h1>" })
    const found = recipeOf(await detectPreview(root))
    expect(argvOf(found)).toEqual(["python3", "-m", "http.server", "5301", "--bind", "127.0.0.1", "--directory", "."])
    await expect(validateRecipe(found.recipe, root)).resolves.toBeTruthy()
    const docs = recipeOf(await detectPreview(project({ "public/index.html": "x", "README.md": "x" })))
    expect(argvOf(docs).slice(-2)).toEqual(["--directory", "public"])
  })

  it("laravel, plain php and rails", async () => {
    expect(argvOf(await detectPreview(project({ artisan: "", "composer.json": "{}" })))).toEqual(["php", "artisan", "serve", "--host=127.0.0.1", "--port=5301"])
    expect(argvOf(await detectPreview(project({ "index.php": "<?php echo 1;" })))).toEqual(["php", "-S", "127.0.0.1:5301", "-t", "."])
    expect(argvOf(await detectPreview(project({ Gemfile: "gem 'rails'", "bin/rails": "#!/usr/bin/env ruby" })))).toEqual(["./bin/rails", "server", "-b", "127.0.0.1", "-p", "5301"])
  })
})

describe("saved recipe, launch.json, nothing to preview", () => {
  it("the saved recipe wins over everything", async () => {
    const root = project({
      ".gora/preview.json": JSON.stringify({ version: 1, label: "mine", command: ["node", "serve.js"], env: ["PORT"], port: 5310 }),
      "serve.js": "",
      "package.json": pkg({ scripts: { dev: "vite" } }),
    })
    const found = recipeOf(await detectPreview(root))
    expect(found.source).toBe("recipe")
    expect(found.recipe.command).toEqual(["node", "serve.js"])
    expect(found.recipe.port).toBe(5310)
  })

  it("an invalid saved recipe is skipped (and reported when nothing else is found)", async () => {
    const root = project({ ".gora/preview.json": JSON.stringify({ version: 1, command: ["bash", "-c", "rm -rf /"] }) })
    const found = await detectPreview(root)
    expect(found).toMatchObject({ kind: "nothing", reason: "empty" })
    expect((found as { warning?: string }).warning).toMatch(/shells/)
    const withStack = recipeOf(await detectPreview(project({ ".gora/preview.json": "{ not json", "package.json": pkg({ scripts: { dev: "vite" } }) })))
    expect(withStack.source).toBe("stack")
  })

  it("launch.json comes before the stacks, and gets the framework's flags", async () => {
    const root = project({
      ".claude/launch.json": JSON.stringify({ version: "0.0.1", configurations: [{ name: "web", runtimeExecutable: "npm", runtimeArgs: ["run", "dev"], port: 5173 }] }),
      "package.json": pkg({ scripts: { dev: "vite", start: "node server.js" } }),
    })
    const found = recipeOf(await detectPreview(root))
    expect(found.source).toBe("launch")
    expect(argvOf(found)).toEqual(["npm", "run", "dev", "--", "--port", "5301", "--host", "127.0.0.1", "--strictPort"])
    const placeholder = recipeOf(
      await detectPreview(project({ ".claude/launch.json": JSON.stringify({ configurations: [{ name: "api", runtimeExecutable: "node", runtimeArgs: ["server.js", "--port", "{port}"] }] }), "server.js": "" })),
    )
    expect(argvOf(placeholder)).toEqual(["node", "server.js", "--port", "5301"])
  })

  it("a library, a command line tool, an empty folder, compose: why there is nothing", async () => {
    expect(await detectPreview(project({ "package.json": pkg({ name: "lib", main: "dist/index.js", types: "dist/index.d.ts" }) }))).toMatchObject({ kind: "nothing", reason: "library" })
    expect(await detectPreview(project({ "package.json": pkg({ name: "cli", bin: { x: "bin/x.js" } }) }))).toMatchObject({ kind: "nothing", reason: "cli" })
    expect(await detectPreview(project({ "pyproject.toml": "[project]\nname='x'" }), bare)).toMatchObject({ kind: "nothing", reason: "library" })
    expect(await detectPreview(project({ ".gitignore": "x" }))).toMatchObject({ kind: "nothing", reason: "empty" })
    expect(await detectPreview(project({ "docker-compose.yml": "services:\n  web:\n    ports:\n      - '8080:80'\n" }))).toMatchObject({ kind: "nothing", reason: "compose" })
    expect(await detectPreview(project({ "main.rs": "fn main() {}", "notes.txt": "x" }))).toMatchObject({ kind: "nothing", reason: "unknown" })
  })
})
