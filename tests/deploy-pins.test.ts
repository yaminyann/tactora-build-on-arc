import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'

// What a deploy runs must not change by itself (M0-2): one Bun version for the images and CI, and images that can be pinned to a
// commit. These read the files, so a change to one that forgets the other fails here instead of on a server.

const read = (f: string) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
const dockerfile = read('Dockerfile')
const compose = read('docker-compose.yml')
const workflow = read('.github/workflows/images.yml')

describe('Bun version', () => {
  const bunVersion = read('.bun-version').trim()

  test('.bun-version is one exact version', () => {
    expect(bunVersion).toMatch(/^\d+\.\d+\.\d+$/)
  })

  test('the Dockerfile builds with the same version CI tests with', () => {
    const arg = /^ARG BUN_VERSION=(\S+)\s*$/m.exec(dockerfile)
    expect(arg?.[1]).toBe(bunVersion)
  })

  test('nothing in the Dockerfile names a Bun version by hand or lets one float', () => {
    expect(dockerfile).not.toMatch(/oven\/bun:(?!\$\{BUN_VERSION\})/)
    expect(dockerfile).not.toMatch(/bun@(?!\$\{BUN_VERSION\})/)
    expect(dockerfile).toContain('FROM oven/bun:${BUN_VERSION} AS api')
    expect(dockerfile).toContain('npm install -g bun@${BUN_VERSION}')
  })

  test('the stage that uses the argument declares it again (a global ARG is empty inside a stage until it is)', () => {
    const build = dockerfile.slice(dockerfile.indexOf('FROM node:22-slim AS build'), dockerfile.indexOf('FROM nginx'))
    expect(build).toMatch(/^ARG BUN_VERSION\s*$/m)
  })
})

describe('pinning a deploy to a commit', () => {
  test('every image of ours in the compose file follows TACTORA_TAG and defaults to latest', () => {
    const ours = [...compose.matchAll(/^\s*image:\s*(ghcr\.io\/\S+)\s*$/gm)].map((m) => m[1]!)
    expect(ours.length).toBeGreaterThanOrEqual(4)
    for (const image of ours) expect(image).toMatch(/:\$\{TACTORA_TAG:-latest\}$/)
  })

  test('the Images workflow publishes both latest and the full commit sha for each image', () => {
    expect(workflow).toContain('${{ steps.name.outputs.ref }}:latest')
    expect(workflow).toContain('${{ steps.name.outputs.ref }}:${{ github.sha }}')
  })
})
