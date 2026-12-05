#!/usr/bin/env node
// Prints the build number of a desktop release: GORA_BUILD_NUMBER when set (validated), else the current unix time.
// The same value goes to the build (GORA_BUILD_NUMBER), to verify-desktop-artifact.mjs and to `gora-release publish --build`:
//
//   export GORA_BUILD_NUMBER=$(node scripts/release/build-number.mjs)
const given = process.env.GORA_BUILD_NUMBER
const value = given ?? String(Math.floor(Date.now() / 1000))
if (!/^[1-9]\d{0,14}$/.test(value)) {
  console.error(`GORA_BUILD_NUMBER must be a positive integer, got "${value}"`)
  process.exit(2)
}
console.log(value)
