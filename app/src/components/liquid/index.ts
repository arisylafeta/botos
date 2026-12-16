// OpenBot's thin wrappers over the liquid-glass kit (../liquid-glass, MIT, used as installed).
// Change these, never the kit. See docs/liquid-ui/README.md.
export { type ConfirmOptions, type UseConfirm, useConfirm } from "./confirm";
export { type GlassIconButtonProps, GlassIconButton } from "./icon-button";
export {
  type SegmentedTabOption,
  type SegmentedTabsProps,
  SegmentedTabs,
} from "./segmented-tabs";
export {
  type LoadingProps,
  Loading,
  type ShimmerBarProps,
  ShimmerBar,
  type ShimmerTextProps,
  ShimmerText,
} from "./shimmer";
export { type SurfacePaneProps, SurfacePane } from "./surface-pane";
export { type NoticeProps, type NoticeTone, Notice } from "./notice";
export { type PillProps, type PillTone, Pill } from "./pill";
export { type PrimaryButtonProps, PrimaryButton } from "./primary-button";
export {
  type GlassCheckboxProps,
  GlassCheckbox,
  type GlassSliderProps,
  GlassSlider,
  type GlassSwitchProps,
  GlassSwitch,
} from "./glass-controls";
export { type ListRowProps, ListRow } from "./list-row";
export {
  type RowActionProps,
  RowAction,
  type RowActionsProps,
  RowActions,
  type SwitchFieldProps,
  SwitchField,
} from "./row-actions";
// The names C, D, E and F drew their own versions under; the same components.
export {
  Notice as InlineNotice,
  type NoticeProps as InlineNoticeProps,
} from "./notice";
export { Pill as StatusPill, type PillProps as StatusPillProps } from "./pill";
export {
  PrimaryButton as PrimaryAction,
  type PrimaryButtonProps as PrimaryActionProps,
} from "./primary-button";
