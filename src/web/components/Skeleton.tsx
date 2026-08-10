// Squelettes de chargement (audit ticket unique 2026-08-10, P2 #37).
//
// Les panneaux affichaient « Chargement… » : un texte qui ne dit ni combien de
// temps ni ce qui arrive, et qui fait sauter la mise en page quand les vraies
// lignes le remplacent. Le squelette occupe la place finale.
//
// `aria-hidden` + `aria-busy` sur le conteneur : un lecteur d'écran doit
// entendre « en cours de chargement », pas décrire des rectangles vides.

export function SkeletonList({ rows = 3 }: { rows?: number }): React.ReactElement {
  return (
    <div className="skeleton-list" aria-busy="true" aria-label="Chargement en cours">
      {Array.from({ length: rows }, (_, i) => (
        <div className="skeleton-row" key={i} aria-hidden="true">
          <div className="skeleton skeleton--title" />
          <div className="skeleton skeleton--line" />
        </div>
      ))}
    </div>
  );
}
