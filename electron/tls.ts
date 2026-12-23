import { X509Certificate, generateKeyPairSync, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import { createSecureContext } from 'node:tls'
import forge from 'node-forge'

export interface TlsMaterial {
  cert: string
  key: string
}

export interface TlsInfo {
  mode: 'self-signed' | 'custom'
  /** SHA-256 fingerprint, colon-separated hex, as browsers and OS dialogs show it. */
  fingerprint: string
  names: string[]
  validTo: string
  /** Current addresses of this computer the certificate does not cover. */
  missing: string[]
}

/** Validity of the self-signed certificate. Apple platforms refuse TLS certificates valid for more than 825 days. */
const DAYS = 397
const RENEW_BEFORE_MS = 30 * 24 * 3600_000

/** Every name and address a client may use to reach this computer. */
export function hostNames(): { dns: string[]; ips: string[] } {
  const host = os.hostname().toLowerCase()
  const dns = [...new Set(['localhost', host, host.includes('.') ? '' : `${host}.local`].filter(Boolean))]
  const ips = [
    '127.0.0.1',
    '::1',
    ...Object.values(os.networkInterfaces())
      .flat()
      .filter((i) => i && i.family === 'IPv4' && !i.internal)
      .map((i) => i!.address),
  ]
  return { dns, ips: [...new Set(ips)] }
}

/** A self-signed server certificate (not a CA: a leaked key can only impersonate this bridge, never other sites). */
export function generateSelfSigned(names = hostNames()): TlsMaterial {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const cert = forge.pki.createCertificate()
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey)
  // A positive serial: clear the top bit of the first byte.
  const serial = randomBytes(16)
  serial[0] &= 0x7f
  cert.serialNumber = serial.toString('hex')
  cert.validity.notBefore = new Date(Date.now() - 5 * 60_000)
  cert.validity.notAfter = new Date(Date.now() + DAYS * 24 * 3600_000)
  const attrs = [
    { name: 'commonName', value: `GPT Bridge (${os.hostname()})` },
    { name: 'organizationName', value: 'GPT Bridge' },
  ]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  cert.setExtensions([
    { name: 'basicConstraints', cA: false, critical: true },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    {
      name: 'subjectAltName',
      altNames: [...names.dns.map((value) => ({ type: 2, value })), ...names.ips.map((ip) => ({ type: 7, ip }))],
    },
    { name: 'subjectKeyIdentifier' },
  ])
  cert.sign(forge.pki.privateKeyFromPem(privateKey) as forge.pki.rsa.PrivateKey, forge.md.sha256.create())
  return { cert: forge.pki.certificateToPem(cert), key: privateKey }
}

/** The names the certificate covers: a missing one means a client using it would get a name mismatch. */
function certNames(x: X509Certificate): string[] {
  return (x.subjectAltName ?? '')
    .split(', ')
    .map((p) => canonical(p.replace(/^(DNS|IP Address):/, '')))
    .filter(Boolean)
}

/** One spelling per name: lower case, and IPv6 compressed (Node prints ::1 from a certificate as 0:0:0:0:0:0:0:1). */
function canonical(n: string): string {
  n = n.trim().toLowerCase()
  if (!n.includes(':')) return n
  try {
    return new URL(`http://[${n}]/`).hostname.slice(1, -1)
  } catch {
    return n
  }
}

/** True when the certificate cannot be read or expires within 30 days. */
export function isExpiring(m: TlsMaterial): boolean {
  try {
    return new Date(new X509Certificate(m.cert).validTo).getTime() - Date.now() < RENEW_BEFORE_MS
  } catch {
    return true
  }
}

/**
 * This computer's current names and addresses that the certificate does not cover: a client using one of them gets
 * a name mismatch. Not renewed automatically, because virtual adapters (Hyper-V, WSL, VPNs) change address on every
 * restart, and every new certificate has to be trusted again on each client.
 */
export function missingNames(m: TlsMaterial, names = hostNames()): string[] {
  try {
    const have = new Set(certNames(new X509Certificate(m.cert)))
    return [...names.dns, ...names.ips].map(canonical).filter((n) => !have.has(n))
  } catch {
    return []
  }
}

/** Reads and checks a certificate and key chosen by the user. Throws a readable message when they do not fit. */
export function loadCustom(certFile: string, keyFile: string): TlsMaterial {
  let cert: string, key: string
  try {
    cert = fs.readFileSync(certFile, 'utf8')
  } catch {
    throw new Error(`Cannot read the certificate file: ${certFile}`)
  }
  try {
    key = fs.readFileSync(keyFile, 'utf8')
  } catch {
    throw new Error(`Cannot read the key file: ${keyFile}`)
  }
  try {
    new X509Certificate(cert)
  } catch {
    throw new Error('The certificate file is not a PEM certificate.')
  }
  try {
    createSecureContext({ cert, key })
  } catch (e) {
    throw new Error(`The key does not fit the certificate (${(e as Error).message}).`)
  }
  return { cert, key }
}

export function describe(m: TlsMaterial, mode: TlsInfo['mode']): TlsInfo {
  const x = new X509Certificate(m.cert)
  return {
    mode,
    fingerprint: x.fingerprint256,
    names: certNames(x),
    validTo: new Date(x.validTo).toISOString(),
    // A certificate of the user's own is made for the names they chose (often a domain): only check ours.
    missing: mode === 'self-signed' ? missingNames(m) : [],
  }
}

/** The first certificate of a PEM bundle, without whitespace, to compare it with what a peer presented. */
export function leafPem(pem: string): string {
  const m = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(pem)
  return (m?.[0] ?? pem).replace(/\s+/g, '')
}
