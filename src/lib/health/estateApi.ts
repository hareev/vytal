import type { EstateOrg, StoredScan } from '@/types/health'
import { loadDemoEstate, loadDemoScan } from '@/lib/health/demo/demoEstate'

// Read side of CRM health. Developers push scans from the CLI; the app only
// reads them. In demo mode the CRM data is mock, but the results are real: the
// demo runs the actual scans and scoring engine over mock orgs (see
// lib/health/demo).
//
// Demo mode is on when the build sets VITE_USE_MOCK=true, or when the visitor
// signed in with "Try demo" (useAuthStore stores vytal_demo_mode). The second
// case matters in production: the demo user has no real account, so asking
// the API for its estate fails.

const MOCK_BUILD =
  typeof import.meta !== 'undefined' &&
  (import.meta as { env?: { VITE_USE_MOCK?: string } }).env?.VITE_USE_MOCK === 'true'

export function isDemoMode(): boolean {
  if (MOCK_BUILD) return true
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('vytal_demo_mode') === 'true'
  } catch {
    return false
  }
}

const isLocalhost =
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')

const API_BASE =
  (typeof import.meta !== 'undefined' &&
    (import.meta as { env?: { VITE_API_URL?: string } }).env?.VITE_API_URL) ||
  (isLocalhost ? 'http://localhost:3001/api' : '/api')

async function get<T>(path: string): Promise<T> {
  const token = localStorage.getItem('vytal_token')
  const res = await fetch(`${API_BASE}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string }
    throw new Error(body.error ?? `Request failed (${res.status})`)
  }
  return res.json() as Promise<T>
}

export async function fetchEstate(): Promise<EstateOrg[]> {
  if (isDemoMode()) return loadDemoEstate()
  return (await get<{ data: EstateOrg[] }>('/health/estate')).data
}

export interface ScanDetail {
  id: string
  /** Null for scans saved before full results were stored. */
  scan: StoredScan | null
}

export async function fetchScan(id: string): Promise<ScanDetail> {
  if (isDemoMode()) {
    const scan = await loadDemoScan(id)
    if (!scan) throw new Error('Scan not found')
    return { id, scan }
  }
  const { data } = await get<{ data: { id: string; result: StoredScan | null } }>(`/health/scans/${encodeURIComponent(id)}`)
  return { id: data.id, scan: data.result ? reviveScan(data.result) : null }
}

/** Dates arrive as ISO strings after JSON; turn them back into Dates. */
export function reviveScan(scan: StoredScan): StoredScan {
  const toDate = (v: unknown) => (v instanceof Date ? v : new Date(String(v)))
  return {
    ...scan,
    scored: {
      ...scan.scored,
      scannedAt: toDate(scan.scored.scannedAt),
      connection: { ...scan.scored.connection, connectedAt: toDate(scan.scored.connection.connectedAt) },
    },
    diagnosis: scan.diagnosis ? { ...scan.diagnosis, generatedAt: toDate(scan.diagnosis.generatedAt) } : null,
  }
}
