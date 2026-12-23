import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CONFIG_CHAINS } from '../src/chainList'
import { ONCHAIN_CHAINS } from '../src/onchain-facts'
import { COINBASE_HOSTS, CIRCLE_HOSTS, WALLETCONNECT_HOSTS, fixedConnectHosts, originOf } from '../scripts/csp-hosts'

// The optional strict connect-src for the web image (M3-10). Two halves: the list of hosts the app connects to, and the script that turns
// it into an nginx header when the container starts.

const root = new URL('../', import.meta.url)
const read = (f: string) => fs.readFileSync(new URL(f, root), 'utf8')

describe('the hosts known at build time', () => {
  const hosts = fixedConnectHosts()

  test('the list is sorted, without repeats, and only origins', () => {
    expect(hosts).toEqual([...new Set(hosts)].sort())
    for (const h of hosts) expect(h).toMatch(/^(https?|wss?):\/\/[a-z0-9.-]+(:\d+)?$/)
  })

  test('every RPC endpoint in the chain facts is listed', () => {
    for (const c of ONCHAIN_CHAINS) for (const u of c.rpcUrls) expect(hosts).toContain(originOf(u)!)
  })

  test('the default endpoint viem gives every chain of the wagmi config is listed (http() without a URL uses it)', () => {
    expect(CONFIG_CHAINS.length).toBeGreaterThanOrEqual(11)
    for (const c of CONFIG_CHAINS) for (const u of c.rpcUrls.default.http) expect(hosts).toContain(originOf(u)!)
  })

  test('prices, the passkey wallet and WalletConnect are listed', () => {
    for (const h of [...COINBASE_HOSTS, ...CIRCLE_HOSTS, ...WALLETCONNECT_HOSTS]) expect(hosts).toContain(h)
    expect(WALLETCONNECT_HOSTS.some((h) => h.startsWith('wss://'))).toBe(true)
  })

  test('a web socket URL keeps its scheme (https and wss are different CSP sources)', () => {
    expect(originOf('wss://relay.walletconnect.org/?auth=x')).toBe('wss://relay.walletconnect.org')
    expect(originOf('https://rpc.example.com:8545/KEY')).toBe('https://rpc.example.com:8545')
    expect(originOf('javascript:alert(1)')).toBeNull()
    expect(originOf('not a url')).toBeNull()
  })
})

describe('a new host in the source has to be a decision', () => {
  // Hosts that appear in the source only as a link the visitor follows, or that the API calls for the browser. The browser never connects to them.
  const LINK_ONLY = new Set([
    'https://tactora.xyz', 'https://github.com', 'https://faucet.circle.com', 'https://docs.arc.io',
    'https://studio.arc.io', 'https://studio-staging.arc.io',
    'https://fonts.google.com', // the Brand kit links to the Geist specimen pages; the page itself loads the font from fonts.googleapis.com
    'https://iris-api.circle.com', 'https://iris-api-sandbox.circle.com', // the API asks Circle, the browser asks the API (src/trading/cctp.ts)
  ])
  const files = (fs.readdirSync(new URL('src/', root), { recursive: true }) as string[])
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/ordersAbi\.ts$|onchain-facts\.ts$/.test(f))

  test('every absolute URL in src/ is a listed connection or a known link', () => {
    const hosts = new Set(fixedConnectHosts())
    const unknown: string[] = []
    for (const f of files) {
      const text = fs.readFileSync(new URL(`src/${f}`, root), 'utf8')
      for (const m of text.matchAll(/\b(?:https?|wss?):\/\/[A-Za-z0-9.-]+(?::\d+)?/g)) {
        const o = originOf(m[0])
        if (o && !hosts.has(o) && !LINK_ONLY.has(o)) unknown.push(`${f}: ${o}`)
      }
    }
    expect(unknown).toEqual([])
  })
})

describe('WalletConnect', () => {
  // Pages and documentation of WalletConnect and Reown that the SDK links to. The browser never connects to them.
  const NOT_CONNECTIONS = new Set([
    'https://walletconnect.org', 'https://walletconnect.com', 'https://reown.com',
    'https://walletguide.walletconnect.network', 'https://react-wallet.walletconnect.com',
  ])
  const dirs = ['@walletconnect', '@reown'].map((d) => path.resolve(new URL(`node_modules/${d}`, root).pathname.replace(/^\/([A-Za-z]:)/, '$1')))

  test('every service host the installed WalletConnect and Reown packages name is listed or a known page', () => {
    const listed = new Set<string>(WALLETCONNECT_HOSTS)
    const seen = new Set<string>()
    let files = 0
    for (const dir of dirs) {
      for (const f of fs.readdirSync(dir, { recursive: true }) as string[]) {
        const p = f.replace(/\\/g, '/')
        if (!/\.(js|mjs|cjs)$/.test(p) || /(^|\/)node_modules\//.test(p)) continue
        files++
        const text = fs.readFileSync(path.join(dir, f), 'utf8')
        for (const m of text.matchAll(/\b(?:https|wss):\/\/[A-Za-z0-9.-]*(?:walletconnect|web3modal|reown)[A-Za-z0-9.-]*/g)) seen.add(m[0])
      }
    }
    expect(files).toBeGreaterThan(100) // the packages are installed and were read
    expect(seen.size).toBeGreaterThan(5)
    const unknown = [...seen].filter((o) => !listed.has(o) && !NOT_CONNECTIONS.has(o))
    expect(unknown).toEqual([])
  }, 60_000) // reads every script of two large packages: slow when the whole suite runs beside it
})

// Needs a POSIX sh (the image has one; so do CI and Git for Windows). Without it the script cannot run, so these are skipped, not faked.
const sh = Bun.which('sh')
const script = path.resolve(new URL('deploy/41-csp-connect.sh', root).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const toolsOk = Boolean(sh) && Bun.which('sed') && Bun.which('grep') && Bun.which('tr') && Bun.which('sort')
const shTest = toolsOk ? test : test.skip

const LONG_AGO = new Date('2001-01-01T00:00:00Z')

function run(env: Record<string, string>, hosts = 'https://rpc.testnet.arc.io\nwss://relay.walletconnect.org\n') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csp-'))
  const out = path.join(dir, 'csp-connect.conf')
  const hostsFile = path.join(dir, 'csp-hosts.txt')
  const index = path.join(dir, 'index.html')
  if (hosts !== '<missing>') fs.writeFileSync(hostsFile, hosts)
  fs.writeFileSync(index, '<html></html>')
  fs.utimesSync(index, LONG_AGO, LONG_AGO)
  const r = spawnSync(sh!, [script.replace(/\\/g, '/')], {
    env: { PATH: process.env.PATH ?? '', CSP_CONNECT_OUT: out.replace(/\\/g, '/'), CSP_HOSTS_FILE: hostsFile.replace(/\\/g, '/'), CSP_INDEX_FILE: index.replace(/\\/g, '/'), ...env },
    encoding: 'utf8',
  })
  const conf = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').replace(/\r/g, '') : ''
  const touched = fs.statSync(index).mtimeMs > LONG_AGO.getTime() + 86_400_000
  fs.rmSync(dir, { recursive: true, force: true })
  return { status: r.status, touched, stderr: (r.stderr ?? '').replace(/\r/g, ''), stdout: (r.stdout ?? '').replace(/\r/g, ''), conf, header: conf.split('\n').filter((l) => l.startsWith('add_header')) }
}

describe('deploy/41-csp-connect.sh', () => {
  shTest('off is the default and writes no header', () => {
    for (const env of [{}, { CSP_CONNECT_MODE: 'off' }, { CSP_CONNECT_MODE: '' }] as Record<string, string>[]) {
      const r = run(env)
      expect(r.status).toBe(0)
      expect(r.header).toEqual([])
      expect(r.conf).toContain('off')
    }
  })

  shTest('an unknown mode stays off, says so, and does not stop the container', () => {
    const r = run({ CSP_CONNECT_MODE: 'strict' })
    expect(r.status).toBe(0)
    expect(r.header).toEqual([])
    expect(r.stderr).toContain("'strict'")
  })

  shTest('report writes a report-only policy: 1 header, connect-src with self and the listed hosts', () => {
    const r = run({ CSP_CONNECT_MODE: 'report' })
    expect(r.status).toBe(0)
    expect(r.header).toEqual([`add_header Content-Security-Policy-Report-Only "connect-src 'self' https://rpc.testnet.arc.io wss://relay.walletconnect.org" always;`])
  })

  shTest('enforce writes an enforced policy that holds connect-src only (the static policy keeps the rest)', () => {
    const r = run({ CSP_CONNECT_MODE: 'enforce' })
    expect(r.status).toBe(0)
    expect(r.header).toHaveLength(1)
    expect(r.header[0]).toStartWith('add_header Content-Security-Policy "connect-src \'self\' ')
    expect(r.header[0]).not.toContain('Report-Only')
    expect(r.header[0]).not.toMatch(/script-src|default-src/)
  })

  shTest('the hosts from the environment are added as origins; a path or key is dropped, and repeats are removed', () => {
    const r = run({
      CSP_CONNECT_MODE: 'report',
      VITE_RPC_URL_ARC_TESTNET: 'https://arc.quiknode.example/SECRETKEY123/, https://rpc.testnet.arc.io/',
      VITE_RPC_URL_ARC: 'https://mainnet.rpc.example:8545/v1?key=SECRETKEY456',
      VITE_CIRCLE_CLIENT_URL: 'https://modular-sdk.circle.com/v1/rpc/w3s/buidl',
      CSP_CONNECT_EXTRA: 'https://one.example, wss://two.example',
    })
    const h = r.header[0]!
    for (const o of ['https://arc.quiknode.example', 'https://mainnet.rpc.example:8545', 'https://modular-sdk.circle.com', 'https://one.example', 'wss://two.example']) expect(h).toContain(` ${o}`)
    expect(h.match(/https:\/\/rpc\.testnet\.arc\.io/g)).toHaveLength(1)
    expect(h).not.toContain('SECRETKEY')
    expect(r.stderr).not.toContain('SECRETKEY')
  })

  shTest('a value that is not a plain origin is skipped without printing it, and cannot break out of the header', () => {
    const r = run({
      CSP_CONNECT_MODE: 'enforce',
      CSP_CONNECT_EXTRA: `javascript:alert(1) https://ok.example https://evil.example";add_header,X-Test "1 *.example.com ftp://files.example`,
      VITE_RPC_URL_ARC: 'https://bad_host.example/KEYINPATH',
    })
    expect(r.status).toBe(0)
    expect(r.header).toHaveLength(1)
    const h = r.header[0]!
    expect(h).toContain(' https://ok.example')
    expect(h).not.toMatch(/evil|javascript|\*|ftp|bad_host|X-Test/)
    expect(h.slice('add_header Content-Security-Policy '.length)).toMatch(/^"[^"]*" always;$/)
    expect(r.stderr).toContain('skipped a value from CSP_CONNECT_EXTRA')
    expect(r.stderr).toContain('skipped a value from VITE_RPC_URL_ARC')
    expect(r.stderr).not.toContain('KEYINPATH')
  })

  shTest('the page is touched in every mode, so a returning visitor gets a new ETag and drops a header that was sent before', () => {
    for (const env of [{}, { CSP_CONNECT_MODE: 'report' }, { CSP_CONNECT_MODE: 'enforce' }, { CSP_CONNECT_MODE: 'bogus' }] as Record<string, string>[]) expect(run(env).touched).toBe(true)
    expect(run({ CSP_CONNECT_MODE: 'enforce' }, '<missing>').touched).toBe(true)
  })

  shTest('a page that cannot be touched is reported and does not stop the container', () => {
    const r = run({ CSP_CONNECT_MODE: 'report', CSP_INDEX_FILE: '/nonexistent-dir/index.html' })
    expect(r.status).toBe(0)
    expect(r.header).toHaveLength(1)
    expect(r.stderr).toContain('could not touch')
  })

  shTest('a missing or corrupt host list leaves the extra policy off', () => {
    const missing = run({ CSP_CONNECT_MODE: 'enforce' }, '<missing>')
    expect(missing.status).toBe(0)
    expect(missing.header).toEqual([])
    expect(missing.stderr).toContain('missing')
    const corrupt = run({ CSP_CONNECT_MODE: 'enforce' }, 'https://good.example\n"; script-src *\n')
    expect(corrupt.header).toHaveLength(1)
    expect(corrupt.header[0]).toContain('https://good.example')
    expect(corrupt.header[0]).not.toContain('script-src')
  })
})

describe('the image wires it in', () => {
  const dockerfile = read('Dockerfile')
  const headers = read('deploy/security-headers.conf')
  const compose = read('docker-compose.yml')

  test('the static header file includes the generated one and keeps its own policy untouched', () => {
    expect(headers).toMatch(/^include \/etc\/nginx\/csp-connect\.conf;$/m)
    expect(headers).toContain("connect-src 'self' https: wss:")
  })

  test('the image builds the host list, ships the script, and starts with an empty include (nginx fails on a missing one)', () => {
    expect(dockerfile).toContain('RUN bun scripts/csp-hosts.ts /app/csp-hosts.txt')
    expect(dockerfile).toContain('COPY --from=build /app/csp-hosts.txt /etc/nginx/csp-hosts.txt')
    expect(dockerfile).toContain('COPY deploy/41-csp-connect.sh /docker-entrypoint.d/41-csp-connect.sh')
    expect(dockerfile).toMatch(/chmod \+x [^\n]*41-csp-connect\.sh[^\n]*: > \/etc\/nginx\/csp-connect\.conf/)
  })

  test('the script runs after 40-runtime-env.sh and the compose file defaults the mode to off', () => {
    expect('41-csp-connect.sh' > '40-runtime-env.sh').toBe(true)
    expect(compose).toContain('CSP_CONNECT_MODE: ${CSP_CONNECT_MODE:-off}')
    expect(compose).toContain('CSP_CONNECT_EXTRA: ${CSP_CONNECT_EXTRA:-}')
  })
})
