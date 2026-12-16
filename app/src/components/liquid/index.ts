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
