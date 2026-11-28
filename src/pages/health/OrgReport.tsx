import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import type { EstateOrg, ScoredHealthPayload } from '@/types/health'
import { fetchEstate, fetchScan, USE_DEMO_DATA, type ScanDetail } from '@/lib/health/estateApi'
import { ScoreOverview } from '@/components/dashboard/ScoreOverview'
import { IssueList } from '@/components/dashboard/IssueList'
import { AIDiagnosisPanel, OrgSnapshot } from '@/components/dashboard/AIDiagnosisPanel'
import { ExportReportButtons } from '@/components/dashboard/ExportReportButtons'
import {
  BandBadge, CliSteps, DemoBanner, ScoreHistoryChart, SectionTitle, card, formatDate, platformLabel, relativeTime,
} from '@/components/health/shared'

// One CRM org's scan, read-only: score, findings, AI recommendations, history
// and the evidence behind every value. Re-scanning happens in the CLI.

export function OrgReport() {
  const { scanId = '' } = useParams()
  const navigate = useNavigate()
  const [detail, setDetail] = useState<ScanDetail | null>(null)
  const [org, setOrg] = useState<EstateOrg | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setDetail(null)
    setError(null)
    Promise.all([fetchScan(scanId), fetchEstate()])
      .then(([d, estate]) => {
        setDetail(d)
        setOrg(estate.find(o => o.history.some(h => h.scanId === scanId)) ?? null)
      })
      .catch(e => setError((e as Error).message))
  }, [scanId])

  // Trend: change since the scan before this one.
  const scored: ScoredHealthPayload | null = useMemo(() => {
    if (!detail?.scan) return null
    const s = detail.scan.scored
    const i = org?.history.findIndex(h => h.scanId === scanId) ?? -1
    const prev = i > 0 ? org!.history[i - 1].overallScore : null
    return { ...s, trend: prev !== null && s.overallScore !== null ? s.overallScore - prev : undefined }
  }, [detail, org, scanId])

  const back = (
    <Link to="/app/health" style={{ fontSize: '12px', color: 'var(--text-secondary)', textDecoration: 'none' }}>← All CRM orgs</Link>
  )

  if (error) {
    return <Page>{back}<div style={{ ...card, marginTop: '12px', color: 'var(--danger-text)', fontSize: '13px' }}>Could not load this scan: {error}</div></Page>
  }
  if (!detail) return <Page>{back}<p style={{ fontSize: '13px', color: 'var(--text-tertiary)' }}>Loading…</p></Page>
  if (!scored || !detail.scan) {
    return (
      <Page>
        {back}
        <div style={{ ...card, marginTop: '12px', fontSize: '13px', color: 'var(--text-secondary)' }}>
          Only the summary of this scan was saved. Push a new scan from the CLI to see findings and evidence.
        </div>
      </Page>
    )
  }

  const { diagnosis } = detail.scan
  const issues = Object.values(scored.dimensions).flatMap(d => d.issues)
  const critical = issues.filter(i => i.severity === 'critical').length
  const latestId = org?.latestScanId
  const isLatest = !latestId || latestId === scanId

  return (
    <Page>
      {back}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '16px', flexWrap: 'wrap', margin: '10px 0 16px' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '11px', fontWeight: 500, padding: '2px 7px', borderRadius: '4px', background: 'var(--bg-secondary)', color: 'var(--text-secondary)' }}>
              {platformLabel(scored.connection.platform)}
            </span>
            <h1 style={{ fontSize: '20px', fontWeight: 600, letterSpacing: '-0.02em', margin: 0 }}>{scored.connection.orgName}</h1>
            <BandBadge score={scored.overallScore} />
          </div>
          <div style={{ fontSize: '12px', color: 'var(--text-tertiary)', marginTop: '4px' }}>
            {scored.connection.orgUrl.replace(/^https?:\/\//, '')} · scanned {formatDate(scored.scannedAt)} ({relativeTime(scored.scannedAt)})
            {' · '}{detail.scan.source === 'demo' ? 'demo scan of mock CRM data' : detail.scan.source === 'cli' ? 'pushed from the CLI' : 'scanned in the app'}
          </div>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <ExportReportButtons scored={scored} diagnosis={diagnosis} />
        </div>
      </div>

      {USE_DEMO_DATA && <DemoBanner />}

      {!isLatest && (
        <div style={{ ...card, padding: '10px 14px', marginBottom: '16px', fontSize: '12px', color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
          <span>You are looking at an earlier scan.</span>
          <Link to={`/app/health/scans/${latestId}`} style={{ color: 'var(--accent-text)', fontWeight: 500 }}>Go to the latest scan</Link>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px', marginBottom: '16px' }}>
        {[
          { label: 'Overall health', value: `${scored.overallScore ?? '—'}`, unit: scored.overallScore === null ? '' : '/100' },
          { label: 'Critical issues', value: `${critical}`, warn: critical > 0 },
          { label: 'Total issues', value: `${issues.length}` },
          { label: 'Checks measured', value: `${scored.checksMeasured}`, unit: `/${scored.checksTotal}` },
        ].map(kpi => (
          <div key={kpi.label} style={{ background: 'var(--bg-card)', border: '0.5px solid var(--border)', borderRadius: '12px', padding: '14px 16px' }}>
            <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '4px' }}>{kpi.label}</div>
            <div style={{ fontSize: '22px', fontWeight: 600, color: kpi.warn ? 'var(--danger-text)' : 'var(--text-primary)' }}>
              {kpi.value}<span style={{ fontSize: '13px', fontWeight: 400, color: 'var(--text-tertiary)' }}>{kpi.unit}</span>
            </div>
          </div>
        ))}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '12px', marginBottom: '12px' }}>
        <ScoreOverview scored={scored} />
        {diagnosis
          ? <AIDiagnosisPanel diagnosis={diagnosis} isLoading={false} />
          : (
            <div style={card}>
              <SectionTitle>AI diagnosis</SectionTitle>
              <p style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.5, margin: 0 }}>
                {detail.scan.source === 'demo'
                  ? 'Not available in demo mode. In a live setup, Claude writes ranked recommendations from these findings when the scan is pushed (vytal scan --push). Demo mode calls no API, so nothing is shown rather than made-up advice.'
                  : isLatest
                    ? 'No AI diagnosis was saved with this scan. Push the next scan with the diagnosis on (the default) to get ranked recommendations here.'
                    : 'The AI diagnosis is kept for the latest scan of each org.'}
              </p>
            </div>
          )}
      </div>

      {org && org.history.length > 0 && (
        <div style={{ ...card, marginBottom: '12px' }}>
          <SectionTitle right={<span style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>Select a point to open that scan</span>}>Score history</SectionTitle>
          <ScoreHistoryChart points={org.history} activeScanId={scanId} onSelect={id => navigate(`/app/health/scans/${id}`)} />
          <HistoryTable org={org} activeScanId={scanId} />
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '12px', marginBottom: '12px' }}>
        <div style={{ gridColumn: 'span 2', minWidth: 0 }} className="report-wide">
          <IssueList issues={issues} />
        </div>
        <OrgSnapshot scored={scored} />
      </div>

      <EvidencePanel scored={scored} />

      <div style={{ ...card, marginTop: '12px' }}>
        <SectionTitle>Re-scan this org (developers)</SectionTitle>
        <CliSteps platform={scored.connection.platform} />
      </div>
    </Page>
  )
}

function Page({ children }: { children: React.ReactNode }) {
  return <div style={{ padding: '20px 24px 32px', maxWidth: '1180px', width: '100%', margin: '0 auto', boxSizing: 'border-box' }}>{children}</div>
}

function HistoryTable({ org, activeScanId }: { org: EstateOrg; activeScanId: string }) {
  const rows = [...org.history].reverse()
  return (
    <details style={{ marginTop: '10px' }}>
      <summary style={{ fontSize: '12px', color: 'var(--text-secondary)', cursor: 'pointer' }}>Show as a table ({rows.length} scans)</summary>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', marginTop: '8px' }}>
        <thead>
          <tr style={{ color: 'var(--text-tertiary)', textAlign: 'left' }}>
            <th style={th}>Scanned</th><th style={th}>Score</th><th style={th}>Change</th><th style={th}></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((h, i) => {
            const prev = rows[i + 1]?.overallScore ?? null
            const change = prev !== null && h.overallScore !== null ? h.overallScore - prev : null
            return (
              <tr key={h.scanId} style={{ borderTop: '0.5px solid var(--border)' }}>
                <td style={td}>{formatDate(h.scannedAt)}</td>
                <td style={td}>{h.overallScore ?? '—'}</td>
                <td style={td}>{change === null ? '—' : `${change > 0 ? '+' : ''}${change}`}</td>
                <td style={{ ...td, textAlign: 'right' }}>
                  {h.scanId === activeScanId ? <span style={{ color: 'var(--text-tertiary)' }}>Viewing</span> : <Link to={`/app/health/scans/${h.scanId}`} style={{ color: 'var(--accent-text)' }}>Open</Link>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </details>
  )
}

const th: React.CSSProperties = { fontWeight: 500, padding: '6px 8px 6px 0' }
const td: React.CSSProperties = { padding: '6px 8px 6px 0', color: 'var(--text-secondary)' }

function EvidencePanel({ scored }: { scored: ScoredHealthPayload }) {
  const ev = scored.scanEvidence
  if (!ev) return null
  return (
    <div style={card}>
      <SectionTitle>How this was measured</SectionTitle>
      <p style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.5, marginTop: 0 }}>
        Every value comes from a read-only query, listed below. Checks Vytal could not measure are left out of the score and never counted as healthy.
      </p>
      {ev.notMeasured.length > 0 && (
        <details open style={{ marginBottom: '10px' }}>
          <summary style={{ fontSize: '12px', fontWeight: 500, cursor: 'pointer' }}>Not measured ({ev.notMeasured.length})</summary>
          <ul style={{ margin: '8px 0 0', paddingLeft: '18px', fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
            {groupReasons(ev.notMeasured).map(g => (
              <li key={g.reason}><span style={{ color: 'var(--text-primary)' }}>{g.metrics.join(', ')}</span>: {g.reason}</li>
            ))}
          </ul>
        </details>
      )}
      <details>
        <summary style={{ fontSize: '12px', fontWeight: 500, cursor: 'pointer' }}>Measured values and sources ({ev.evidence.length})</summary>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', marginTop: '8px' }}>
            <thead>
              <tr style={{ color: 'var(--text-tertiary)', textAlign: 'left' }}>
                <th style={th}>Metric</th><th style={th}>Value</th><th style={th}>Source</th>
              </tr>
            </thead>
            <tbody>
              {ev.evidence.map(e => (
                <tr key={e.metric} style={{ borderTop: '0.5px solid var(--border)', verticalAlign: 'top' }}>
                  <td style={{ ...td, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>{e.metric}</td>
                  <td style={td}>{String(e.value)}</td>
                  <td style={{ ...td, minWidth: '260px' }}>
                    {e.source}
                    {e.note && <div style={{ color: 'var(--text-tertiary)', marginTop: '2px' }}>{e.note}</div>}
                    {e.sampleIds && e.sampleIds.length > 0 && <div style={{ color: 'var(--text-tertiary)', marginTop: '2px' }}>Sample IDs: {e.sampleIds.join(', ')}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  )
}

function groupReasons(items: Array<{ metric: string; reason: string }>) {
  const map = new Map<string, string[]>()
  for (const i of items) map.set(i.reason, [...(map.get(i.reason) ?? []), i.metric])
  return [...map.entries()].map(([reason, metrics]) => ({ reason, metrics }))
}
