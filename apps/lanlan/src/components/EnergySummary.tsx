import { useId, useState } from 'react'
import type { Energy } from '../../contract'
import { formatApproxKcal, formatKcalNumber } from '../lib/domainView'
import '../styles/energy.css'

export type EnergySummaryProps = {
  energy: Energy
  servings: number
  compact?: boolean
  scopeLabel?: string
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
  isUnknown: boolean,
  isPartial: boolean,
  isTrueZero: boolean,
): { label: string; className: string } | null {
  if (isUnknown) return { label: '热量未知', className: 'tag' }
  if (isPartial) return { label: '仅已知部分', className: 'tag tag-amber' }
  if (isTrueZero) {
    return energy.source === 'manual'
      ? { label: '手填 0 千卡', className: 'tag tag-olive' }
      : { label: '确认 0 千卡', className: 'tag tag-olive' }
  }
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

export function EnergySummary({
  energy,
  servings,
  compact = false,
  scopeLabel,
}: EnergySummaryProps) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()

  const safeServings =
    typeof servings === 'number' && Number.isFinite(servings) && servings > 0 ? servings : 2
  const missing = energy.missing ?? []
  const isUnknown = energy.kcal === null || (energy.kcal === 0 && missing.length > 0)
  const isPartial = !isUnknown && missing.length > 0
  const isTrueZero = !isUnknown && !isPartial && energy.kcal === 0
  const exactManual = energy.source === 'manual' && missing.length === 0
  const perServingKcal = !isUnknown ? energy.kcal! / safeServings : null
  const badge = sourceBadge(energy, isUnknown, isPartial, isTrueZero)
  const missingPreview = summarizeMissingNames(missing)

  const totalParts = !isUnknown ? formatMetricParts(energy.kcal!, exactManual) : null
  const perParts = perServingKcal !== null ? formatMetricParts(perServingKcal, exactManual) : null

  const stateClass = `${isPartial ? 'is-partial' : ''} ${isUnknown ? 'is-unknown' : ''} ${isTrueZero ? 'is-zero' : ''}`.trim()

  const statusText = (() => {
    if (isUnknown) {
      return missing.length > 0
        ? '缺少克重或热量参考值，可在菜谱中补克重或手填总热量。'
        : '尚未填克重或总热量，可先存菜稍后补充。'
    }
    if (isPartial) {
      return '以上小计仅含已算出的食材，缺项会导致明显偏低，不能当作整份热量。'
    }
    if (isTrueZero) {
      return energy.source === 'manual'
        ? '按手填 0 千卡计入，改配方时请同步核对。'
        : '已计入全部记录的食材或手填热量。'
    }
    if (energy.source === 'manual') {
      return '按菜谱手填总热量折算并计入全部份量，改配方时请同步核对。'
    }
    if (energy.source === 'ingredients') {
      return '按各食材可食重量换算，已计入全部记录的食材。'
    }
    return '合计包含手填热量与按食材估算的热量。'
  })()

  const detailsBlock = (
    <div id={detailsId} className="energy-details">
      <p className="energy-detail-row">
        {isPartial ? <strong>{statusText}</strong> : statusText}
      </p>
      {missing.length > 0 && (
        <p className="energy-detail-row energy-detail-missing">
          <strong>未计入（共 {missing.length} 项）：</strong>
          {missing.join('、')}。缺少可食部克重、使用非重量单位（如个、根、适量）或食材表未收录时会略过这些项。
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
      <div className={`energy-compact ${stateClass}`}>
        <button
          type="button"
          className="energy-compact-trigger"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => setExpanded(v => !v)}
        >
          <span className="energy-compact-head">
            <span className="energy-compact-main">
              {isUnknown ? (
                <>
                  {scopeLabel && <span className="tag">{scopeLabel}</span>}
                  <span className="tag">热量未知</span>
                  <span className="energy-compact-figures">暂时算不出</span>
                </>
              ) : isPartial ? (
                <>
                  {scopeLabel && <span className="tag">{scopeLabel}</span>}
                  <span className="tag tag-amber">仅已知部分</span>
                  <span className="energy-compact-partial-title">热量未算全</span>
                </>
              ) : isTrueZero ? (
                <>
                  {scopeLabel && <span className="tag">{scopeLabel}</span>}
                  <span className="tag tag-olive">
                    {energy.source === 'manual' ? '手填 0 千卡' : '确认 0 千卡'}
                  </span>
                  <span className="energy-compact-figures tabular">
                    <span className="energy-nowrap">{safeServings} 人份 0 千卡</span>
                    <span aria-hidden="true"> · </span>
                    <span className="energy-nowrap">每人 0 千卡</span>
                  </span>
                </>
              ) : (
                <>
                  {scopeLabel && <span className="tag">{scopeLabel}</span>}
                  <span className="energy-compact-figures tabular">
                    <span className="energy-nowrap">
                      {safeServings} 人份 {formatApproxKcal(energy.kcal!, exactManual)}
                    </span>
                    <span aria-hidden="true"> · </span>
                    <span className="energy-nowrap">
                      每人 {formatApproxKcal(perServingKcal!, exactManual)}
                    </span>
                  </span>
                  {energy.source === 'manual' && <span className="tag tag-olive">手填</span>}
                </>
              )}
            </span>
            <span className="energy-compact-side">
              <span>{expanded ? '收起' : '怎么算的'}</span>
              <EnergyChevron />
            </span>
          </span>
          {isUnknown && missingPreview && (
            <span className="energy-compact-missing">
              未计入（{missing.length} 项）：{missingPreview}
            </span>
          )}
          {isPartial && (
            <>
              <span className="energy-compact-missing">
                未计入（{missing.length} 项）：{missingPreview}
              </span>
              <span className="energy-compact-subtotal tabular">
                <span className="energy-partial-subtotal-label">
                  已知小计（{safeServings} 人份，非整份）
                </span>
                <span className="energy-partial-subtotal-values">
                  <span className="energy-nowrap">{formatApproxKcal(energy.kcal!, false)}</span>
                  <span aria-hidden="true"> · </span>
                  <span className="energy-nowrap">人均 {formatApproxKcal(perServingKcal!, false)}</span>
                </span>
              </span>
            </>
          )}
        </button>
        {expanded && detailsBlock}
      </div>
    )
  }

  return (
    <div className={`energy-card ${stateClass}`}>
      <div className="energy-head">
        <div className="energy-title-group">
          <span className="energy-label">
            {scopeLabel ? `${scopeLabel} · 热量估算` : '热量估算'}
          </span>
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
          <div className="energy-unknown-main">暂时算不出热量</div>
          {missing.length > 0 ? (
            <div className="energy-missing-strip">
              <div>
                <strong>未计入（{missing.length} 项）：</strong>
                {missingPreview}
              </div>
            </div>
          ) : (
            <div className="energy-unknown-sub">
              尚未填写克重或总热量，可先存菜稍后补。
            </div>
          )}
        </div>
      ) : isPartial ? (
        <div className="energy-partial-body">
          <div className="energy-partial-headline">热量未算全，请勿当作整份</div>
          <div className="energy-missing-strip" role="note">
            <div>
              <strong>未计入（{missing.length} 项）：</strong>
              {missingPreview}
            </div>
          </div>
          <div className="energy-partial-subtotal tabular">
            <span className="energy-partial-subtotal-label">
              已知小计（{safeServings} 人份，非整份）
            </span>
            <span className="energy-partial-subtotal-values">
              <span className="energy-nowrap">{formatApproxKcal(energy.kcal!, false)}</span>
              <span aria-hidden="true"> · </span>
              <span className="energy-nowrap">人均 {formatApproxKcal(perServingKcal!, false)}</span>
            </span>
          </div>
        </div>
      ) : (
        <>
          <div className="energy-metrics">
            <div className="energy-metric">
              <span className="energy-metric-caption tabular">
                {`${safeServings} 人份合计`}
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

          {isTrueZero && (
            <div className="energy-zero-strip" role="note">
              {energy.source === 'manual'
                ? '按手填 0 千卡计入。'
                : '已计入全部记录的食材。'}
            </div>
          )}
        </>
      )}

      {expanded && detailsBlock}
    </div>
  )
}
