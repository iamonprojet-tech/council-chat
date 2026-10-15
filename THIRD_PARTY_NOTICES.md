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
  - `client/src/components/Chat/Messages/Elapsed.tsx` → `src/web/components/claude/Elapsed.tsx`.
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
