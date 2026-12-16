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
        ? `当前缺少可算克重或匹配条目（${missing.length} 项未计入），暂不估算为 0。`
        : '暂未录入食材克重或手填热量；拍张照也能先存菜，营养数据以后随手补。'
    }
    if (isPartial) {
      return `已按有克重记录的食材换算，另有 ${missing.length} 项未计入，当前数值仅统计已知部分。`
    }
    if (energy.source === 'manual') {
      return '按整份菜谱手填千卡并依当前份数折算；更改配方或食材时记得核对。'
    }
    if (energy.kcal === 0) {
      return '所列食材经核对均为已知 0 千卡用料（如清水、食盐）。'
    }
    if (energy.source === 'ingredients') {
      return '已计入全部已填写食材（含清水、食盐等确认 0 千卡用料），先按份数折算后再四舍五入。'
    }
    return '由手填热量与按食材估算合并计算，先按份数折算后再四舍五入。'
  })()

  const detailsBlock = (
    <div id={detailsId} className="energy-details">
      <p className="energy-detail-row">
        <strong>计算说明：</strong>
        {statusText}
      </p>
      {missing.length > 0 && (
        <p className="energy-detail-row">
          <strong>未计入项（{missing.length}）：</strong>
          {missing.join('、')}（未收录、缺少克重，或仅填了「个 / 瓣 / 勺 / ml / 适量」及无能量快照时，不按 0 计算）。
        </p>
      )}
      <p className="energy-detail-row">
        <strong>精度规则：</strong>
        先按所选 {safeServings} 人份折算，展示时再四舍五入；大于 0 但不足 0.5 千卡记为「&lt; 1 千卡」。
      </p>
      <p className="energy-detail-row">
        <strong>数据来源与差异：</strong>
        参考美国农业部 USDA FoodData Central（SR Legacy 2018-04）每 100 克可食部数据，应用内本地换算。仅反映菜谱用料，实际摄入会因各自夹菜量、剩菜及锅中留油/汤汁而有差异，仅供参考。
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
          <span>{expanded ? '收起依据' : '依据与口径'}</span>
          <EnergyChevron />
        </button>
      </div>

      {isUnknown ? (
        <div className="energy-unknown-body">
          <div className="energy-unknown-main">暂未算出</div>
          <div className="energy-unknown-sub">
            {missing.length > 0
              ? `未计入：${missingPreview}。缺少克重或未收录时不按 0 估算。`
              : '未录入食材克重或手填总量，不影响保存、点单与下厨。'}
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
              未计入（{missing.length} 项）：{missingPreview}。当前数字仅统计已知部分，并非整份完整热量。
            </div>
          )}
        </>
      )}

      {expanded && detailsBlock}
    </div>
  )
}
