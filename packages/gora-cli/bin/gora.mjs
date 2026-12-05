#!/usr/bin/env node
// `gora` CLI entry. See ../README.md.
import { main } from "../src/main.mjs"

process.exitCode = await main(process.argv.slice(2))
