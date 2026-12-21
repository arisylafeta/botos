/**
 * Public surface of the bot engine: catalogs, finishes, accessories, seeding & playback helpers.
 */

export {
  type AvatarTheme,
  computeTopperPlacement,
  DEFAULT_EYEWEAR,
  DEFAULT_TOPPER,
  EYEWEAR_OPTIONS,
  type EyewearId,
  type EyewearProps,
  renderEyewear,
  renderTopper,
  SAFE_RADIAL_BOUND,
  TOPPER_OPTIONS,
  type TopperId,
  type TopperProps,
} from "./accessories";
export {
  type Block,
  blockAt,
  type Cycle,
  clampDuration,
  defaultCycle,
  MAX_BLOCK,
  MIN_BLOCK,
  makeBlock,
  minDurationOf,
  offsetOf,
  STEP,
  totalDuration,
} from "./cycles";
export {
  BotEngine,
  type BotFrame,
  type Look,
  type RenderedEye,
} from "./engine";
export {
  type BotExpression,
  DEFAULT_EXPRESSION,
  EXPRESSION_BY_ID,
  EXPRESSIONS,
  type ExpressionId,
} from "./expressions";
export {
  DEFAULT_FACE_STYLE,
  FACE_STYLES,
  type FaceLayerProps,
  type FaceStyleId,
  type HeadGaze,
  renderFaceLayer,
} from "./face";
export {
  DEFAULT_FINISH,
  FINISHES,
  type FinishId,
  lightFocus,
  normalizeFinish,
  renderBodySurface,
  renderFinishDefs,
} from "./finishes";
export { followTarget, type GazeScript } from "./gaze";
export { DEMI_VIEWBOX, RAYON } from "./repere";
export {
  type AgentStatus,
  avatarFromSeed,
  type BotAvatarStyle,
  statusToCycle,
} from "./seed";
export type { Silhouette } from "./shape";
export {
  type BotColor,
  type BotShape,
  COLOR_BY_ID,
  COLORS,
  type ColorId,
  DEFAULT_COLOR,
  DEFAULT_SHAPE,
  mixHex,
  SHAPE_BY_ID,
  SHAPES,
  type ShapeId,
} from "./skins";
export { POSES, SEQUENCE, STATE_BY_ID, STATES, type StateId } from "./states";
