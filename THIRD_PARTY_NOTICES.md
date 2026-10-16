# Avis de tiers

boby embarque du contenu tiers. Chaque bloc ci-dessous indique ce qui est repris, d'où, à quelle
révision, et reproduit la licence d'origine telle quelle, comme elle l'exige.

## mattpocock/skills

- Dépôt : https://github.com/mattpocock/skills
- Révision : `49dd158d1076134a641b33efb035946536778336` (2026-10-09)
- Auteur : Matt Pocock
- Contenu repris : traduction française adaptée de douze skills, dans
  `src/server/skills/library/` :
  - bibliothèque générale (`general/`) : `grill-me`, `grilling`, `to-questionnaire`, `teach`,
    `handoff` (dossier d'origine `skills/productivity/`) ;
  - pack ingénieur (`ingenieur/`) : `tdd`, `diagnosing-bugs`, `code-review`, `to-spec`,
    `implement-spec`, `triage`, `pr` (dossier d'origine `skills/engineering/`).
- Modifications : traduction en français ; références propres à Claude Code (outil Skill,
  `/setup-matt-pocock-skills`, skills non importées) remplacées par le mécanisme de skills de boby
  (`$nom`, outil `skills.view`) ; fichiers annexes `.md` intégrés au corps ; script
  `hitl-loop.template.sh` non embarqué. Le détail figure dans la clé `metadata.adaptation` de
  chaque `SKILL.md`.

```
MIT License

Copyright (c) 2026 Matt Pocock

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## humanlayer/skills (via la skill `pr`)

- Dépôt : https://github.com/humanlayer/skills (skill `show-me` de Dex Horthy)
- Révision consultée : `653b6411c1f70c275a18e37673b042ff99f67ceb`
- Contenu repris : le menu de visuels de la section « Résumé » de la skill `pr`, que Matt Pocock
  déclare reproduit presque mot pour mot depuis `show-me` (`skills/engineering/pr/CREDITS.md`).

```
MIT License

Copyright (c) 2026 HumanLayer

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## NousResearch/hermes-agent (Hermes Desktop, coquille Electron)

- Dépôt : https://github.com/NousResearch/hermes-agent
- Révision : `d923a5eb48` (copie locale `~/.hermes/hermes-agent`)
- Auteur : Nous Research
- Contenu repris : idées et code adaptés de `apps/desktop/electron/` dans `desktop/src/` :
  `window-open-policy.ts` et `external-open.ts` (→ `policy.ts`), `window-state.ts`,
  `quick-entry.ts`, `shell-path.ts`, `log-rotation.ts` et `backend-child.ts` (→ `local-server.ts`),
  `entitlements.mac.plist`. Chaque fichier repris le dit en première ligne.
- Modifications : réécrits et simplifiés pour boby (macOS seul, sans SSH distant, HUD, greffons
  ni Python) ; textes en français. Ni le nom, ni le logo, ni les icônes, ni l'apparence de
  Hermes ne sont repris.

```
MIT License

Copyright (c) 2025 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## danny-avila/LibreChat

- Dépôt : https://github.com/danny-avila/LibreChat
- Révision : `e1dfc10449ff713faffacd60273fddcfe2c0a698` (2026-10-06)
- Auteur : LibreChat
- Contenu repris (adapté) :
  - `client/src/components/Chat/Messages/ScrollButton.tsx` → `src/web/components/claude/ScrollToEnd.tsx` ;
  - `client/src/components/Chat/Messages/Elapsed.tsx` → `src/web/components/claude/Elapsed.tsx` ;
  - `client/src/components/Conversations/running.ts` (partition « en cours » / « terminées, non lues ») → `src/web/lib/live_history.ts`.
- Modifications : libellés traduits en français ; dépendances LibreChat retirées
  (`librechat-data-provider`, Recoil, Jotai, `react-transition-group`, `@librechat/client`) ; types et
  styles de boby ; seules les fonctions listées sont conservées.

```
MIT License

Copyright (c) 2026 LibreChat

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## NousResearch/hermes-agent (Hermes Desktop)

- Dépôt : https://github.com/NousResearch/hermes-agent
- Révision : `d923a5eb487a17c0a68801bba9ef0f56c81040a8` (2026-10-15)
- Auteur : Nous Research
- Contenu repris (adapté), sous `apps/desktop/src/` :
  - `lib/utils.ts` → `src/web/lib/cn.ts` ;
  - `components/ui/button.tsx` → `src/web/components/ui/button.tsx` (Button, IconButton) ;
  - `components/ui/control.ts`, `input.tsx`, `textarea.tsx` → `src/web/components/ui/` (mêmes noms) ;
  - `components/ui/segmented-control.tsx`, `badge.tsx`, `kbd.tsx` → `src/web/components/ui/` (mêmes noms) ;
  - `components/status-dot.tsx` → `src/web/components/ui/status-dot.tsx` ;
  - `components/ui/menu.ts`, `dropdown-menu.tsx`, `popover.tsx`, `tooltip.tsx`, `dialog.tsx` →
    `src/web/components/ui/` (mêmes noms ; `Tip` dans `tooltip.tsx`) ;
  - `components/ui/confirm-dialog.tsx`, `action-status.tsx`, `components/confirm-host.tsx` →
    `src/web/components/ui/confirm-dialog.tsx` (ConfirmHost) ; `store/confirm.ts` → `src/web/lib/confirm.ts` ;
  - logique de placement et de durée de `store/notifications.ts` → `src/web/lib/toasts.ts` ;
  - `components/ui/skeleton.tsx`, `empty-state.tsx`, `error-state.tsx` → `src/web/components/ui/` (mêmes noms) ;
  - `components/ui/card-stack.tsx` → `src/web/components/ui/card-stack.tsx` (sans le glissé au doigt).
- Modifications : jetons, tailles et rayons de boby (§5 du système de design v3) ; variantes et tons
  réduits ; icônes lucide à la place des Codicons ; textes en français ; contrôle segmenté en groupe
  radio navigable aux flèches ; pastille d'état à cinq états avec anneau « en cours » ; message
  d'erreur sous les champs ; `cn` qui connaît les tailles de texte de boby ;
  Kbd sans registre de raccourcis ; zustand à la place de nanostores ; menus sans recherche ni
  sous-menus ; dialogues sans volets Electron ; toasts à deux places, trois visibles ; squelette
  qui n'apparaît qu'après 150 ms ; état d'erreur avec actions de reprise et détails repliés.

```
MIT License

Copyright (c) 2025 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## chaitanyagiri/munder-difflin

- Dépôt : https://github.com/chaitanyagiri/munder-difflin (redirigé vers https://github.com/HarnessMD/munder-difflin)
- Révision : `41f900f5a2d3d6035fda99a5a91af952b8a45a1f` (tag `v0.5.5`, 2026-10-01) ; plaques de nom :
  `c9de1ca4b45f370949625d8302ea1898788be89b` (2026-10-14)
- Auteur : Chaitanya Giri
- Contenu repris : logique adaptée de `src/renderer/src/scene/office/` : anti-chevauchement des
  bulles et chorégraphie des tableaux (`OfficeFloor.tsx`), machine de fondu des bulles
  (`ThoughtBubble.ts`), trajectoire des enveloppes (`MessageEnvelope.ts`), primitives de dessin
  des personnages (`portraitArt.ts`, sans les recettes de personnages), réglages de marche, de pose
  assise, de glyphes et d'acclamation (`Character.ts`). Dans boby : `src/web/lib/bureau_bubbles.ts`,
  `bureau_board.ts`, `bureau_envelope.ts`, `pixel_composer.ts`, `bureau_actor.ts`, `office_fx.ts`.
- Non repris : aucun tileset, carte, personnage, nom, texte ni image (le décor de ce dépôt est sous
  licence LimeZu, pas sous MIT).
- Modifications : passage de Pixi.js à Canvas 2D et au DOM, logique extraite en fonctions pures,
  palette, libellés et icônes de boby.

```
MIT License

Copyright (c) 2026 Chaitanya Giri

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## shahar061/the-office (via Munder Difflin)

- Dépôt : https://github.com/shahar061/the-office
- Révision consultée : `9a11be793321f19bf07e93a407e2dbaffe6151d7` (2026-05-15)
- Auteur : shahar061
- Contenu repris : recherche de chemin en largeur (`office/engine/pathfinding.ts`, reprise telle
  quelle par Munder Difflin dans `pathfinding.ts`), machine de fondu des bulles
  (`office/characters/ToolBubble.ts`, reprise par Munder Difflin dans `ToolBubble.ts` et
  `ThoughtBubble.ts`) et machine d'état du personnage (`office/characters/Character.ts`, adaptée
  par Munder Difflin, dont le halo de travail), dans boby `src/web/lib/bureau_path.ts`,
  `bureau_bubbles.ts`, `bureau_actor.ts` et `office_fx.ts`.
- Modifications : voir le bloc Munder Difflin ci-dessus.

```
ISC License

Copyright (c) 2026 shahar061

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```
