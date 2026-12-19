// OpenBot's thin wrappers over the liquid-glass kit (../liquid-glass, MIT, used as installed).
// Change these, never the kit. See docs/liquid-ui/README.md.
//
// Rules every screen follows with these:
// - Anything pressed, typed into, switched or dragged is CSS glass from here or `@/components/ui`;
//   the kit's canvas glass is for static, decorative surfaces only.
// - Cancel beside a primary is `Button variant="outline"` at the primary's size, placed first
//   (in a form dialog: `<DialogCancel />` from `ui/dialog`). Never bare text, never a grey fill.
// - One dialog design: `ui/dialog` for a form, `useConfirm()` for a question. Both have the
//   blurred scrim, grow from whatever opened them, Cancel first; a destructive answer is red.
// - Tabs between two to five views: `SegmentedTabs`, `sm` (32px) in a top bar or drawer header,
//   `md` (40px, the default) in a page; `lg` only beside other 48px controls.
export { type ConfirmOptions, type UseConfirm, useConfirm } from "./confirm";
export {
  GlassCheckbox,
  type GlassCheckboxProps,
  GlassSlider,
  type GlassSliderProps,
  GlassSwitch,
  type GlassSwitchProps,
} from "./glass-controls";
export { GlassIconButton, type GlassIconButtonProps } from "./icon-button";
export { ListRow, type ListRowProps } from "./list-row";
// The names C, D, E and F drew their own versions under; the same components.
export {
  Notice,
  Notice as InlineNotice,
  type NoticeProps,
  type NoticeProps as InlineNoticeProps,
  type NoticeTone,
} from "./notice";
export {
  Pill,
  Pill as StatusPill,
  type PillProps,
  type PillProps as StatusPillProps,
  type PillTone,
} from "./pill";
export {
  PrimaryButton,
  PrimaryButton as PrimaryAction,
  type PrimaryButtonProps,
  type PrimaryButtonProps as PrimaryActionProps,
} from "./primary-button";
export {
  RowAction,
  type RowActionProps,
  RowActions,
  type RowActionsProps,
  SwitchField,
  type SwitchFieldProps,
} from "./row-actions";
export {
  SecondaryGlassButton,
  type SecondaryGlassButtonProps,
} from "./secondary-button";
export {
  type SegmentedTabOption,
  SegmentedTabs,
  type SegmentedTabsProps,
} from "./segmented-tabs";
export {
  Loading,
  type LoadingProps,
  ShimmerBar,
  type ShimmerBarProps,
  ShimmerText,
  type ShimmerTextProps,
} from "./shimmer";
export { SurfacePane, type SurfacePaneProps } from "./surface-pane";
