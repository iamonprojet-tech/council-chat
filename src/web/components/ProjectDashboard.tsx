import { ProjectBuildPanel } from "./ProjectBuildPanel.tsx";
import React, { useEffect, useRef, useState } from "react";
import { api } from "../lib/api.ts";
import { useDrawerFocus } from "../lib/useDrawerFocus.ts";
import { confirm } from "../lib/confirm.ts";
import { formatApiError, isApiOk } from "../lib/api_error.ts";
import type { ProjectV2, ProjectTemplate } from "../lib/types.ts";
import { isTestOrEngineProjectName } from "../lib/test_projects.ts";
import { WorkflowApprovalBanner } from "./WorkflowApprovalBanner.tsx";
import {
  Rocket,
  Plus,
  Play,
  Info,
  CheckCircle2,
  Clock,
  AlertCircle,
  Construction,
  Search,
  ChevronRight,
  Eye,
  EyeOff,
  Filter,
  ArrowUpDown,
  Archive,
  RotateCcw,
  Trash2,
} from "lucide-react";

const STATUS_LABELS: Record<string, string> = {
  idle: "En attente",
  planning: "Planification",
  building: "Construction",
  review: "Revue",
  deployed: "Déployé",
  completed: "Préparation terminée",
  failed: "Échec",
  cancelled: "Annulé par le juge",
};

interface ProjectDashboardProps {
  onArchiveStateChanged?: (projectId: string, archived: boolean) => void | Promise<void>;
}

export function ProjectDashboard(props: ProjectDashboardProps = {}): React.ReactElement {
  const [projects, setProjects] = useState<ProjectV2[]>([]);
  const [archivedProjects, setArchivedProjects] = useState<ProjectV2[]>([]);
  const [templates, setTemplates] = useState<ProjectTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasSnapshot, setHasSnapshot] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const latestRead = useRef(0);
  const [showLaunchModal, setShowLaunchModal] = useState(false);
  const launchRef = useRef<HTMLDivElement>(null);
  const closeLaunch = (): void => { setShowLaunchModal(false); setSelectedTemplate(null); };
  // Fenêtre modale : focus dedans, Tab piégé, Échap ferme et rend le focus au bouton d'origine.
  useDrawerFocus(launchRef, closeLaunch, showLaunchModal);
  const [selectedTemplate, setSelectedTemplate] = useState<ProjectTemplate | null>(null);
  const [formInputs, setFormInputs] = useState<Record<string, string>>({});
  const [projectName, setProjectName] = useState("");
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showTests, setShowTests] = useState(false);
  const [detailRequest, setDetailRequest] = useState<{
    id: string;
    view: "details" | "logs";
  } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [deleteNotice, setDeleteNotice] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<"all" | ProjectV2["status"]>("all");
  const [sortBy, setSortBy] = useState<"recent" | "oldest" | "name">("recent");
  const [pendingArchive, setPendingArchive] = useState<ProjectV2 | null>(null);
  const archiveRef = useRef<HTMLDivElement>(null);
  const cancelArchiveRef = useRef<HTMLButtonElement>(null);
  useDrawerFocus(archiveRef, () => setPendingArchive(null), pendingArchive !== null);
  // Déclaré après le hook : le focus initial va sur « Annuler », jamais sur le bouton destructif.
  useEffect(() => { if (pendingArchive) cancelArchiveRef.current?.focus(); }, [pendingArchive]);

  // Heuristique : runs éphémères / eval / test à masquer par défaut (données réelles non pérennes).
  // `Crée (à|un) la racine` ne matchait AUCUN projet réel — le libellé produit
  // est « Crée un fichier X à la racine » (audit UI 2026-08-10, P2 #13). Même
  // liste que scripts/purge-test-projects.mjs.
  const isTestProject = (project: ProjectV2): boolean => isTestOrEngineProjectName(project.name);

  const hiddenTestCount = projects.length - projects.filter((p) => !isTestProject(p)).length;

  const visibleProjects = (showTests ? projects : projects.filter((p) => !isTestProject(p)))
    .filter((p) => statusFilter === "all" || p.status === statusFilter)
    .slice()
    .sort((a, b) => {
      if (sortBy === "name") return (a.name ?? "").localeCompare(b.name ?? "", "fr");
      const ta = new Date(a.created_at).getTime();
      const tb = new Date(b.created_at).getTime();
      return sortBy === "oldest" ? ta - tb : tb - ta;
    });

  // Comptage par statut : un filtre qui ne mène qu'à du vide n'aide personne.
  const statusCounts = (showTests ? projects : projects.filter((p) => !isTestProject(p)))
    .reduce<Record<string, number>>((acc, p) => {
      acc[p.status] = (acc[p.status] ?? 0) + 1;
      return acc;
    }, {});

  const fetchData = async () => {
    const sequence = ++latestRead.current;
    setLoading(true);
    try {
      const [projRes, archivedRes, tempRes] = await Promise.all([
        api.listProjects("active"),
        api.listProjects("archived"),
        api.listProjectTemplates()
      ]);
      if (sequence !== latestRead.current) return;
      if (!isApiOk(projRes) || !isApiOk(archivedRes) || !isApiOk(tempRes)
        || !Array.isArray(projRes.projects) || !Array.isArray(archivedRes.projects) || !Array.isArray(tempRes.templates)) {
        throw new Error("Lecture des projets ou des modèles indisponible.");
      }
      setProjects(projRes.projects as unknown as ProjectV2[]);
      setArchivedProjects(archivedRes.projects as unknown as ProjectV2[]);
      setTemplates(tempRes.templates);
      setHasSnapshot(true);
      setListError(null);
    } catch {
      if (sequence === latestRead.current) setListError("Impossible de charger les projets et les modèles.");
    } finally {
      if (sequence === latestRead.current) setLoading(false);
    }
  };

  useEffect(() => {
    void fetchData();
    return () => { latestRead.current++; };
  }, []);

  const handleLaunch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTemplate) return;
    if (!selectedTemplate.available) {
      setLaunchError(`Modèle indisponible : ${selectedTemplate.unavailable_tools.join(", ")}`);
      return;
    }
    const name = projectName.trim();
    if (!name) {
      setLaunchError("Le nom du projet est obligatoire.");
      return;
    }
    setBusy(true);
    setLaunchError(null);
    try {
      const res = await api.launchProject(selectedTemplate.id, name, formInputs);
      if (res.ok) {
        const createdProject = res.project;
        if (createdProject && createdProject.id) setDetailRequest({ id: createdProject.id, view: "details" });
        setShowLaunchModal(false);
        setSelectedTemplate(null);
        setFormInputs({});
        setProjectName("");
        fetchData();
      } else {
        // Le serveur renvoyait déjà un `error` détaillé, l'UI le jetait :
        // le lancement échouait sans un mot (audit UI 2026-08-10, #11).
        setLaunchError(res.error ?? "Lancement refusé par le serveur (aucun détail fourni).");
      }
    } catch (err) {
      setLaunchError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResume = async (id: string) => {
    const res = await api.resumeProject(id);
    if (!res.ok) setLaunchError(res.error ?? "Reprise refusée par le serveur.");
    fetchData();
  };

  // Archiver est RÉVERSIBLE (archived_at : le projet sort simplement de la liste) et ne détruit
  // ni sa mémoire, ni ses patches, ni ses ordres de travail. La suppression définitive se fait
  // ensuite, depuis la liste des projets archivés (handleDelete).
  const handleArchive = async (project: ProjectV2) => {
    const res = await api.archiveProject(project.id, true);
    if (!isApiOk(res)) {
      setLaunchError(formatApiError(`Archivage de « ${project.name} »`, res));
    } else {
      await props.onArchiveStateChanged?.(project.id, true);
    }
    setPendingArchive(null);
    await fetchData();
  };

  const handleRestore = async (project: ProjectV2) => {
    const res = await api.archiveProject(project.id, false);
    if (!isApiOk(res)) {
      setLaunchError(formatApiError(`Restauration de « ${project.name} »`, res));
    } else {
      await props.onArchiveStateChanged?.(project.id, false);
    }
    await fetchData();
  };

  // Définitif : seulement un projet déjà archivé, après un accord qui dit ce qui part et ce qui reste.
  const handleDelete = (project: ProjectV2) => confirm({
    title: `Supprimer définitivement « ${project.name} » ?`,
    description: "Sa fiche, ses fichiers créés par boby et ses résultats seront effacés de ce Mac. Rien ne permet de revenir en arrière. Les discussions liées restent, un site déjà mis en ligne reste en ligne, et un dossier que vous avez choisi n'est jamais touché.",
    confirmLabel: "Supprimer définitivement", doneLabel: "Supprimé", destructive: true,
    onConfirm: async () => {
      const res = await api.deleteProject(project.id);
      if (!res.ok) throw new Error(res.error ?? "Le projet n'a pas été supprimé.");
      setDeleteNotice(res.keptFolder ? `« ${project.name} » est supprimé. Votre dossier reste en place : ${res.keptFolder}` : `« ${project.name} » est supprimé.`);
      await fetchData();
    },
  });

  const getStatusIcon = (status: ProjectV2["status"]) => {
    switch (status) {
      case "idle": return <Clock size={16} className="text-muted" />;
      case "planning": return <Search size={16} className="text-accent" />;
      case "building": return <Construction size={16} className="text-amber animate-pulse" />;
      case "review": return <Info size={16} className="text-accent-2" />;
      case "completed":
      case "deployed": return <CheckCircle2 size={16} className="text-green" />;
      case "failed": return <AlertCircle size={16} className="text-red" />;
      case "cancelled": return <AlertCircle size={16} className="text-muted" />;
      default: return <Clock size={16} />;
    }
  };

  const getStatusLabel = (status: ProjectV2["status"]) => STATUS_LABELS[status] ?? status;

  const retryMessage = listError && <div role="alert" className="space-y-2 p-3 text-sm text-red">
    <p>{listError}{hasSnapshot && " Les dernières données chargées restent affichées."}</p>
    <button className="btn btn--sm" disabled={loading} onClick={() => void fetchData()}>Réessayer</button>
  </div>;
  if (!hasSnapshot && listError) return <section className="p-8"><h1>Projets</h1>{retryMessage}</section>;
  if (!hasSnapshot && loading) return <div className="p-8 text-muted">Chargement du tableau de bord...</div>;

  return (
    <div className="project-dashboard p-6 max-w-6xl mx-auto space-y-8 overflow-y-auto h-full">
      {retryMessage}
      <div className="flex flex-col gap-4">
        <div>
          <h1 className="text-2xl font-semibold flex items-center gap-3">
            <Rocket className="text-accent" size={28} /> Projets
          </h1>
          <p className="text-muted text-sm">Gérez le cycle de vie de vos prototypes et déploiements.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            className="btn flex items-center gap-2"
            onClick={() => setShowArchived((v) => !v)}
            aria-pressed={showArchived}
          >
            <Archive size={16} /> Projets archivés ({archivedProjects.length})
          </button>
          <button
            className="btn flex items-center gap-2"
            onClick={() => setShowTests((v) => !v)}
            title={showTests ? "Masquer les runs de test et d'évaluation" : "Afficher les runs de test et d'évaluation"}
            aria-pressed={showTests}
          >
            {showTests ? <EyeOff size={16} /> : <Eye size={16} />}
            {showTests ? "Masquer les tests" : "Afficher les tests"}
            {!showTests && hiddenTestCount > 0 && (
              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-cc-bg-deep border border-border-soft">
                {hiddenTestCount}
              </span>
            )}
          </button>
          <button
            className="btn btn--primary flex items-center gap-2"
            onClick={() => setShowLaunchModal(true)}
          >
            <Plus size={18} /> Lancer un projet
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-xs text-muted">
          <Filter size={14} aria-hidden="true" />
          <span className="sr-only">Filtrer par statut</span>
          <select
            className="bg-cc-bg-deep border border-border rounded-lg px-2 py-1.5 text-sm"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            aria-label="Filtrer par statut"
          >
            <option value="all">Tous les statuts</option>
            {Object.keys(STATUS_LABELS).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}{statusCounts[s] ? ` (${statusCounts[s]})` : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-muted">
          <ArrowUpDown size={14} aria-hidden="true" />
          <span className="sr-only">Trier</span>
          <select
            className="bg-cc-bg-deep border border-border rounded-lg px-2 py-1.5 text-sm"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            aria-label="Trier les projets"
          >
            <option value="recent">Plus récents d'abord</option>
            <option value="oldest">Plus anciens d'abord</option>
            <option value="name">Nom (A→Z)</option>
          </select>
        </label>
        <span className="text-xs text-muted">
          {visibleProjects.length} projet{visibleProjects.length > 1 ? "s" : ""} affiché
          {visibleProjects.length > 1 ? "s" : ""}
        </span>
      </div>

      {launchError && !showLaunchModal && (
        <div className="p-3 rounded-lg border border-red/40 bg-red/10 text-sm text-red" role="alert">
          {launchError}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {visibleProjects.length === 0 && (
          <div className="col-span-full p-12 border border-dashed border-border rounded-2xl text-center space-y-4">
            <div className="text-muted">
              {projects.length === 0
                ? "Aucun projet actif. Commencez par utiliser un modèle."
                : "Aucun projet actif. Les runs de test sont masqués."}
            </div>
            {projects.length === 0 ? (
              <button className="btn btn--sm" onClick={() => setShowLaunchModal(true)}>Découvrir les modèles</button>
            ) : (
              <button className="btn btn--sm" onClick={() => setShowTests(true)}>Afficher les tests</button>
            )}
          </div>
        )}
        {visibleProjects.map(project => (
          <div key={project.id} className="bg-panel rounded-2xl border border-border overflow-hidden flex flex-col group hover:border-accent/30 transition-all">
            <div className="p-5 space-y-4 flex-1">
              {/* Le badge de statut partageait la ligne du titre : sur une
                  carte étroite il ne laissait que « x » ou « bob (s… »
                  (audit UI 2026-08-10, P3 #16/#17). Il a désormais sa propre
                  ligne, le titre dispose de toute la largeur. */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-3 min-w-0">
                  <div aria-hidden="true" className="w-10 h-10 rounded-lg flex items-center justify-center text-sm font-semibold text-muted uppercase shrink-0 leading-none" style={{ backgroundColor: (project.color ?? "#6b7280") + "20" }}>
                    {project.name.charAt(0)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="card-title font-semibold text-sm line-clamp-2 break-words" title={project.name}>{project.name}</h3>
                    <div className="text-[10px] text-muted uppercase tracking-wider font-medium truncate" title={project.template_id || "Personnalisé"}>
                      {project.template_id || "Personnalisé"}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 px-2 py-1 rounded-full bg-cc-bg-deep border border-border-soft self-start w-fit max-w-full" style={{ whiteSpace: "nowrap" }}>
                  {getStatusIcon(project.status)}
                  <span className="text-[10px] font-semibold uppercase">{getStatusLabel(project.status)}</span>
                </div>
              </div>

              {project.progress && project.progress.total > 0 && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-[10px] font-bold uppercase text-muted">
                    <span>Progrès</span>
                    <span>{project.progress.done} / {project.progress.total} étapes</span>
                  </div>
                  <div className="h-1.5 bg-cc-bg-deep rounded-full overflow-hidden border border-border-soft">
                    <div
                      className="h-full bg-accent transition-all duration-500"
                      style={{ width: `${Math.max(0, Math.min(100, (project.progress.done / project.progress.total) * 100))}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="text-xs text-muted-dim line-clamp-2">
                Créé le {new Date(project.created_at).toLocaleDateString('fr-FR')}
              </div>
            </div>

            <div className="p-4 bg-panel-2 border-t border-border flex flex-wrap gap-2">
              {/* Icône Info et non ExternalLink : la vue détail s'ouvre dans
                  l'app, elle n'a jamais ouvert d'onglet (audit UI #2). */}
              <button
                className="btn btn--sm flex-1 min-w-0 basis-32 flex items-center justify-center gap-2"
                onClick={() => setDetailRequest({ id: project.id, view: "details" })}
              >
                Voir détails <Info size={12} />
              </button>
              {project.status === 'failed' && (
                <>
                  {/* P1 #25 — un projet en ÉCHEC n'exposait ni explication ni
                      log : impossible de savoir POURQUOI avant de relancer.
                      Le détail porte l'étape fautive et son message. */}
                  <button
                    className="btn btn--sm flex-1 min-w-0 basis-32 flex items-center justify-center gap-2"
                    onClick={() => setDetailRequest({ id: project.id, view: "logs" })}
                  >
                    <AlertCircle size={12} /> Voir les logs
                  </button>
                  {!(project.template_id === "web-vitrine" && !project.last_workflow_id) && <button className="btn btn--sm flex-1 min-w-0 basis-32 btn--primary flex items-center justify-center gap-2" onClick={() => handleResume(project.id)}>
                    <Play size={12} /> Reprendre
                  </button>}
                </>
              )}
              <button
                className="btn btn--sm btn--ghost px-2 text-red hover:bg-red/10"
                onClick={() => setPendingArchive(project)}
                title="Archiver ce projet (réversible)"
                aria-label={`Archiver le projet ${project.name}`}
              >
                <Archive size={14} />
              </button>
            </div>
          </div>
        ))}
      </div>

      {showArchived && (
        <section className="space-y-3" aria-label="Projets archivés">
          <h2 className="text-lg font-semibold">Projets archivés</h2>
          {deleteNotice && <p role="status" className="text-sm break-words">{deleteNotice}</p>}
          {archivedProjects.length === 0 ? (
            <p className="text-sm text-muted">Aucun projet archivé.</p>
          ) : (
            <div className="grid grid-cols-1 gap-3">
              {archivedProjects.map((project) => (
                <div key={project.id} className="bg-panel border border-border rounded-xl p-4! flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-sm truncate" title={project.name}>{project.name}</div>
                    <div className="text-xs text-muted">
                      {getStatusLabel(project.status)} · archivé
                    </div>
                  </div>
                  <button
                    className="btn btn--sm inline-flex items-center gap-2"
                    onClick={() => void handleRestore(project)}
                  >
                    <RotateCcw size={13} /> Restaurer
                  </button>
                  <button
                    className="btn btn--sm inline-flex items-center gap-2 text-red"
                    aria-label={`Supprimer définitivement « ${project.name} »`}
                    onClick={() => void handleDelete(project)}
                  >
                    <Trash2 size={13} /> Supprimer
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {pendingArchive && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4! bg-cc-bg-deep/80 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Confirmer l'archivage"
          ref={archiveRef}
        >
          <div className="bg-panel border border-border rounded-2xl w-full max-w-md p-6! space-y-4">
            <h3 className="text-lg font-semibold">Archiver ce projet ?</h3>
            <p className="text-sm text-muted break-words">
              « {pendingArchive.name} » sortira de la liste. Sa mémoire, ses patches et
              ses ordres de travail sont conservés — l'opération est réversible.
            </p>
            <div className="flex gap-3 pt-2">
              <button ref={cancelArchiveRef} className="btn flex-1" onClick={() => setPendingArchive(null)}>Annuler</button>
              {/* Confirmer un archivage n'est pas une action « primaire » :
                  icône + libellé, style destructif (P3 #47). */}
              <button
                className="btn btn--danger flex-1 inline-flex items-center justify-center gap-2"
                onClick={() => handleArchive(pendingArchive)}
              >
                <Archive size={14} aria-hidden="true" /> Archiver
              </button>
            </div>
          </div>
        </div>
      )}

      {detailRequest && (
        <ProjectDetail
          projectId={detailRequest.id}
          view={detailRequest.view}
          statusLabel={getStatusLabel}
          onUpdated={fetchData}
          onClose={() => setDetailRequest(null)}
        />
      )}

      {/* MODAL: LAUNCH PROJECT */}
      {showLaunchModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4! bg-cc-bg-deep/80 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Lancer un nouveau projet"
          ref={launchRef}
        >
          <div className="bg-panel border border-border rounded-2xl w-full max-w-2xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="p-6! border-bottom border-border flex justify-between items-center">
              <h3 className="text-xl font-semibold">Lancer un nouveau projet</h3>
              <button className="text-muted hover:text-text min-h-8 min-w-8 text-xl" aria-label="Fermer" onClick={closeLaunch}>×</button>
            </div>

            <div className="flex-1 overflow-y-auto p-6! space-y-6">
              {!selectedTemplate ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {templates.map(temp => (
                    <button
                      type="button"
                      key={temp.id}
                      className={`p-4 rounded-xl border bg-panel-2 transition-all group text-left ${
                        temp.available
                          ? "border-border hover:border-accent cursor-pointer"
                          : "border-amber/30 opacity-70 cursor-not-allowed"
                      }`}
                      disabled={!temp.available}
                      aria-describedby={!temp.available ? `template-unavailable-${temp.id}` : undefined}
                      onClick={() => {
                        if (!temp.available) return;
                        setSelectedTemplate(temp);
                        const initial: Record<string, string> = {};
                        temp.ask_for.forEach(f => initial[f.name] = "");
                        setFormInputs(initial);
                        setProjectName("");
                        setLaunchError(null);
                      }}
                    >
                      <div className="flex justify-between items-start mb-2">
                        <span className="text-[10px] font-bold uppercase px-2! py-0.5 rounded bg-accent/10 text-accent border border-accent/20">{temp.category}</span>
                        {!temp.available && (
                          <span className="text-[10px] font-bold uppercase px-2! py-0.5 rounded bg-amber/10 text-amber border border-amber/30">
                            À connecter
                          </span>
                        )}
                      </div>
                      <h4 className="font-semibold mb-1 group-hover:text-accent transition-colors">{temp.name}</h4>
                      <p className="text-xs text-muted line-clamp-2">{temp.description}</p>
                      {!temp.available && (
                        <p id={`template-unavailable-${temp.id}`} className="text-[11px] text-amber mt-2 break-words">
                          Outils indisponibles : {temp.unavailable_tools.join(", ")}
                        </p>
                      )}
                    </button>
                  ))}
                </div>
              ) : (
                <form onSubmit={handleLaunch} className="space-y-6">
                  <div className="flex items-center gap-2 text-sm text-accent">
                    <button type="button" onClick={() => setSelectedTemplate(null)} className="hover:underline">Modèles</button>
                    <ChevronRight size={14} />
                    <span className="text-text font-bold">{selectedTemplate.name}</span>
                  </div>

                  <div className="grid gap-4">
                    {/* Champ dédié : tous les templates n'ont pas de `name`
                        dans leur ask_for, et le serveur l'exige. */}
                    <div className="space-y-1.5">
                      <label htmlFor="project-launch-project-name" className="text-xs font-bold text-muted uppercase flex items-center gap-1">
                        Nom du projet <span className="text-red">*</span>
                      </label>
                      <input
                        id="project-launch-project-name"
                        className="w-full bg-cc-bg-deep border border-border rounded-lg p-3! text-sm"
                        value={projectName}
                        onChange={e => setProjectName(e.target.value)}
                        required
                        placeholder={selectedTemplate.name}
                      />
                    </div>
                    {selectedTemplate.ask_for.map(field => (
                      <div key={field.name} className="space-y-1.5">
                        <label htmlFor={`project-launch-${field.name}`} className="text-xs font-bold text-muted uppercase flex items-center gap-1">
                          {field.label} {field.required && <span className="text-red">*</span>}
                        </label>
                        {field.type === 'select' ? (
                          <select
                            id={`project-launch-${field.name}`}
                            className="w-full bg-cc-bg-deep border border-border rounded-lg p-3! text-sm"
                            value={formInputs[field.name]}
                            onChange={e => setFormInputs({...formInputs, [field.name]: e.target.value})}
                            required={field.required}
                          >
                            <option value="">Sélectionner...</option>
                            {field.options?.map(opt => <option key={opt} value={opt}>{opt}</option>)}
                          </select>
                        ) : field.type === 'textarea' ? (
                          <textarea
                            id={`project-launch-${field.name}`}
                            className="w-full bg-cc-bg-deep border border-border rounded-lg p-3! text-sm min-h-[100px]"
                            value={formInputs[field.name]}
                            onChange={e => setFormInputs({...formInputs, [field.name]: e.target.value})}
                            required={field.required}
                            placeholder="..."
                          />
                        ) : (
                          <input
                            id={`project-launch-${field.name}`}
                            className="w-full bg-cc-bg-deep border border-border rounded-lg p-3! text-sm"
                            value={formInputs[field.name]}
                            onChange={e => setFormInputs({...formInputs, [field.name]: e.target.value})}
                            required={field.required}
                            placeholder="..."
                          />
                        )}
                      </div>
                    ))}
                  </div>

                  {launchError && (
                    <div className="p-3! rounded-lg border border-red/40 bg-red/10 text-sm text-red" role="alert">
                      <strong>Lancement refusé :</strong> {launchError}
                    </div>
                  )}

                  <div className="flex gap-4 pt-4">
                    <button type="button" className="btn flex-1 p-3!" onClick={() => setSelectedTemplate(null)}>Retour</button>
                    <button type="submit" className="btn btn--primary flex-1 p-3!" disabled={busy}>
                      {busy ? "Lancement en cours..." : "Confirmer le lancement"}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface WorkflowStep {
  id: string;
  step_index: number;
  tool_id: string;
  status: string;
  error: string | null;
}

interface DetailState {
  project: ProjectV2 | null;
  description?: string | null;
  workflow: { id: string; title: string; status: string; goal: string } | null;
  latestMission: {
    id: string;
    status: string;
    phase: string | null;
    error: string | null;
    updated_at: string;
    log: string | null;
    log_truncated: boolean;
  } | null;
  steps: WorkflowStep[];
  error: string | null;
  loading: boolean;
}

type PatchRow = {
  id: string;
  title: string;
  diff_text: string;
  status: string;
  base_ref: string | null;
  created_at: string;
  applied_commit_sha?: string | null;
};

/**
 * Vue détail d'un projet. Le bouton « Voir détails » était un no-op : il
 * n'existait ni route ni panneau (audit UI 2026-08-10, P0 #2). On lit le
 * statut réel via /api/projects/lifecycle/:id puis les étapes via
 * /api/workflows/:id/steps.
 */
function ProjectDetail(props: {
  projectId: string;
  view: "details" | "logs";
  statusLabel: (s: ProjectV2["status"]) => string;
  onUpdated: () => void | Promise<void>;
  onClose: () => void;
}): React.ReactElement {
  const [refreshTick, setRefreshTick] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  useDrawerFocus(boxRef, props.onClose);
  const logRef = useRef<HTMLElement | null>(null);
  const [state, setState] = useState<DetailState>({
    project: null,
    workflow: null,
    latestMission: null,
    steps: [],
    error: null,
    loading: true,
  });
  const [patches, setPatches] = useState<PatchRow[]>([]);
  const [patchError, setPatchError] = useState<string | null>(null);
  const [patchBusy, setPatchBusy] = useState<string | null>(null);
  const [orphanJobId, setOrphanJobId] = useState("");
  const [orphanBusy, setOrphanBusy] = useState(false);
  const [orphanMessage, setOrphanMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await api.getProjectStatus(props.projectId);
      if (cancelled) return;
      if (!res.ok || !res.project) {
        setState({
          project: null,
          workflow: null,
          latestMission: null,
          steps: [],
          error: res.error ?? "Projet introuvable.",
          loading: false,
        });
        return;
      }
      const patchRes = await api.projectPatches(props.projectId);
      if (!cancelled) setPatches(patchRes.patches ?? []);
      const workflow = res.last_workflow ?? null;
      let steps: WorkflowStep[] = [];
      if (workflow) {
        const stepsRes = await api.getWorkflowSteps(workflow.id);
        if (cancelled) return;
        steps = stepsRes.steps ?? [];
      }
      setState({
        project: res.project,
        description: res.description,
        workflow,
        latestMission: res.latest_mission ?? null,
        steps,
        error: null,
        loading: false,
      });
    })();
    return () => { cancelled = true; };
  }, [props.projectId, refreshTick]);

  useEffect(() => {
    if (!state.workflow || !["planned", "running"].includes(state.workflow.status)) return;
    const timer = setTimeout(() => setRefreshTick((n) => n + 1), 2000);
    return () => clearTimeout(timer);
  }, [state.workflow, refreshTick]);

  useEffect(() => {
    if (props.view === "logs" && !state.loading) logRef.current?.focus();
  }, [props.view, state.loading]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4! bg-cc-bg-deep/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={props.view === "logs" ? "Journal du projet" : "Détails du projet"}
      ref={boxRef}
    >
      <div className="bg-panel border border-border rounded-2xl w-full max-w-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="p-6! border-b border-border flex justify-between items-center gap-4">
          <h3 className="text-xl font-semibold min-w-0 truncate">
            {state.project
              ? `${props.view === "logs" ? "Logs — " : ""}${state.project.name}`
              : "Détails du projet"}
          </h3>
          <button className="text-muted hover:text-text shrink-0 min-h-8 min-w-8 text-xl" onClick={props.onClose} aria-label="Fermer">×</button>
        </div>

        <div className="flex-1 overflow-y-auto p-6! space-y-6">
          {state.loading && <div className="text-muted">Chargement…</div>}
          {state.error && (
            <div className="p-3! rounded-lg border border-red/40 bg-red/10 text-sm text-red" role="alert">
              {state.error}
            </div>
          )}

          {state.project && (
            <dl className="grid grid-cols-2 gap-4 text-sm">
              <div className="min-w-0">
                <dt className="text-[10px] font-bold uppercase text-muted">Statut</dt>
                <dd>{props.statusLabel(state.project.status)}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-[10px] font-bold uppercase text-muted">Modèle</dt>
                <dd className="truncate">{state.project.template_id || "Personnalisé"}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-[10px] font-bold uppercase text-muted">Créé le</dt>
                <dd>{new Date(state.project.created_at).toLocaleString("fr-FR")}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-[10px] font-bold uppercase text-muted">Dossier</dt>
                <dd className="truncate" title={state.project.root_path ?? ""}>
                  {state.project.root_path ?? "—"}
                </dd>
              </div>
            </dl>
          )}

          {state.project && state.project.template_id === "web-vitrine" && state.project.status === "failed" && !state.project.last_workflow_id && <p className="text-sm text-red" role="alert">La préparation a été interrompue ou refusée. Ses fichiers sont conservés. Utilisez « Lancer un projet » pour créer une nouvelle copie.</p>}
          {state.project && state.project.repo_path && <ProjectBuildPanel key={props.projectId} projectId={props.projectId} name={state.project.name} description={state.description}
            preparing={["planning", "building"].includes(state.project.status) || (state.project.template_id === "web-vitrine" && state.project.status !== "completed")} />}

          {state.project && (
            <section className="space-y-3" aria-label="Propositions de patch">
              <h4 className="text-[10px] font-bold uppercase text-muted">Propositions de patch</h4>
              {patchError && <div className="note note--warn" role="alert">{patchError}</div>}
              {patches.length === 0 && <div className="text-muted text-sm">Aucune proposition.</div>}
              {patches.map((patch) => (
                <PatchProposalCard
                  key={patch.id}
                  patch={patch}
                  busy={patchBusy === patch.id}
                  onError={setPatchError}
                  onBusy={(busy) => setPatchBusy(busy ? patch.id : null)}
                  onChanged={() => setRefreshTick((n) => n + 1)}
                />
              ))}
            </section>
          )}

          {state.project && (
            <section className="space-y-3" aria-label="Quarantaine worktree">
              <h4 className="text-[10px] font-bold uppercase text-muted">Worktree orphelin</h4>
              <p className="text-xs text-muted">Action manuelle uniquement : le serveur vérifie qu’aucun run actif ou rattachement Git n’existe.</p>
              <div className="flex gap-2">
                <input className="flex-1 bg-cc-bg-deep border border-border rounded-lg p-2! text-sm" value={orphanJobId} onChange={(e) => setOrphanJobId(e.target.value)} placeholder="Identifiant du job" aria-label="Identifiant du job orphelin" />
                <button className="btn btn--sm btn--danger" disabled={orphanBusy || !orphanJobId.trim()} onClick={() => {
                  if (!window.confirm("Déplacer ce résidu vers la quarantaine récupérable ?")) return;
                  setOrphanBusy(true); setOrphanMessage(null);
                  void api.quarantineWorktree(orphanJobId.trim()).then((res) => {
                    setOrphanMessage(res.ok ? `Quarantaine effectuée : ${res.quarantinePath ?? "emplacement protégé"}` : (res.error ?? res.reason ?? "Quarantaine refusée."));
                    if (res.ok) setOrphanJobId("");
                  }).catch((error: unknown) => setOrphanMessage(error instanceof Error ? error.message : String(error))).finally(() => setOrphanBusy(false));
                }}>Mettre en quarantaine</button>
              </div>
              {orphanMessage && <div className="note note--warn" role="alert">{orphanMessage}</div>}
            </section>
          )}

          {(state.latestMission || state.steps.some((s) => s.status === "failed" || s.error) || props.view === "logs") && (
            <section
              ref={logRef}
              tabIndex={-1}
              aria-label="Journal d'exécution"
              className="space-y-3 outline-none focus:ring-2 focus:ring-accent/50 rounded-xl"
            >
              <h4 className="text-[10px] font-bold uppercase text-muted">Journal d'exécution</h4>
              {state.latestMission && (
                <div className={state.latestMission.error ? "note note--warn" : "border border-border rounded-xl p-3!"}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong>Mission liée</strong>
                    <span className="text-[10px] font-semibold uppercase">
                      {state.latestMission.status}
                      {state.latestMission.phase ? ` · ${state.latestMission.phase}` : ""}
                    </span>
                  </div>
                  <div className="text-xs text-muted mono mt-1">Run {state.latestMission.id}</div>
                  {state.latestMission.error && (
                    <div className="text-sm text-red mt-2" role="alert">{state.latestMission.error}</div>
                  )}
                  {state.latestMission.log && (
                    <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-cc-bg-deep border border-border-soft p-3! text-xs">
                      {state.latestMission.log_truncated ? "… journal tronqué aux 4 000 derniers caractères\n" : ""}
                      {state.latestMission.log}
                    </pre>
                  )}
                </div>
              )}

              {/* P1 #25 — l'étape fautive remonte EN TÊTE du détail : sans ça,
                  il fallait dérouler tout le workflow pour trouver la cause. */}
              {state.steps.some((s) => s.status === "failed" || s.error) && (
                <div className="note note--warn" role="alert">
                  <strong>Cause de l'échec du workflow</strong>
                  {state.steps
                    .filter((s) => s.status === "failed" || s.error)
                    .slice(0, 3)
                    .map((s) => (
                      <div key={s.id} className="text-sm mt-1">
                        Étape {s.step_index + 1} — <span className="mono">{s.tool_id}</span>
                        {s.error && <div className="text-xs mt-0.5">{s.error}</div>}
                      </div>
                    ))}
                </div>
              )}
              {!state.latestMission && !state.steps.some((s) => s.status === "failed" || s.error) && (
                <div className="text-muted text-sm">Aucune trace d'exécution enregistrée.</div>
              )}
            </section>
          )}

          {state.workflow && (
            <div className="space-y-3">
              <WorkflowApprovalBanner
                meta={{ workflow_id: state.workflow.id }}
                onUpdated={async () => {
                  setRefreshTick((n) => n + 1);
                  await props.onUpdated();
                }}
              />
              <div className="text-[10px] font-bold uppercase text-muted">
                Workflow — {state.workflow.status}
              </div>
              <div className="text-sm">{state.workflow.title}</div>
              {state.steps.length === 0 ? (
                <div className="text-muted text-sm">Aucune étape enregistrée.</div>
              ) : (
                <ol className="space-y-1.5">
                  {state.steps.map((s) => (
                    <li
                      key={s.id}
                      className="flex items-start gap-3 text-sm border border-border-soft rounded-lg p-2.5!"
                    >
                      <span className="text-muted mono shrink-0">{s.step_index + 1}</span>
                      <span className="min-w-0 flex-1 break-words">
                        {s.tool_id}
                        {s.error && <span className="block text-red text-xs mt-1">{s.error}</span>}
                      </span>
                      <span className="text-[10px] font-semibold uppercase shrink-0">{s.status}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}

          {state.project && !state.workflow && !state.latestMission && !state.loading && (
            <div className="text-muted text-sm">Aucun workflow ni Mission lié à ce projet.</div>
          )}
        </div>
      </div>
    </div>
  );
}

function PatchProposalCard(props: {
  patch: PatchRow;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onError: (error: string | null) => void;
  onChanged: () => void;
}): React.ReactElement {
  const { patch } = props;
  const decide = async (action: "approve" | "reject" | "apply") => {
    if (action === "apply" && !window.confirm("Appliquer ce patch au dépôt et créer un commit ?")) return;
    props.onBusy(true);
    props.onError(null);
    try {
      const result = action === "approve"
        ? await api.approvePatch(patch.id)
        : action === "reject" ? await api.rejectPatch(patch.id) : await api.applyPatch(patch.id);
      if (!result.ok) props.onError(result.error ?? "Action refusée par le serveur.");
      else props.onChanged();
    } catch (error) {
      props.onError(error instanceof Error ? error.message : String(error));
    } finally {
      props.onBusy(false);
    }
  };
  return (
    <article className="border border-border rounded-xl p-3! space-y-2">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-sm break-words">{patch.title}</strong>
        <span className="text-[10px] font-semibold uppercase shrink-0">{patch.status}</span>
      </div>
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-cc-bg-deep border border-border-soft p-2! text-xs">{patch.diff_text}</pre>
      {patch.base_ref && <div className="text-[10px] text-muted">Base : <code>{patch.base_ref.slice(0, 12)}</code></div>}
      <div className="flex flex-wrap gap-2">
        {patch.status === "pending" && <>
          <button className="btn btn--sm btn--primary" disabled={props.busy} onClick={() => void decide("approve")}>Approuver</button>
          <button className="btn btn--sm btn--danger" disabled={props.busy} onClick={() => void decide("reject")}>Refuser</button>
        </>}
        {patch.status === "approved" && <button className="btn btn--sm btn--primary" disabled={props.busy} onClick={() => void decide("apply")}>{props.busy ? "Application…" : "Appliquer au dépôt"}</button>}
        {patch.applied_commit_sha && <span className="text-xs text-muted self-center">Commit <code>{patch.applied_commit_sha.slice(0, 12)}</code></span>}
      </div>
    </article>
  );
}
