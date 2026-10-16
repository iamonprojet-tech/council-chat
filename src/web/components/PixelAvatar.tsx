// Avatar d'une IA dans la discussion : portrait pixel art en interface v2
// (lib/pixel_composer.ts, de simples <rect>, aucune chaîne SVG injectée), logo
// actuel sinon ou pour une IA sans personnage.

import { createContext, useContext, useMemo, type CSSProperties } from "react";
import { AILogo } from "./AILogo.tsx";
import { LOOKS, lookFor, runs, type LookKey } from "../lib/pixel_avatars.ts";
import { PORTRAIT_H, SPRITE_W, portrait } from "../lib/pixel_composer.ts";

/** Allumé par le shell quand la nouvelle interface est active. */
export const PixelAvatarsContext = createContext(false);

function PixelAvatar({ look }: { look: LookKey }): React.ReactElement {
  const rects = useMemo(() => runs(portrait(look)), [look]);
  return (
    <span className="v2-av" style={{ "--ai": LOOKS[look].color } as CSSProperties} title={LOOKS[look].name}>
      <svg viewBox={`0 0 ${SPRITE_W} ${PORTRAIT_H}`} shapeRendering="crispEdges" aria-hidden="true">
        {rects.map((r) => <rect key={`${r.x}-${r.y}`} x={r.x} y={r.y} width={r.w} height={1} fill={r.fill} />)}
      </svg>
    </span>
  );
}

export function AIAvatar({ id }: { id: string }): React.ReactElement {
  const look = useContext(PixelAvatarsContext) ? lookFor(id) : null;
  return look ? <PixelAvatar look={look} /> : <AILogo id={id} />;
}
