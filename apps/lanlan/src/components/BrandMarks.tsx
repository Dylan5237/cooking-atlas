type SealProps = {
  name?: string
  size?: number
  variant?: 'solid' | 'outline'
  className?: string
}

/**
 * 朱红印记：默认“兰”字使用纯矢量笔画与 icon.svg 同源，
 * 若用户自定义店名且非“兰”字开头，则呈现衬线首字印章。
 */
export function LanlanSeal({
  name,
  size = 32,
  variant = 'solid',
  className = '',
}: SealProps) {
  const cleanName = (name ?? '').trim()
  const isLan = !cleanName || cleanName.startsWith('兰')
  const char = cleanName ? cleanName.slice(0, 1) : '兰'

  const bgFill = variant === 'solid' ? '#B33F2A' : '#F6F3EC'
  const outerStroke = variant === 'solid' ? 'none' : '#B33F2A'
  const innerStroke = variant === 'solid' ? '#FCFBF8' : '#B33F2A'
  const innerOpacity = variant === 'solid' ? 0.36 : 0.34
  const glyphColor = variant === 'solid' ? '#FCFBF8' : '#B33F2A'

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      aria-hidden="true"
      className={className}
      style={{ flexShrink: 0, display: 'block' }}
    >
      <rect
        x="1"
        y="1"
        width="38"
        height="38"
        rx="7"
        fill={bgFill}
        stroke={outerStroke}
        strokeWidth={variant === 'solid' ? 0 : 1.4}
      />
      <rect
        x="4"
        y="4"
        width="32"
        height="32"
        rx="4.5"
        fill="none"
        stroke={innerStroke}
        strokeOpacity={innerOpacity}
        strokeWidth="1"
      />
      {isLan ? (
        <g
          fill="none"
          stroke={glyphColor}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M15.2 11.5 L17.3 14.9" strokeWidth="2.1" />
          <path d="M24.8 11.1 L22.1 15.1" strokeWidth="2.1" />
          <path d="M11.6 18.2 L28.4 18.2" strokeWidth="2.1" />
          <path d="M13.6 23.6 L26.4 23.6" strokeWidth="2" />
          <path d="M9.8 29.5 L30.2 29.5" strokeWidth="2.2" />
        </g>
      ) : (
        <text
          x="20"
          y="25.8"
          textAnchor="middle"
          fontFamily="var(--font-serif)"
          fontSize="19"
          fontWeight="600"
          fill={glyphColor}
        >
          {char}
        </text>
      )}
    </svg>
  )
}

/**
 * 门面夜灯餐桌静物线描：克制单线手绘质感，与棉纸炭墨体系融为一体。
 */
export function BistroWelcomeIllustration({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 280 112"
      fill="none"
      aria-hidden="true"
      className={className}
      style={{ width: '100%', maxWidth: 264, height: 'auto', display: 'block', margin: '0 auto' }}
    >
      {/* 桌沿细线 */}
      <path d="M22 92 H258" stroke="#231D18" strokeOpacity="0.22" strokeWidth="1.2" strokeLinecap="round" />
      <path d="M52 98 H228" stroke="#231D18" strokeOpacity="0.09" strokeWidth="1" strokeLinecap="round" />

      {/* 左侧纤细兰叶与花枝 */}
      <path
        d="M58 92 C57 76 54 62 45 48"
        stroke="#231D18"
        strokeOpacity="0.58"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
      <path
        d="M58 92 C61 74 68 58 76 44"
        stroke="#231D18"
        strokeOpacity="0.48"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <path
        d="M57 92 C64 81 73 74 84 71"
        stroke="#3F6148"
        strokeOpacity="0.65"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <circle cx="44" cy="46" r="2.2" fill="#B33F2A" fillOpacity="0.72" />

      {/* 左侧小杯盏 */}
      <path
        d="M84 79 H104 L101 90 C100.5 91.2 99.5 92 98 92 H90 C88.5 92 87.5 91.2 87 90 Z"
        fill="#EFEAE0"
        stroke="#231D18"
        strokeOpacity="0.62"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />

      {/* 中央温润陶碗与两缕热气 */}
      <path
        d="M126 42 C123 36 128 31 125 25"
        stroke="#231D18"
        strokeOpacity="0.32"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <path
        d="M142 39 C139 33 145 27 141 20"
        stroke="#B33F2A"
        strokeOpacity="0.52"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <path
        d="M156 43 C154 37 159 32 156 26"
        stroke="#231D18"
        strokeOpacity="0.28"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <ellipse cx="141" cy="60" rx="34" ry="7.5" fill="#FCFBF8" stroke="#231D18" strokeOpacity="0.68" strokeWidth="1.35" />
      <path
        d="M107 60 C108 77 121 88 141 88 C161 88 174 77 175 60"
        fill="#EFEAE0"
        stroke="#231D18"
        strokeOpacity="0.68"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      <path d="M129 88 V92 H153 V88" stroke="#231D18" strokeOpacity="0.65" strokeWidth="1.25" strokeLinejoin="round" />

      {/* 右侧筷架与双筷 */}
      <path
        d="M192 88 C195 85 201 85 204 88 V92 H192 Z"
        fill="#FCFBF8"
        stroke="#231D18"
        strokeOpacity="0.6"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path d="M188 86 L236 74" stroke="#231D18" strokeOpacity="0.66" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M190 89 L238 80" stroke="#231D18" strokeOpacity="0.52" strokeWidth="1.3" strokeLinecap="round" />

      {/* 餐桌上的小圆朱红印点 */}
      <circle cx="218" cy="61" r="2.5" fill="#B33F2A" fillOpacity="0.82" />
    </svg>
  )
}

/**
 * 空餐牌状态线描：区分主厨待落笔餐牌 vs 品鉴官待点菜席位。
 */
export function EmptyMenuIllustration({
  role,
  className = '',
}: {
  role: 'chef' | 'taster'
  className?: string
}) {
  if (role === 'chef') {
    return (
      <svg
        viewBox="0 0 220 112"
        fill="none"
        aria-hidden="true"
        className={className}
        style={{ width: '100%', maxWidth: 210, height: 'auto', display: 'block', margin: '0 auto' }}
      >
        <path d="M24 96 H196" stroke="#231D18" strokeOpacity="0.2" strokeWidth="1.2" strokeLinecap="round" />
        {/* 左侧纤细兰叶 */}
        <path d="M46 96 C44 80 41 68 34 56" stroke="#231D18" strokeOpacity="0.45" strokeWidth="1.2" strokeLinecap="round" />
        <path d="M46 96 C49 82 54 71 61 63" stroke="#3F6148" strokeOpacity="0.55" strokeWidth="1.2" strokeLinecap="round" />

        {/* 立式双线空白餐牌 */}
        <rect
          x="74"
          y="20"
          width="72"
          height="76"
          rx="4"
          fill="#FCFBF8"
          stroke="#231D18"
          strokeOpacity="0.68"
          strokeWidth="1.35"
        />
        <rect
          x="80"
          y="26"
          width="60"
          height="64"
          rx="2"
          fill="none"
          stroke="#231D18"
          strokeOpacity="0.16"
          strokeWidth="1"
        />
        {/* 餐牌右上微小朱红印记 */}
        <rect x="125" y="31" width="9" height="9" rx="1.5" fill="#B33F2A" fillOpacity="0.85" />
        {/* 待写菜名的细横线 */}
        <path d="M91 48 H129" stroke="#231D18" strokeOpacity="0.5" strokeWidth="1.35" strokeLinecap="round" />
        <path d="M95 59 H125" stroke="#231D18" strokeOpacity="0.24" strokeWidth="1.2" strokeLinecap="round" />
        <path d="M99 69 H121" stroke="#231D18" strokeOpacity="0.18" strokeWidth="1.2" strokeLinecap="round" strokeDasharray="3 3" />

        {/* 右侧小调料碟 */}
        <ellipse cx="172" cy="88" rx="14" ry="4.5" fill="#EFEAE0" stroke="#231D18" strokeOpacity="0.55" strokeWidth="1.2" />
        <path d="M159 89 C161 94 166 96 172 96 C178 96 183 94 185 89" stroke="#231D18" strokeOpacity="0.55" strokeWidth="1.2" />
      </svg>
    )
  }

  return (
    <svg
      viewBox="0 0 220 112"
      fill="none"
      aria-hidden="true"
      className={className}
      style={{ width: '100%', maxWidth: 210, height: 'auto', display: 'block', margin: '0 auto' }}
    >
      <path d="M24 96 H196" stroke="#231D18" strokeOpacity="0.2" strokeWidth="1.2" strokeLinecap="round" />
      {/* 瓷盘 */}
      <circle cx="96" cy="58" r="31" fill="#FCFBF8" stroke="#231D18" strokeOpacity="0.68" strokeWidth="1.35" />
      <circle cx="96" cy="58" r="21" fill="#EFEAE0" fillOpacity="0.55" stroke="#231D18" strokeOpacity="0.22" strokeWidth="1" />
      {/* 盘侧双筷 */}
      <path d="M139 32 V86" stroke="#231D18" strokeOpacity="0.62" strokeWidth="1.35" strokeLinecap="round" />
      <path d="M145 34 V86" stroke="#231D18" strokeOpacity="0.48" strokeWidth="1.35" strokeLinecap="round" />
      {/* 右侧折角许愿纸签 */}
      <path
        d="M158 56 H184 L190 62 V88 H158 Z"
        fill="#FCFBF8"
        stroke="#231D18"
        strokeOpacity="0.6"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <path d="M184 56 V62 H190" stroke="#231D18" strokeOpacity="0.4" strokeWidth="1.1" strokeLinejoin="round" />
      <path d="M164 69 H182" stroke="#B33F2A" strokeOpacity="0.72" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M164 76 H178" stroke="#231D18" strokeOpacity="0.28" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

/**
 * 杂志细线分隔：左右渐隐 1px 细线 + 居中微朱红菱点。
 */
export function EditorialDivider({
  compact = false,
  className = '',
}: {
  compact?: boolean
  className?: string
}) {
  return (
    <div
      aria-hidden="true"
      className={`editorial-divider ${compact ? 'compact' : ''} ${className}`}
    >
      <span className="editorial-divider-line" />
      <span className="editorial-divider-dot" />
      <span className="editorial-divider-line" />
    </div>
  )
}
