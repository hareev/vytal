import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { EstateOrg, ScoredHealthPayload } from '@/types/health'
import { fetchEstate, USE_DEMO_DATA } from '@/lib/health/estateApi'
import {
  BandBadge, CliSteps, DemoBanner, SectionTitle, Sparkline, card, platformLabel, relativeTime, scoreBand,
} from '@/components/health/shared'

// CRM health, estate view: every CRM org the team has scanned from the CLI,
// weakest first, with its trend. This is the page business and product people
// read; onboarding and scanning happen in the CLI.

const DIMENSION_LABELS: Record<keyof ScoredHealthPayload['dimensions'], string> = {
  schema: 'Schema', automation: 'Automation', dataQuality: 'Data quality',
  security: 'Security', adoption: 'Adoption', processFit: 'Process fit',
}

export function Estate() {
  const navigate = useNavigate()
  const [orgs, setOrgs] = useState<EstateOrg[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showCli, setShowCli] = useState(false)

  useEffect(() => {
    fetchEstate().then(setOrgs).catch(e => setError((e as Error).message))
  }, [])

  const scoredOrgs = (orgs ?? []).filter(o => o.overallScore !== null)
  const average = scoredOrgs.length ? Math.round(scoredOrgs.reduce((n, o) => n + o.overallScore!, 0) / scoredOrgs.length) : null
  const critical = (orgs ?? []).reduce((n, o) => n + o.criticalCount, 0)
  const latest = (orgs ?? []).reduce<string | null>((m, o) => (!m || o.scannedAt > m ? o.scannedAt : m), null)
  const empty = orgs !== null && orgs.length === 0

  return (
    <div style={{ padding: '24px', maxWidth: '1180px', width: '100%', margin: '0 auto', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '16px', flexWrap: 'wrap', marginBottom: '16px' }}>
        <div>
          <h1 style={{ fontSize: '20px', fontWeight: 600, letterSpacing: '-0.02em', margin: '0 0 4px' }}>CRM health</h1>
          <p style={{ fontSize: '13px', color: 'var(--text-secondary)', margin: 0, maxWidth: '640px', lineHeight: 1.5 }}>
            Every CRM org your team scans, in one place. Developers onboard orgs and run scans with the Vytal CLI; the results land here.
          </p>
        </div>
        {!empty && (
          <button onClick={() => setShowCli(v => !v)} style={{ fontSize: '12px', padding: '6px 12px', borderRadius: '8px', border: '0.5px solid var(--border)', background: 'var(--bg-card)', cursor: 'pointer', color: 'var(--text-secondary)' }}>
            {showCli ? 'Hide CLI steps' : 'Add an org (CLI)'}
          </button>
        )}
      </div>

      {USE_DEMO_DATA && <DemoBanner />}

      {error && <div style={{ ...card, color: 'var(--danger-text)', fontSize: '13px', marginBottom: '16px' }}>Could not load the estate: {error}</div>}

      {orgs === null && !error && <p style={{ fontSize: '13px', color: 'var(--text-tertiary)' }}>Loading…</p>}

      {empty && (
        <div style={{ ...card, maxWidth: '720px' }}>
          <SectionTitle>No CRM orgs scanned yet</SectionTitle>
          <p style={{ fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.5, marginTop: 0 }}>
            Ask a developer to onboard your CRM orgs with the CLI. Each scan they push shows up here with its score, findings, evidence and AI recommendations.
          </p>
          <CliSteps />
        </div>
      )}

      {showCli && !empty && (
        <div style={{ ...card, marginBottom: '16px' }}>
          <SectionTitle>Onboard a CRM org from the CLI</SectionTitle>
          <CliSteps />
        </div>
      )}

      {orgs && orgs.length > 0 && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '12px', marginBottom: '16px' }}>
            <Kpi label="CRM orgs" value={String(orgs.length)} sub={summarisePlatforms(orgs)} />
            <Kpi label="Average health" value={average === null ? '—' : String(average)} unit={average === null ? '' : '/100'} sub={average === null ? 'No scored orgs' : scoreBand(average).label} />
            <Kpi label="Critical issues" value={String(critical)} sub={critical ? 'Across all orgs' : 'None open'} warn={critical > 0} />
            <Kpi label="Last scan" value={latest ? relativeTime(latest) : '—'} sub="Pushed from the CLI" />
          </div>

          <div style={{ ...card, padding: '8px 0' }}>
            <div style={{ padding: '8px 20px 4px', fontSize: '11px', color: 'var(--text-tertiary)' }}>Weakest first. Select an org for its full report.</div>
            {orgs.map(org => (
              <OrgRow key={org.key} org={org} onOpen={() => navigate(`/app/health/scans/${org.latestScanId}`)} />
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function summarisePlatforms(orgs: EstateOrg[]): string {
  const counts = new Map<string, number>()
  for (const o of orgs) counts.set(platformLabel(o.platform), (counts.get(platformLabel(o.platform)) ?? 0) + 1)
  return [...counts.entries()].map(([p, n]) => `${n} ${p}`).join(' · ')
}

function Kpi({ label, value, unit, sub, warn }: { label: string; value: string; unit?: string; sub?: string; warn?: boolean }) {
  return (
    <div style={{ background: 'var(--bg-card)', border: '0.5px solid var(--border)', borderRadius: '12px', padding: '14px 16px', minWidth: 0 }}>
      <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '4px' }}>{label}</div>
      <div style={{ fontSize: '22px', fontWeight: 600, color: warn ? 'var(--danger-text)' : 'var(--text-primary)' }}>
        {value}<span style={{ fontSize: '13px', fontWeight: 400, color: 'var(--text-tertiary)' }}>{unit}</span>
      </div>
      {sub && <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '2px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub}</div>}
    </div>
  )
}

function OrgRow({ org, onOpen }: { org: EstateOrg; onOpen: () => void }) {
  const points = org.history.filter(h => h.overallScore !== null)
  const change = points.length >= 2 ? points[points.length - 1].overallScore! - points[points.length - 2].overallScore! : null
  const dims = Object.entries(org.dimensionScores).filter(([, s]) => s !== null) as Array<[keyof typeof DIMENSION_LABELS, number]>
  const weakest = dims.sort((a, b) => a[1] - b[1])[0]
  const unmeasured = Object.values(org.dimensionScores).filter(s => s === null).length

  return (
    <button
      onClick={onOpen}
      style={{
        display: 'grid', gridTemplateColumns: 'minmax(200px, 2.2fr) minmax(110px, 1fr) minmax(130px, 1fr) minmax(150px, 1.3fr)',
        gap: '16px', alignItems: 'center', width: '100%', textAlign: 'left', padding: '14px 20px',
        border: 'none', borderTop: '0.5px solid var(--border)', background: 'transparent', cursor: 'pointer', color: 'inherit', font: 'inherit',
      }}
      className="estate-row"
    >
      <div style={{ minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '3px' }}>
          <span style={{ fontSize: '10px', fontWeight: 500, padding: '1px 6px', borderRadius: '4px', background: 'var(--bg-secondary)', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
            {platformLabel(org.platform)}
          </span>
          <span style={{ fontSize: '14px', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{org.orgName}</span>
        </div>
        <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {org.orgUrl?.replace(/^https?:\/\//, '') ?? '—'} · scanned {relativeTime(org.scannedAt)}
        </div>
      </div>

      <div>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
          <span style={{ fontSize: '22px', fontWeight: 600 }}>{org.overallScore ?? '—'}</span>
          {change !== null && (
            <span style={{ fontSize: '11px', fontWeight: 500, color: change > 0 ? 'var(--success-text)' : change < 0 ? 'var(--danger-text)' : 'var(--text-tertiary)' }}>
              {change > 0 ? `▲ ${change}` : change < 0 ? `▼ ${-change}` : 'no change'}
            </span>
          )}
        </div>
        <BandBadge score={org.overallScore} />
      </div>

      <div>
        <Sparkline points={org.history} />
        <div style={{ fontSize: '10px', color: 'var(--text-tertiary)', marginTop: '2px' }}>{org.history.length} scan{org.history.length === 1 ? '' : 's'}</div>
      </div>

      <div style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.6, minWidth: 0 }}>
        {weakest && <div>Weakest: <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{DIMENSION_LABELS[weakest[0]]} {weakest[1]}</span></div>}
        <div>
          {org.criticalCount > 0
            ? <span style={{ color: 'var(--danger-text)' }}>{org.criticalCount} critical</span>
            : <span>0 critical</span>}
          {' · '}{org.issueCount} issues
        </div>
        {(unmeasured > 0 || (org.checksMeasured !== null && org.checksTotal !== null)) && (
          <div style={{ color: 'var(--text-tertiary)', fontSize: '11px' }}>
            {org.checksMeasured ?? '?'}/{org.checksTotal ?? '?'} checks measured{unmeasured ? `, ${unmeasured} area${unmeasured === 1 ? '' : 's'} not measured` : ''}
          </div>
        )}
      </div>
    </button>
  )
}
