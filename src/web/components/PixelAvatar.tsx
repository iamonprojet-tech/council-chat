// Avatar pixel art d'une IA (interface v2). Les cases viennent de
// lib/pixel_avatars.ts : aucune chaîne SVG injectée, de simples <rect>.

import { createContext, useMemo, type CSSProperties } from "react";
import { LOOKS, portrait, runs, type LookKey } from "../lib/pixel_avatars.ts";

/** Allumé par le shell quand la nouvelle interface est active. */
export const PixelAvatarsContext = createContext(false);

export function PixelAvatar({ look }: { look: LookKey }): React.ReactElement {
  const rects = useMemo(() => runs(portrait(look)), [look]);
  return (
    <span className="v2-av" style={{ "--ai": LOOKS[look].color } as CSSProperties} title={LOOKS[look].name}>
      <svg viewBox="0 0 14 15" shapeRendering="crispEdges" aria-hidden="true">
        {rects.map((r) => <rect key={`${r.x}-${r.y}`} x={r.x} y={r.y} width={r.w} height={1} fill={r.fill} />)}
      </svg>
    </span>
  );
}
