/**
 * engine/playback/playheadLook.ts — 试听「色块 + 跳跳球」的**视觉口径**（唯一来源）
 *
 * 为什么单独成文件（adj1326）：同一套试听视觉此前在三个宿主各写一份 ——
 *   - 应用（`ijipu/src/preview/PreviewPane.tsx` + `src/index.css`）：色块直角、2px 透明描边；球是**平面圆**；
 *   - 出片（`ijipu-cp/src/sync/SyncTab.tsx` + `app.css`）：色块 `border-radius: 3px`、描边 55%；球是
 *     **径向渐变立体球**（高光偏左上）+ 外发光；
 *   - 插件（`obsidian-ijipu/src/scorePane.ts`）：只有直角色块，**没有球**。
 * 用户 2026-12-11 的口径是「以 cp 那套为准，进引擎，各子项目统一」——所以数值与拼串只允许在这里定义，
 * 宿主**只消费**，不许再各写一套常量（同族教训见 `docs/ERRORS-LOG.md` 的"数值口径必须同源"）。
 *
 * 颜色基串沿用 {@link PLAYHEAD_COLORS} 的**未闭合 rgba 前缀**（如 `rgba(255, 93, 108,`），
 * 由 {@link playheadBlockFill} / {@link playheadBlockRing} 补上透明度与右括号 ——
 * 这样"按音色/声部换色"的逻辑不变，只统一透明度与圆角。
 */

/** 色块圆角（px，SVG 里对应 `rx`/`ry`） */
export const PLAYHEAD_BLOCK_RADIUS = 3

/** 色块填充透明度（cp 实测 30%） */
export const PLAYHEAD_BLOCK_FILL_ALPHA = 0.3

/** 色块描边透明度（cp 实测 55%；应用原来是 50% 的 inset 描边） */
export const PLAYHEAD_BLOCK_RING_ALPHA = 0.55

/** 跳跳球半径 ÷ 音符字号（应用/出片原来都是 0.28） */
export const PLAYHEAD_BALL_RADIUS_RATIO = 0.28

/**
 * 立体球的高光与边缘（`radial-gradient(circle at 35% 30%, #fff, #ff4d6d 70%)`）。
 *
 * 单独拆出 `centerX/centerY/inner/outer/outerStop` 是给 **SVG 宿主**（Obsidian 插件）用的：
 * SVG 的 `<radialGradient>` 没有"CSS 渐变串"这种写法，只能按这几个字段建 `stop`。
 */
export const PLAYHEAD_BALL_GRADIENT = {
  /** 高光圆心（相对球半径的比例，0~1） */
  centerX: 0.35,
  centerY: 0.3,
  /** 高光色 / 边缘色 */
  inner: '#ffffff',
  outer: '#ff4d6d',
  /** 边缘色在渐变里的位置（0~1） */
  outerStop: 0.7,
} as const

/** 球的外发光（CSS `box-shadow`；SVG 宿主用同色做 `feDropShadow`） */
export const PLAYHEAD_BALL_GLOW = '0 0 10px rgb(255 77 109 / 80%)'

/** 外发光颜色（分离出来给 SVG 滤镜用） */
export const PLAYHEAD_BALL_GLOW_COLOR = 'rgb(255 77 109)'

/** 外发光不透明度 */
export const PLAYHEAD_BALL_GLOW_OPACITY = 0.8

/**
 * 色块填充色：`base` 是 {@link PLAYHEAD_COLORS} 里那串**未闭合**的 rgba 前缀。
 * 例：`playheadBlockFill('rgba(255, 93, 108,')` → `'rgba(255, 93, 108, 0.3)'`。
 */
export function playheadBlockFill(base: string): string {
  return `${base} ${PLAYHEAD_BLOCK_FILL_ALPHA})`
}

/** 色块描边色（同 {@link playheadBlockFill} 的拼法） */
export function playheadBlockRing(base: string): string {
  return `${base} ${PLAYHEAD_BLOCK_RING_ALPHA})`
}

/** 立体球的 CSS 背景（应用/出片预览共用） */
export function playheadBallBackground(): string {
  const g = PLAYHEAD_BALL_GRADIENT
  return `radial-gradient(circle at ${g.centerX * 100}% ${g.centerY * 100}%, ${g.inner}, ${g.outer} ${g.outerStop * 100}%)`
}
