# `supabots-avatars`

Zero-dependency animated SVG bot avatars for React, forked from [`ShunquanWang/bloub-react`](https://github.com/ShunquanWang/bloub-react) (based on [`jeremy-prt/bloub`](https://github.com/jeremy-prt/bloub)) and adapted for BotOS.

## Features

- **14 measured animation states** (`idle`, `thinking`, `wink`, `wide`, `alert`, `notify`, `exclaim`, `sleep`, `egg`, `hexagon`, `play`, `orbit`, `burst`, `comet`, plus `swirl`) with smooth radial `r(θ)` morphing.
- **Direct layered SVG rendering** — zero `<filter>` / `<feDropShadow>` elements and zero `<mask>` eye cutouts for 60fps Safari/mobile rendering and clean translucent finishes.
- **Live & still modes** — `requestAnimationFrame` playback with `prefers-reduced-motion` support, live pointer/scripted gaze tracking, and deterministic `frozenAt` frame sampling.
- **Zero runtime dependencies** — only `react >= 18` as a peer dependency.

## Usage

```tsx
import { BotAvatar, avatarFromSeed } from 'supabots-avatars';

export function AgentBadge({ botId }: { botId: string }) {
  const style = avatarFromSeed(botId);
  return <BotAvatar {...style} size={48} agentStatus="idle" />;
}
```

## License

MIT — see [LICENSE](./LICENSE). Includes MIT attribution to `ShunquanWang/bloub-react` and `jeremy-prt/bloub`.
