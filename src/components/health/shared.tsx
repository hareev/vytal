import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { CRMPlatform, EstateScanPoint } from '@/types/health'

// ─── Labels and bands ────────────────────────────────────────────────────────

const PLATFORM_LABELS: Record<string, string> = {
  dynamics365: 'Dynamics 365', salesforce: 'Salesforce', hubspot: 'HubSpot', zoho: 'Zoho CRM',
  sugarcrm: 'SugarCRM', pega: 'Pega CRM', freshsales: 'Freshsales', pipedrive: 'Pipedrive', custom: 'Custom',
}

export function platformLabel(p: CRMPlatform | string): string {
  return PLATFORM_LABELS[p] ?? p
}

/** Same bands as the score ring: Healthy 80+, Watch 65+, Needs attention 50+, Critical below. */
export function scoreBand(score: number | null): { label: string; color: string; bg: string; text: string } {
  if (score === null) return { label: 'Not measured', color: 'var(--text-tertiary)', bg: 'var(--bg-secondary)', text: 'var(--text-tertiary)' }
  if (score >= 80) return { label: 'Healthy', color: 'var(--success)', bg: 'var(--success-bg)', text: 'var(--success-text)' }
  if (score >= 65) return { label: 'Watch', color: 'var(--warning)', bg: 'var(--warning-bg)', text: 'var(--warning-text)' }
  if (score >= 50) return { label: 'Needs attention', color: 'var(--warning)', bg: 'var(--warning-bg)', text: 'var(--warning-text)' }
  return { label: 'Critical', color: 'var(--danger)', bg: 'var(--danger-bg)', text: 'var(--danger-text)' }
}

export function BandBadge({ score }: { score: number | null }) {
  const b = scoreBand(score)
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '11px', fontWeight: 500, padding: '2px 8px', borderRadius: '999px', background: b.bg, color: b.text, whiteSpace: 'nowrap' }}>
      <span aria-hidden style={{ width: '6px', height: '6px', borderRadius: '50%', background: b.color }} />
      {b.label}
    </span>
  )
}

export function relativeTime(iso: string | Date, now = new Date()): string {
  const t = typeof iso === 'string' ? Date.parse(iso) : iso.getTime()
  const mins = Math.round((now.getTime() - t) / 60000)
  if (mins < 2) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  return days === 1 ? 'yesterday' : `${days} days ago`
}

export function formatDate(iso: string | Date): string {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

export const card: CSSProperties = {
  background: 'var(--bg-card)', border: '0.5px solid var(--border)', borderRadius: '16px', padding: '20px',
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', marginBottom: '14px', flexWrap: 'wrap' }}>
      <span style={{ fontSize: '13px', fontWeight: 500 }}>{children}</span>
      {right}
    </div>
  )
}

export function DemoBanner() {
  return (
    <div role="note" style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', background: 'var(--info-bg)', color: 'var(--info-text)', borderRadius: '12px', padding: '10px 14px', fontSize: '12px', lineHeight: 1.5, marginBottom: '16px' }}>
      <strong style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>Demo data</strong>
      <span>
        The CRM orgs are mock data, but everything shown is computed by Vytal: the real Dynamics 365 and Salesforce scans run against
        them every week, as <code>vytal scan --push</code> would, and the real engine scores the results. The AI diagnosis is not shown,
        because it comes from Claude when a scan is pushed and demo mode calls no API.
      </span>
    </div>
  )
}

// ─── Sparkline: one org's overall score over its recent scans ───────────────

export function Sparkline({ points, width = 120, height = 32 }: { points: EstateScanPoint[]; width?: number; height?: number }) {
  const scored = points.filter(p => p.overallScore !== null) as Array<EstateScanPoint & { overallScore: number }>
  if (scored.length < 2) {
    return <span style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>{scored.length === 1 ? 'First scan' : 'No score'}</span>
  }
  const pad = 4
  const x = (i: number) => pad + (i * (width - pad * 2)) / (scored.length - 1)
  const y = (s: number) => pad + ((100 - s) * (height - pad * 2)) / 100
  const path = scored.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.overallScore).toFixed(1)}`).join(' ')
  const first = scored[0].overallScore
  const last = scored[scored.length - 1].overallScore
  const label = `Overall score over ${scored.length} scans: from ${first} to ${last}`
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} style={{ display: 'block', overflow: 'visible' }}>
      <title>{label}</title>
      <path d={path} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(scored.length - 1)} cy={y(last)} r={4} fill="var(--accent)" stroke="var(--bg-card)" strokeWidth={2} />
    </svg>
  )
}

// ─── Score history: one series, hover tooltip, click to open a scan ─────────

export function ScoreHistoryChart({ points, activeScanId, onSelect }: {
  points: EstateScanPoint[]
  activeScanId?: string
  onSelect?: (scanId: string) => void
}) {
  const [hover, setHover] = useState<number | null>(null)
  // Draw at the container's real width, so text and marks keep their size.
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(560)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const update = () => setWidth(Math.max(280, Math.round(el.getBoundingClientRect().width)))
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const data = points.filter(p => p.overallScore !== null) as Array<EstateScanPoint & { overallScore: number }>
  const W = width, H = 200, L = 32, R = 24, T = 16, B = 28
  if (data.length < 2) {
    return <p style={{ fontSize: '12px', color: 'var(--text-tertiary)' }}>A trend appears after the second scan of this org.</p>
  }
  const x = (i: number) => L + (i * (W - L - R)) / (data.length - 1)
  const y = (s: number) => T + ((100 - s) * (H - T - B)) / 100
  const path = data.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.overallScore).toFixed(1)}`).join(' ')
  const h = hover === null ? null : data[hover]

  return (
    <div ref={box} style={{ position: 'relative', width: '100%' }}>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`Overall score across ${data.length} scans, from ${data[0].overallScore} to ${data[data.length - 1].overallScore}`}
        style={{ display: 'block', overflow: 'visible' }} onMouseLeave={() => setHover(null)}>
        {[0, 50, 100].map(v => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth={1} />
            <text x={L - 8} y={y(v)} textAnchor="end" dominantBaseline="middle" fontSize={10} fill="var(--text-tertiary)">{v}</text>
          </g>
        ))}
        {data.map((p, i) => (i === 0 || i === data.length - 1 || data.length <= 6) && (
          <text key={p.scanId} x={x(i)} y={H - 8} textAnchor="middle" fontSize={10} fill="var(--text-tertiary)">
            {new Date(p.scannedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
          </text>
        ))}
        {h && <line x1={x(hover!)} x2={x(hover!)} y1={T} y2={H - B} stroke="var(--border-strong)" strokeWidth={1} />}
        <path d={path} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {data.map((p, i) => {
          const active = p.scanId === activeScanId
          return (
            <g key={p.scanId}>
              <circle cx={x(i)} cy={y(p.overallScore)} r={active ? 5 : 4} fill={active ? 'var(--accent)' : 'var(--bg-card)'} stroke="var(--accent)" strokeWidth={2} />
              {/* Hit target larger than the mark. */}
              <rect x={x(i) - 16} y={T} width={32} height={H - T - B} fill="transparent"
                style={{ cursor: onSelect ? 'pointer' : 'default' }}
                onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)}
                onClick={() => onSelect?.(p.scanId)} tabIndex={onSelect ? 0 : -1}
                onKeyDown={e => { if (e.key === 'Enter') onSelect?.(p.scanId) }}
                aria-label={`${formatDate(p.scannedAt)}: ${p.overallScore}`} />
            </g>
          )
        })}
        {/* Direct label on the latest value only. */}
        <text x={x(data.length - 1) + 8} y={y(data[data.length - 1].overallScore) - 8} fontSize={11} fontWeight={600} fill="var(--text-primary)" textAnchor="end">
          {data[data.length - 1].overallScore}
        </text>
      </svg>
      {h && (
        <div style={{
          position: 'absolute', pointerEvents: 'none', top: 0,
          left: `${(x(hover!) / W) * 100}%`, transform: `translateX(${hover! > data.length / 2 ? '-110%' : '10%'})`,
          background: 'var(--bg-card)', border: '0.5px solid var(--border-strong)', borderRadius: '8px', padding: '6px 10px',
          fontSize: '11px', color: 'var(--text-secondary)', whiteSpace: 'nowrap', boxShadow: '0 2px 8px rgba(0,0,0,0.08)',
        }}>
          <div style={{ color: 'var(--text-primary)', fontWeight: 600, fontSize: '13px' }}>{h.overallScore} <span style={{ fontWeight: 400, color: 'var(--text-secondary)', fontSize: '11px' }}>{scoreBand(h.overallScore).label}</span></div>
          {formatDate(h.scannedAt)}
          {hover! > 0 && <div>{h.overallScore - data[hover! - 1].overallScore >= 0 ? '+' : ''}{h.overallScore - data[hover! - 1].overallScore} vs previous scan</div>}
        </div>
      )}
    </div>
  )
}

// ─── CLI steps for developers ────────────────────────────────────────────────

export function CliSteps({ platform }: { platform?: CRMPlatform | null }) {
  const steps: Array<{ label: string; cmd: string }> = [
    { label: 'Log in to this Vytal API (once)', cmd: 'npm run vytal -- login --api <api-url> --email <you@company.com>' },
  ]
  if (!platform || platform === 'salesforce') {
    steps.push({ label: 'Salesforce: scan and push', cmd: 'sf org login web --alias my-org\nnpm run vytal -- scan salesforce --target-org my-org --push' })
  }
  if (!platform || platform === 'dynamics365') {
    steps.push({ label: 'Dynamics 365: scan and push', cmd: 'export D365_CLIENT_SECRET=...   # never passed as a flag\nnpm run vytal -- scan d365 --org-url https://<org>.crm.dynamics.com \\\n  --tenant-id <tenant> --client-id <app-id> --push' })
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {steps.map(s => <CodeBlock key={s.label} label={s.label} code={s.cmd} />)}
      <p style={{ fontSize: '11px', color: 'var(--text-tertiary)', lineHeight: 1.5, margin: 0 }}>
        Scans are read-only. Each push stores scores, evidence and the AI diagnosis, never CRM credentials or record contents.
        Schedule the same command weekly (cron or CI) to build the trend.
      </p>
    </div>
  )
}

function CodeBlock({ label, code }: { label: string; code: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
        <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>{label}</span>
        <button
          onClick={() => {
            navigator.clipboard?.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }).catch(() => {})
          }}
          style={{ fontSize: '11px', border: 'none', background: 'transparent', color: 'var(--accent-text)', cursor: 'pointer', padding: 0 }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre style={{ margin: 0, background: 'var(--bg-secondary)', border: '0.5px solid var(--border)', borderRadius: '8px', padding: '10px 12px', fontSize: '11.5px', lineHeight: 1.6, overflowX: 'auto', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', color: 'var(--text-primary)' }}>
        {code}
      </pre>
    </div>
  )
}
