import { type ComponentProps, useId } from "react";

/*
 * Supabots brand mark: "01 Twin Blobs" in the Arcade Vivid palette.
 *
 * Geometry is the exact output of `logoSVG(CONCEPTS[0], { palette: "arcade", expr: "eyes" })` from
 * the Supabots logo playground (viewBox 0 0 64 64): a sky-blue cloud bot peeking over the shoulder
 * of a coral squircle bot, cut apart by a 2.4-unit negative-space seam (a mask stroking the front
 * squircle at twice the seam), with sphere-projected capsule eyes and a matte radial highlight.
 * Pure SVG, no filters. `public/favicon.svg` carries the same drawing.
 */

/** Arcade Vivid: coral front bot, blue back bot, and the matte light/shade stops for each. */
export const SUPABOTS_ARCADE_VIVID = {
  coral: {
    light: "#fc8a75",
    base: "#FF4522",
    shade: "#f83414",
    edge: "#f42608",
  },
  blue: {
    light: "#769cef",
    base: "#2563EB",
    shade: "#1351e9",
    edge: "#1048dd",
  },
  eye: "#fafafa",
} as const;

const SQUIRCLE =
  "M42.65 39.5C42.65 40.06 42.66 40.62 42.65 41.19C42.65 41.76 42.65 42.33 42.65 42.91C42.64 43.49 42.64 44.09 42.62 44.69C42.6 45.3 42.58 45.92 42.53 46.55C42.48 47.19 42.43 47.84 42.32 48.49C42.21 49.14 42.09 49.81 41.89 50.45C41.69 51.09 41.45 51.74 41.12 52.32C40.79 52.9 40.39 53.46 39.92 53.92C39.46 54.39 38.9 54.79 38.32 55.12C37.74 55.45 37.09 55.69 36.45 55.89C35.81 56.09 35.14 56.21 34.49 56.32C33.84 56.43 33.19 56.48 32.55 56.53C31.92 56.58 31.3 56.6 30.69 56.62C30.09 56.64 29.49 56.64 28.91 56.65C28.33 56.65 27.76 56.65 27.19 56.65C26.62 56.66 26.06 56.65 25.5 56.65C24.94 56.65 24.38 56.66 23.81 56.65C23.24 56.65 22.67 56.65 22.09 56.65C21.51 56.64 20.91 56.64 20.31 56.62C19.7 56.6 19.08 56.58 18.45 56.53C17.81 56.48 17.16 56.43 16.51 56.32C15.86 56.21 15.19 56.09 14.55 55.89C13.91 55.69 13.26 55.45 12.68 55.12C12.1 54.79 11.54 54.39 11.08 53.92C10.61 53.46 10.21 52.9 9.88 52.32C9.55 51.74 9.31 51.09 9.11 50.45C8.91 49.81 8.79 49.14 8.68 48.49C8.57 47.84 8.52 47.19 8.47 46.55C8.42 45.92 8.4 45.3 8.38 44.69C8.36 44.09 8.36 43.49 8.35 42.91C8.35 42.33 8.35 41.76 8.35 41.19C8.34 40.62 8.35 40.06 8.35 39.5C8.35 38.94 8.34 38.38 8.35 37.81C8.35 37.24 8.35 36.67 8.35 36.09C8.36 35.51 8.36 34.91 8.38 34.31C8.4 33.7 8.42 33.08 8.47 32.45C8.52 31.81 8.57 31.16 8.68 30.51C8.79 29.86 8.91 29.19 9.11 28.55C9.31 27.91 9.55 27.26 9.88 26.68C10.21 26.1 10.61 25.54 11.08 25.08C11.54 24.61 12.1 24.21 12.68 23.88C13.26 23.55 13.91 23.31 14.55 23.11C15.19 22.91 15.86 22.79 16.51 22.68C17.16 22.57 17.81 22.52 18.45 22.47C19.08 22.42 19.7 22.4 20.31 22.38C20.91 22.36 21.51 22.36 22.09 22.35C22.67 22.35 23.24 22.35 23.81 22.35C24.38 22.34 24.94 22.35 25.5 22.35C26.06 22.35 26.62 22.34 27.19 22.35C27.76 22.35 28.33 22.35 28.91 22.35C29.49 22.36 30.09 22.36 30.69 22.38C31.3 22.4 31.92 22.42 32.55 22.47C33.19 22.52 33.84 22.57 34.49 22.68C35.14 22.79 35.81 22.91 36.45 23.11C37.09 23.31 37.74 23.55 38.32 23.88C38.9 24.21 39.46 24.61 39.92 25.08C40.39 25.54 40.79 26.1 41.12 26.68C41.45 27.26 41.69 27.91 41.89 28.55C42.09 29.19 42.21 29.86 42.32 30.51C42.43 31.16 42.48 31.81 42.53 32.45C42.58 33.08 42.6 33.7 42.62 34.31C42.64 34.91 42.64 35.51 42.65 36.09C42.65 36.67 42.65 37.24 42.65 37.81C42.66 38.38 42.65 38.94 42.65 39.5Z";

const CLOUD =
  "M56.37 23.5C56.37 23.97 56.8 24.43 56.94 24.92C57.09 25.41 57.19 25.92 57.25 26.43C57.3 26.94 57.31 27.47 57.26 27.98C57.22 28.49 57.13 29.01 56.99 29.5C56.85 30 56.66 30.49 56.44 30.95C56.21 31.41 55.93 31.86 55.62 32.27C55.31 32.68 54.95 33.06 54.57 33.41C54.19 33.75 53.77 34.06 53.33 34.33C52.89 34.59 52.42 34.82 51.94 35C51.46 35.18 50.92 35.24 50.45 35.4C49.99 35.55 49.53 35.65 49.14 35.93C48.76 36.21 48.5 36.73 48.13 37.08C47.75 37.43 47.34 37.75 46.91 38.03C46.47 38.3 46.01 38.54 45.53 38.73C45.05 38.92 44.55 39.07 44.04 39.16C43.54 39.26 43.01 39.31 42.5 39.31C41.99 39.31 41.46 39.26 40.96 39.16C40.45 39.07 39.95 38.92 39.47 38.73C38.99 38.54 38.53 38.3 38.09 38.03C37.66 37.75 37.25 37.43 36.87 37.08C36.5 36.73 36.24 36.21 35.86 35.93C35.47 35.65 35.01 35.55 34.55 35.4C34.08 35.24 33.54 35.18 33.06 35C32.58 34.82 32.11 34.59 31.67 34.33C31.23 34.06 30.81 33.75 30.43 33.41C30.05 33.06 29.69 32.68 29.38 32.27C29.07 31.86 28.79 31.41 28.56 30.95C28.34 30.49 28.15 30 28.01 29.5C27.87 29.01 27.78 28.49 27.74 27.98C27.69 27.47 27.7 26.94 27.75 26.43C27.81 25.92 27.91 25.41 28.06 24.92C28.2 24.43 28.63 23.97 28.63 23.5C28.63 23.03 28.2 22.57 28.06 22.08C27.91 21.59 27.81 21.08 27.75 20.57C27.7 20.06 27.69 19.53 27.74 19.02C27.78 18.51 27.87 17.99 28.01 17.5C28.15 17 28.34 16.51 28.56 16.05C28.79 15.59 29.07 15.14 29.38 14.73C29.69 14.32 30.05 13.94 30.43 13.59C30.81 13.25 31.23 12.94 31.67 12.67C32.11 12.41 32.58 12.18 33.06 12C33.54 11.82 34.08 11.76 34.55 11.6C35.01 11.45 35.47 11.35 35.86 11.07C36.24 10.79 36.5 10.27 36.87 9.92C37.25 9.57 37.66 9.25 38.09 8.97C38.53 8.7 38.99 8.46 39.47 8.27C39.95 8.08 40.45 7.93 40.96 7.84C41.46 7.74 41.99 7.69 42.5 7.69C43.01 7.69 43.54 7.74 44.04 7.84C44.55 7.93 45.05 8.08 45.53 8.27C46.01 8.46 46.47 8.7 46.91 8.97C47.34 9.25 47.75 9.57 48.13 9.92C48.5 10.27 48.76 10.79 49.14 11.07C49.53 11.35 49.99 11.45 50.45 11.6C50.92 11.76 51.46 11.82 51.94 12C52.42 12.18 52.89 12.41 53.33 12.67C53.77 12.94 54.19 13.25 54.57 13.59C54.95 13.94 55.31 14.32 55.62 14.73C55.93 15.14 56.21 15.59 56.44 16.05C56.66 16.51 56.85 17 56.99 17.5C57.13 17.99 57.22 18.51 57.26 19.02C57.31 19.53 57.3 20.06 57.25 20.57C57.19 21.08 57.09 21.59 56.94 22.08C56.8 22.57 56.37 23.03 56.37 23.5Z";

const CLOUD_EYE =
  "M-1.61 -1.96A1.61 1.61 0 0 1 0 -3.58L0 -3.58A1.61 1.61 0 0 1 1.61 -1.96L1.61 1.96A1.61 1.61 0 0 1 0 3.58L0 3.58A1.61 1.61 0 0 1 -1.61 1.96Z";
const SQUIRCLE_EYE =
  "M-2.08 -2.53A2.08 2.08 0 0 1 0 -4.61L0 -4.61A2.08 2.08 0 0 1 2.08 -2.53L2.08 2.53A2.08 2.08 0 0 1 0 4.61L0 4.61A2.08 2.08 0 0 1 -2.08 2.53Z";

/** 2 × the playground's SEAM (2.4): the gap the front bot cuts out of the one behind it. */
const SEAM_STROKE = 4.8;

export type SupabotsMarkProps = Omit<ComponentProps<"svg">, "children"> & {
  /** Rendered width and height in px (or any CSS length). */
  size?: number | string;
  /** Accessible name. Without one the mark is decorative and hidden from assistive tech. */
  title?: string;
};

export function SupabotsMark({
  size = 24,
  title,
  ...props
}: SupabotsMarkProps) {
  // One id per instance, so two marks on a page never share a mask or gradient.
  const id = useId().replace(/:/g, "");
  const seam = `sb-${id}-seam`;
  const blue = `sb-${id}-blue`;
  const coral = `sb-${id}-coral`;
  const { coral: c, blue: b, eye } = SUPABOTS_ARCADE_VIVID;

  return (
    <svg
      aria-hidden={title ? undefined : true}
      aria-label={title}
      height={size}
      role={title ? "img" : undefined}
      viewBox="0 0 64 64"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      {title ? <title>{title}</title> : null}
      <defs>
        <mask
          height="64"
          id={seam}
          maskUnits="userSpaceOnUse"
          width="64"
          x="0"
          y="0"
        >
          <rect fill="#fff" height="64" width="64" x="0" y="0" />
          <path
            d={SQUIRCLE}
            fill="#000"
            stroke="#000"
            strokeLinejoin="round"
            strokeWidth={SEAM_STROKE}
          />
        </mask>
        <radialGradient cx="34%" cy="28%" fx="28%" fy="22%" id={blue} r="80%">
          <stop offset="0" stopColor={b.light} />
          <stop offset="0.48" stopColor={b.base} />
          <stop offset="0.9" stopColor={b.shade} />
          <stop offset="1" stopColor={b.edge} />
        </radialGradient>
        <radialGradient cx="34%" cy="28%" fx="28%" fy="22%" id={coral} r="80%">
          <stop offset="0" stopColor={c.light} />
          <stop offset="0.48" stopColor={c.base} />
          <stop offset="0.9" stopColor={c.shade} />
          <stop offset="1" stopColor={c.edge} />
        </radialGradient>
      </defs>
      <g mask={`url(#${seam})`}>
        <path d={CLOUD} fill={`url(#${blue})`} />
        <path
          d={CLOUD_EYE}
          fill={eye}
          transform="matrix(0.99,-0.09,0.03,0.83,40.57,14.94)"
        />
        <path
          d={CLOUD_EYE}
          fill={eye}
          transform="matrix(0.92,0.2,0.03,0.83,48.41,15.81)"
        />
      </g>
      <path d={SQUIRCLE} fill={`url(#${coral})`} />
      <path
        d={SQUIRCLE_EYE}
        fill={eye}
        transform="matrix(0.89,-0.32,0.42,0.86,29.03,31.85)"
      />
      <path
        d={SQUIRCLE_EYE}
        fill={eye}
        transform="matrix(0.66,-0.06,0.42,0.86,38,29.1)"
      />
    </svg>
  );
}
