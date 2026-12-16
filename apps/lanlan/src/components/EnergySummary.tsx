import { useId, useState } from 'react'
import type { Energy } from '../../contract'
import { formatApproxKcal, formatKcalNumber } from '../lib/domainView'
import '../styles/energy.css'

export type EnergySummaryProps = {
  energy: Energy
  servings: number
  compact?: boolean
}

function EnergyChevron() {
  return (
    <span className="energy-chevron" aria-hidden="true">
      <svg
        width={14}
        height={14}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.7}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </span>
  )
}

function summarizeMissingNames(missing: readonly string[]): string {
  if (missing.length === 0) return ''
  if (missing.length <= 3) return missing.join('、')
  return `${missing.slice(0, 3).join('、')} 等 ${missing.length} 项`
}

function sourceBadge(
  energy: Energy,
  isPartial: boolean,
): { label: string; className: string } | null {
  if (energy.kcal === null) return null
  if (isPartial) return { label: '仅计入已知食材', className: 'tag tag-amber' }
  if (energy.source === 'manual') return { label: '手填总热量', className: 'tag tag-olive' }
  if (energy.source === 'ingredients') return { label: '按食材估算', className: 'tag' }
  return { label: '手填与食材合算', className: 'tag' }
}

function formatMetricParts(
  kcal: number,
  exactManual: boolean,
): { prefix: string | null; num: string; unit: string } {
  if (!Number.isFinite(kcal) || kcal <= 0) {
    return { prefix: null, num: '0', unit: '千卡' }
  }
  if (kcal < 0.5) {
    return { prefix: null, num: '< 1', unit: '千卡' }
  }
  const exact = exactManual && Math.abs(kcal - Math.round(kcal)) < 1e-9
  return {
    prefix: exact ? null : '约',
    num: formatKcalNumber(kcal),
    unit: '千卡',
  }
}

export function EnergySummary({ energy, servings, compact = false }: EnergySummaryProps) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()

  const safeServings =
    typeof servings === 'number' && Number.isFinite(servings) && servings > 0 ? servings : 2
  const missing = energy.missing ?? []
  const isUnknown = energy.kcal === null
  const isPartial = !isUnknown && missing.length > 0
  const exactManual = energy.source === 'manual' && missing.length === 0
  const perServingKcal = !isUnknown ? energy.kcal! / safeServings : null
  const badge = sourceBadge(energy, isPartial)
  const missingPreview = summarizeMissingNames(missing)

  const totalParts = !isUnknown ? formatMetricParts(energy.kcal!, exactManual) : null
  const perParts = perServingKcal !== null ? formatMetricParts(perServingKcal, exactManual) : null

  const statusText = (() => {
    if (isUnknown) {
      return missing.length > 0
        ? '现在还算不出热量。可以补上可食部分的克数，或在菜谱中填写总热量。'
        : '拍张照也能先存菜，食材和热量以后再补。'
    }
    if (isPartial) {
      return '这里只统计了有热量数据的部分。'
    }
    if (energy.source === 'manual') {
      return '按菜谱手填的总热量折算。改配方时记得核对这个数。'
    }
    if (energy.kcal === 0) {
      return '已记录的食材都是零热量用料，如清水和食盐。'
    }
    if (energy.source === 'ingredients') {
      return '按每种食材的可食重量换算，已计入全部记录的食材。'
    }
    return '合计包括手填的热量和按食材估算的热量。'
  })()

  const detailsBlock = (
    <div id={detailsId} className="energy-details">
      <p className="energy-detail-row">
        {statusText}
      </p>
      {missing.length > 0 && (
        <p className="energy-detail-row">
          未计入{missing.join('、')}。没有重量或历史数据、食材未收录时会略过这些项。
        </p>
      )}
      <p className="energy-detail-row">
        按 {safeServings} 人份均分，最后四舍五入。实际吃到的量还取决于分菜、剩菜和留在锅里的油。
      </p>
      <p className="energy-detail-row">
        食材参考值来自 USDA FoodData Central（SR Legacy 2018）。热量在餐厅内计算，无需发送给 AI。
      </p>
    </div>
  )

  if (compact) {
    return (
      <div
        className={`energy-compact ${isPartial ? 'is-partial' : ''} ${isUnknown ? 'is-unknown' : ''}`}
      >
        <button
          type="button"
          className="energy-compact-trigger"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => setExpanded(v => !v)}
        >
          <span className="energy-compact-main">
            {isUnknown ? (
              <>
                <span className="energy-compact-figures">热量暂未算出</span>
                {missingPreview && <span>未计入：{missingPreview}</span>}
              </>
            ) : (
              <>
                <span className="energy-compact-figures tabular">
                  {safeServings} 人份 {formatApproxKcal(energy.kcal!, exactManual)} · 每人{' '}
                  {formatApproxKcal(perServingKcal!, exactManual)}
                </span>
                {isPartial && <span className="tag tag-amber">仅计入已知食材</span>}
                {!isPartial && energy.source === 'manual' && (
                  <span className="tag tag-olive">手填</span>
                )}
              </>
            )}
          </span>
          <span className="energy-compact-side">
            <span>{expanded ? '收起' : '说明'}</span>
            <EnergyChevron />
          </span>
        </button>
        {expanded && detailsBlock}
      </div>
    )
  }

  return (
    <div
      className={`energy-card ${isPartial ? 'is-partial' : ''} ${isUnknown ? 'is-unknown' : ''}`}
    >
      <div className="energy-head">
        <div className="energy-title-group">
          <span className="energy-label">热量估算</span>
          {badge && <span className={badge.className}>{badge.label}</span>}
        </div>
        <button
          type="button"
          className="energy-toggle"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => setExpanded(v => !v)}
        >
          <span>{expanded ? '收起说明' : '怎么算的'}</span>
          <EnergyChevron />
        </button>
      </div>

      {isUnknown ? (
        <div className="energy-unknown-body">
          <div className="energy-unknown-main">暂未算出</div>
          <div className="energy-unknown-sub">
            {missing.length > 0
              ? `还缺${missingPreview}的重量或热量数据。`
              : '可以先存菜，以后再补食材重量或总热量。'}
          </div>
        </div>
      ) : (
        <>
          <div className="energy-metrics">
            <div className="energy-metric">
              <span className="energy-metric-caption tabular">
                {isPartial ? `${safeServings} 人份已知合计` : `${safeServings} 人份合计`}
              </span>
              <div className="energy-metric-value">
                {totalParts?.prefix && (
                  <span className="energy-metric-prefix">{totalParts.prefix}</span>
                )}
                <span className="serif tabular energy-metric-num">{totalParts?.num}</span>
                <span className="energy-metric-unit">{totalParts?.unit}</span>
              </div>
            </div>

            <div className="energy-metric">
              <span className="energy-metric-caption">每人平均</span>
              <div className="energy-metric-value">
                {perParts?.prefix && (
                  <span className="energy-metric-prefix">{perParts.prefix}</span>
                )}
                <span className="serif tabular energy-metric-num">{perParts?.num}</span>
                <span className="energy-metric-unit">{perParts?.unit}</span>
              </div>
            </div>
          </div>

          {isPartial && (
            <div className="energy-missing-strip">
              还没算上{missingPreview}。
            </div>
          )}
        </>
      )}

      {expanded && detailsBlock}
    </div>
  )
}
