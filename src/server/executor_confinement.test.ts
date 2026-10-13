// Régression : l'allowlist `executor_allowed_roots` est modifiable à chaud par
// `POST /api/settings/allowed-root`. Le correctif du 2026-08-21 a fermé les
// contournements de validation de cette route, mais rien n'empêchait une racine
// VALIDÉE de désigner n'importe quel dossier de la machine. L'état sain du
// 2026-08-22 — une seule racine, `/home/ubuntu/council-chat` — ne tenait qu'à
// l'usage, pas à une règle.
//
// `BOBY_ALLOWED_ROOTS_CONFINEMENT` (Doppler, hors de portée de toute route)
// énumère les sous-arbres à l'intérieur desquels une racine peut vivre. Ce
// fichier vérifie les quatre exigences : chemins canoniques après résolution des
// liens symboliques, refus des chemins relatifs, inexistants, et des ANCÊTRES du
// sous-arbre confiné.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRATCH = realpathSync.native(mkdtempSync(join(tmpdir(), "boby-confinement-")));
process.env.BOBY_DB_PATH = join(SCRATCH, "test.sqlite");
process.env.BOBY_LOG_DIR = join(SCRATCH, "logs");

const {
  allowedRoots,
  addAllowedRoot,
  lireConfinement,
  motifRefusConfinement,
  racineConfinee,
  seedAllowedRootsAtBoot,
} = await import("./executor.ts");
const { setSetting, createAuthSession } = await import("./db.ts");
const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("./app.ts");

// Arborescence réelle : le confinement résout les liens, donc il faut de vrais
// inodes, pas des chaînes.
const ENVELOPPE = join(SCRATCH, "projets");
const DEDANS = join(ENVELOPPE, "app");
const DEHORS = join(SCRATCH, "ailleurs");
mkdirSync(DEDANS, { recursive: true });
mkdirSync(DEHORS, { recursive: true });
const LIEN_VERS_DEDANS = join(SCRATCH, "lien-dedans");
const LIEN_VERS_DEHORS = join(ENVELOPPE, "lien-dehors");
symlinkSync(DEDANS, LIEN_VERS_DEDANS);
symlinkSync(DEHORS, LIEN_VERS_DEHORS);

/** Pose l'enveloppe le temps d'un corps de test, puis la restaure. */
function avecEnveloppe<T>(valeur: string | undefined, corps: () => T): T {
  const avant = process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT;
  if (valeur === undefined) delete process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT;
  else process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT = valeur;
  try {
    return corps();
  } finally {
    if (avant === undefined) delete process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT;
    else process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT = avant;
  }
}

test("lecture de l'enveloppe : relatif, inexistant et « / » sont refusés avec leur motif", () => {
  const lu = lireConfinement(`relatif/chemin:${join(SCRATCH, "jamais-cree")}:/:${ENVELOPPE}`);
  assert.deepEqual(lu.racines, [ENVELOPPE]);
  assert.deepEqual(
    lu.refus.map((r) => r.motif).sort(),
    ["chemin inexistant", "chemin relatif", "la racine du système ne confine rien"],
  );
  assert.deepEqual(lu.refus.map((r) => r.entree).sort(), ["/", join(SCRATCH, "jamais-cree"), "relatif/chemin"].sort());
});

test("lecture de l'enveloppe : un lien symbolique est REFUSÉ, même vers une cible saine", () => {
  // L'enveloppe est relue à chaque contrôle d'autorisation. Si une entrée passe
  // par un lien, il suffit de re-pointer ce lien APRÈS le démarrage pour
  // redéfinir l'enveloppe — sans toucher à la variable protégée, donc sans que
  // rien ne le signale. L'invariant de boot ne garantirait plus rien une seconde
  // après. C'est le constat HIGH de la revue croisée du 2026-08-22.
  const lu = lireConfinement(`${DEDANS}:${LIEN_VERS_DEDANS}`);
  assert.deepEqual(lu.racines, [DEDANS], "seule l'entrée déjà canonique est retenue");
  assert.equal(lu.refus.length, 1);
  assert.match(lu.refus[0]!.motif, /lien symbolique interdit/);
});

test("lecture de l'enveloppe : doublons fusionnés", () => {
  assert.deepEqual(lireConfinement(`${DEDANS}:${DEDANS}`).racines, [DEDANS]);
});

test("lecture de l'enveloppe : un slash final ou un « . » ne sont pas des liens", () => {
  // Constat MEDIUM de la revue croisée du 2026-08-22 : comparer l'entrée BRUTE à
  // son realpath prenait `/srv/boby/` pour un lien symbolique. En production,
  // avec cette seule entrée, le service aurait refusé de démarrer — sur un slash,
  // avec un motif trompeur pour le diagnostiquer.
  for (const forme of [`${DEDANS}/`, `${ENVELOPPE}/./app`, `${ENVELOPPE}/app/.`]) {
    const lu = lireConfinement(forme);
    assert.deepEqual(lu.racines, [DEDANS], `forme refusée à tort : ${forme}`);
    assert.deepEqual(lu.refus, []);
  }
  // Et un VRAI lien reste refusé : la normalisation lexicale n'affaiblit rien.
  assert.match(lireConfinement(LIEN_VERS_DEDANS).refus[0]!.motif, /lien symbolique interdit/);
});

test("lecture de l'enveloppe : absente ou vide = aucune racine, aucun refus", () => {
  assert.deepEqual(lireConfinement(undefined), { racines: [], refus: [] });
  assert.deepEqual(lireConfinement("  :  "), { racines: [], refus: [] });
});

test("confinement : le sous-arbre lui-même et ses descendants passent", () => {
  assert.equal(racineConfinee(ENVELOPPE, [ENVELOPPE]), true);
  assert.equal(racineConfinee(DEDANS, [ENVELOPPE]), true);
});

test("confinement : un ANCÊTRE du sous-arbre est refusé", () => {
  // C'est le cas qui rendrait l'enveloppe décorative : confiner à
  // .../projets/app puis autoriser .../projets accorderait tout le reste.
  assert.equal(racineConfinee(ENVELOPPE, [DEDANS]), false);
  assert.equal(racineConfinee(SCRATCH, [ENVELOPPE]), false);
});

test("confinement : un chemin hors enveloppe, ou inexistant, est refusé", () => {
  assert.equal(racineConfinee(DEHORS, [ENVELOPPE]), false);
  assert.equal(racineConfinee(join(SCRATCH, "jamais-cree"), [ENVELOPPE]), false);
});

test("confinement : un lien DANS l'enveloppe qui pointe DEHORS est refusé", () => {
  // Le contrôle porte sur le chemin canonique, pas sur le chemin déclaré : sans
  // résolution des liens, un symlink planté dans l'enveloppe suffirait à en
  // sortir. C'est exactement la manœuvre que le correctif du 2026-08-21 avait
  // relevée sur « / ».
  assert.equal(racineConfinee(LIEN_VERS_DEHORS, [ENVELOPPE]), false);
});

test("allowedRoots : sans enveloppe, comportement inchangé", () => {
  setSetting("executor_allowed_roots", [DEDANS, DEHORS].join("\n"));
  avecEnveloppe(undefined, () => {
    assert.deepEqual(allowedRoots().sort(), [DEDANS, DEHORS].sort());
  });
});

test("allowedRoots : avec enveloppe, une racine hors enveloppe n'accorde plus rien", () => {
  setSetting("executor_allowed_roots", [DEDANS, DEHORS].join("\n"));
  avecEnveloppe(ENVELOPPE, () => {
    assert.deepEqual(allowedRoots(), [DEDANS]);
  });
  // Y compris quand elle vient de l'environnement et non de la base : les deux
  // sources traversent la même enveloppe.
  const avantEnv = process.env.EXECUTOR_ALLOWED_ROOTS;
  process.env.EXECUTOR_ALLOWED_ROOTS = DEHORS;
  try {
    avecEnveloppe(ENVELOPPE, () => {
      assert.equal(allowedRoots().includes(DEHORS), false, "l'env ne contourne pas l'enveloppe");
    });
  } finally {
    if (avantEnv === undefined) delete process.env.EXECUTOR_ALLOWED_ROOTS;
    else process.env.EXECUTOR_ALLOWED_ROOTS = avantEnv;
  }
});

test("addAllowedRoot : refus franc hors enveloppe, acceptation dedans", () => {
  setSetting("executor_allowed_roots", "");
  avecEnveloppe(ENVELOPPE, () => {
    assert.throws(() => addAllowedRoot(DEHORS), /confinement/);
    // Et la base n'a pas bougé : un refus ne doit rien écrire.
    assert.deepEqual(allowedRoots(), []);
    addAllowedRoot(DEDANS);
    assert.deepEqual(allowedRoots(), [DEDANS]);
  });
});

test("motifRefusConfinement : null sans enveloppe, null si confiné, motif sinon", () => {
  avecEnveloppe(undefined, () => {
    assert.equal(motifRefusConfinement(DEHORS), null, "sans enveloppe, rien à refuser");
  });
  avecEnveloppe(ENVELOPPE, () => {
    assert.equal(motifRefusConfinement(DEDANS), null);
    const motif = motifRefusConfinement(DEHORS);
    assert.ok(motif);
    assert.match(motif, /hors de l'enveloppe/);
    assert.ok(motif.includes(ENVELOPPE), "le motif doit dire OÙ la racine aurait dû être");
  });
});

test("l'amorçage au boot ne lève JAMAIS, même hors enveloppe", () => {
  // Défaut introduit puis corrigé le 2026-08-22 : `seedAllowedRootsAtBoot`
  // appelle `addAllowedRoot`, qui lève désormais hors enveloppe. Au boot, ce
  // throw remontait en `uncaughtException` et ABATTAIT le service — mesuré sur
  // index_boot_agent.test.ts. Un amorçage de commodité ne doit pas pouvoir
  // empêcher un démarrage : il ne sème rien, et il le dit.
  setSetting("executor_allowed_roots", "");
  avecEnveloppe(ENVELOPPE, () => {
    let seme: string[] = [];
    assert.doesNotThrow(() => {
      seme = seedAllowedRootsAtBoot(DEHORS);
    }, "l'amorçage hors enveloppe ne doit pas lever");
    assert.deepEqual(seme, [], "rien ne doit être semé hors enveloppe");
    assert.deepEqual(allowedRoots(), [], "et rien ne doit avoir été écrit");
  });
});

test("l'amorçage au boot sème bien quand le dossier est dans l'enveloppe", () => {
  setSetting("executor_allowed_roots", "");
  avecEnveloppe(ENVELOPPE, () => {
    assert.deepEqual(seedAllowedRootsAtBoot(DEDANS), [DEDANS]);
    assert.deepEqual(allowedRoots(), [DEDANS]);
    // Idempotent : une racine existe déjà, on ne sème plus.
    assert.deepEqual(seedAllowedRootsAtBoot(DEDANS), []);
  });
});

test("enveloppe DÉCLARÉE mais inexploitable : tout est refusé, pas tout accepté", () => {
  // Le cas qui apparaît APRÈS le démarrage : l'invariant de boot est passé, puis
  // le dossier de l'enveloppe disparaît (suppression, montage tombé). Sans cette
  // asymétrie, l'allowlist se rouvrirait en silence — fail-open sur une panne.
  setSetting("executor_allowed_roots", [DEDANS, DEHORS].join("\n"));
  avecEnveloppe(join(SCRATCH, "enveloppe-disparue"), () => {
    assert.deepEqual(lireConfinement().racines, [], "prémisse : plus rien de résoluble");
    assert.deepEqual(allowedRoots(), [], "déclarée et cassée doit FERMER");
    const motif = motifRefusConfinement(DEDANS);
    assert.ok(motif, "et la route doit refuser en le disant");
    assert.match(motif, /inexploitable/);
    assert.throws(() => addAllowedRoot(DEDANS), /inexploitable/);
  });
  // Contre-épreuve : variable ABSENTE, et le comportement d'avant revient.
  avecEnveloppe(undefined, () => {
    assert.deepEqual(allowedRoots().sort(), [DEDANS, DEHORS].sort());
    assert.equal(motifRefusConfinement(DEHORS), null);
  });
});

test("lecture de l'enveloppe : sans argument, elle lit la variable d'environnement", () => {
  // `allowedRoots()` appelle `lireConfinement()` sans argument ; la valeur par
  // défaut du paramètre est le seul endroit où la variable est lue. Un test qui
  // passe toujours la chaîne explicitement ne l'éprouve jamais.
  avecEnveloppe(ENVELOPPE, () => {
    assert.deepEqual(lireConfinement().racines, [ENVELOPPE]);
  });
  avecEnveloppe(undefined, () => {
    assert.deepEqual(lireConfinement().racines, []);
  });
});

test("POST /api/settings/allowed-root : refus motivé quand la racine sort de l'enveloppe", async () => {
  const avant = process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT;
  process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT = ENVELOPPE;
  setSetting("executor_allowed_roots", "");
  let app: Awaited<ReturnType<typeof buildApp>>["app"] | null = null;
  try {
    ({ app } = await buildApp({ port: 0 }));
    await app.ready();
    const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
    // Hors enveloppe : refus FRANC, avec le motif — et rien n'est écrit.
    const refuse = await app.inject({
      method: "POST",
      url: "/api/settings/allowed-root",
      headers: { cookie },
      payload: { path: DEHORS },
    });
    assert.equal(refuse.statusCode, 400, refuse.payload);
    assert.match(JSON.parse(refuse.payload).error, /enveloppe de confinement/);
    assert.deepEqual(allowedRoots(), [], "un refus ne doit rien écrire");
    // Dedans : accepté, et la racine devient effective.
    const accepte = await app.inject({
      method: "POST",
      url: "/api/settings/allowed-root",
      headers: { cookie },
      payload: { path: DEDANS },
    });
    assert.equal(accepte.statusCode, 200, accepte.payload);
    assert.deepEqual(allowedRoots(), [DEDANS]);
  } finally {
    if (app) await app.close();
    if (avant === undefined) delete process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT;
    else process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT = avant;
  }
});
