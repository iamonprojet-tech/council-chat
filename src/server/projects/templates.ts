// PR-B v0.96 — 7 templates de projet pré-définis.
//
// Chaque template expose un generate_workflow qui produit un DAG de steps
// utilisant UNIQUEMENT des tool_ids présents dans tools_registry.

import type { WorkflowStepSpec } from "../workflows/types.ts";

export interface TemplateField {
  name: string;
  label: string;
  type: "text" | "textarea" | "select" | "number";
  required: boolean;
  options?: string[];
}

export interface ProjectTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  ask_for: TemplateField[];
  generate_workflow: (inputs: Record<string, unknown>) => WorkflowStepSpec[];
}

/** Raccourci : crée un step avec depends_on auto (tous les steps précédents). */
function step(
  index: number,
  tool_id: string,
  description: string,
  args: Record<string, unknown>,
  depends_on: number[] = [],
  requires_confirm = false,
): WorkflowStepSpec {
  return { index, tool_id, args, depends_on, description, requires_confirm };
}

function slugify(name: string): string {
  return name
    .toString()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "project";
}

// ---------------------------------------------------------------------------
// a) web-vitrine
// ---------------------------------------------------------------------------
function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

/** Recette native fixe ; aucune valeur utilisateur dans le script exécuté. */
export function staticSiteFiles(inputs: Record<string, unknown>): Array<[string, string]> {
    const name = escapeHtml(inputs.name ?? "Mon site");
    const desc = escapeHtml(inputs.description);
    const domain = escapeHtml(inputs.domain);
    const dir = slugify(String(inputs.name ?? "site"));
    const files: Array<[string, string]> = [
      ["package.json", JSON.stringify({ name: dir, version: "0.1.0", private: true, scripts: { build: "node build.mjs" } }, null, 2)],
      ["index.html", `<!DOCTYPE html>
<html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${name}</title><link rel="stylesheet" href="styles.css"></head>
<body><header><span class="brand">${name}</span><span class="tag">Bienvenue</span></header><main><p class="eyebrow">Une idée. Un projet.</p><h1>${name}</h1><p class="description">${desc}</p>${domain ? `<p class="domain">${domain}</p>` : ""}<a class="button" href="#projet">Découvrir le projet</a><section id="projet"><h2>Construisons la suite.</h2><p>Cette page est le point de départ de votre projet. Ses fichiers restent modifiables et exportables.</p></section></main><footer>${name}</footer></body></html>`],
      ["styles.css", `:root{font-family:system-ui,sans-serif;color:#172c29;background:#f4f1e8}*{box-sizing:border-box}body{margin:0}header,main,footer{max-width:1080px;margin:auto;padding:32px}header{display:flex;justify-content:space-between;border-bottom:1px solid #d3d8cc}.brand{font-weight:750}.tag,.eyebrow{text-transform:uppercase;letter-spacing:.15em;font-size:.75rem}.tag{color:#506860}main{padding-top:100px}h1{font-size:clamp(2.8rem,8vw,6rem);line-height:1.03;letter-spacing:-.055em;overflow-wrap:anywhere;max-width:900px}p{line-height:1.7}.description{font-size:1.3rem;max-width:680px;white-space:pre-wrap;overflow-wrap:anywhere}.domain{color:#506860}.button{display:inline-block;color:white;background:#214f42;padding:16px 26px;border-radius:8px;text-decoration:none;margin:24px 0}section{margin-top:100px;padding:32px;background:#e5e8db;border-radius:16px}footer{margin-top:60px;color:#506860}@media(max-width:600px){header,main,footer{padding:24px}main{padding-top:56px}section{margin-top:56px}}`],
      ["build.mjs", `import { mkdirSync, copyFileSync, statSync } from "node:fs";
mkdirSync("dist", { recursive: true });
for (const file of ["index.html", "styles.css"]) copyFileSync(file, "dist/" + file);
if (!statSync("dist/index.html").isFile()) throw new Error("Page absente");
process.stdout.write("Site construit : page et styles disponibles.\\n");
`],
    ];
  return files;
}

const webVitrine: ProjectTemplate = {
  id: "web-vitrine",
  name: "Site web vitrine",
  description: "Prépare un site statique modifiable, prêt à construire et à prévisualiser dans Boby.",
  category: "web",
  ask_for: [
    { name: "description", label: "Description / pitch", type: "textarea", required: true },
    { name: "domain", label: "Domaine visé (optionnel)", type: "text", required: false },
  ],
  generate_workflow(inputs): WorkflowStepSpec[] {
    const dir = slugify(String(inputs.name ?? "site"));
    return [step(0, "filesystem.create_directory", "Crée le dossier projet", { path: dir }),
      ...staticSiteFiles(inputs).map(([file, content], index) => step(index + 1, "filesystem.write_file", `Prépare ${file}`,
        { path: `${dir}/${file}`, content }, [index]))];
  },
};

// ---------------------------------------------------------------------------
// b) web-blog
// ---------------------------------------------------------------------------
const webBlog: ProjectTemplate = {
  id: "web-blog",
  name: "Blog avec MDX",
  description: "Scaffold Astro + MDX, un article seed, commit + PR.",
  category: "web",
  ask_for: [
    { name: "name", label: "Nom du blog", type: "text", required: true },
    { name: "niche", label: "Niche / sujet", type: "text", required: true },
  ],
  generate_workflow(inputs): WorkflowStepSpec[] {
    const name = String(inputs.name ?? "blog");
    const niche = String(inputs.niche ?? "tech");
    const dir = slugify(name);
    return [
      step(0, "filesystem.create_directory", "Crée le dossier blog", { path: dir }),
      step(1, "filesystem.write_file", "Écrit package.json", {
        path: `${dir}/package.json`,
        content: JSON.stringify({ name: dir, version: "0.1.0", private: true }, null, 2),
      }, [0]),
      step(2, "filesystem.write_file", "Écrit la home", {
        path: `${dir}/index.html`,
        content: `<h1>${name}</h1><p>Blog sur ${niche}</p>`,
      }, [0, 1]),
      step(3, "filesystem.create_directory", "Crée le dossier des articles", {
        path: `${dir}/posts`,
      }, [0]),
      step(4, "filesystem.write_file", "Écrit le premier article", {
        path: `${dir}/posts/hello.mdx`,
        content: `---\ntitle: "Hello ${niche}"\ndate: ${new Date().toISOString().split("T")[0]}\n---\n\nPremier article sur ${niche}.`,
      }, [1, 3]),
      step(5, "git.commit", "Commit initial", {
        cwd: dir,
        message: `feat: scaffold blog ${name}`,
        files: ["package.json", "index.html", "posts/hello.mdx"],
      }, [2, 4]),
      step(6, "gh.create_pr", "Ouvre une PR GitHub", {
        cwd: dir,
        title: `feat: blog ${name}`,
        body: `Blog seed sur la niche ${niche}.`,
      }, [5], true),
    ];
  },
};

// ---------------------------------------------------------------------------
// c) mobile-expo
// ---------------------------------------------------------------------------
const mobileExpo: ProjectTemplate = {
  id: "mobile-expo",
  name: "App mobile Expo",
  description: "Scaffold React Native (Expo), écrans basiques, commit + PR.",
  category: "mobile",
  ask_for: [
    { name: "name", label: "Nom de l'app", type: "text", required: true },
    { name: "description", label: "Description", type: "textarea", required: true },
  ],
  generate_workflow(inputs): WorkflowStepSpec[] {
    const name = String(inputs.name ?? "app");
    const desc = String(inputs.description ?? "");
    const dir = slugify(name);
    return [
      step(0, "filesystem.create_directory", "Crée le dossier app", { path: dir }),
      step(1, "filesystem.write_file", "Écrit package.json", {
        path: `${dir}/package.json`,
        content: JSON.stringify({ name: dir, version: "0.1.0", main: "index.js", scripts: { start: "expo start" } }, null, 2),
      }, [0]),
      step(2, "filesystem.write_file", "Écran d'accueil", {
        path: `${dir}/App.tsx`,
        content: `import { Text, View } from "react-native";\nexport default function App() {\n  return <View><Text>${name}</Text><Text>${desc}</Text></View>;\n}`,
      }, [0, 1]),
      step(3, "git.commit", "Commit initial", {
        cwd: dir,
        message: `feat: scaffold expo app ${name}`,
        files: ["package.json", "App.tsx"],
      }, [2]),
      step(4, "gh.create_pr", "Ouvre une PR GitHub", {
        cwd: dir,
        title: `feat: mobile app ${name}`,
        body: desc,
      }, [3], true),
    ];
  },
};

// ---------------------------------------------------------------------------
// d) cli-node
// ---------------------------------------------------------------------------
const cliNode: ProjectTemplate = {
  id: "cli-node",
  name: "CLI tool Node.js",
  description: "npm init + src/cli.ts + tests + commit + PR (publish manuel).",
  category: "dev",
  ask_for: [
    { name: "name", label: "Nom du package", type: "text", required: true },
    { name: "command_purpose", label: "Objectif de la commande", type: "textarea", required: true },
  ],
  generate_workflow(inputs): WorkflowStepSpec[] {
    const name = String(inputs.name ?? "cli");
    const purpose = String(inputs.command_purpose ?? "");
    const dir = slugify(name);
    return [
      step(0, "filesystem.create_directory", "Crée le dossier CLI", { path: dir }),
      step(1, "filesystem.write_file", "Écrit package.json", {
        path: `${dir}/package.json`,
        content: JSON.stringify({ name: dir, version: "0.1.0", bin: { [dir]: "dist/cli.js" }, scripts: { test: "node --test" } }, null, 2),
      }, [0]),
      // Fix cross-audit Gemini : RCE critique. L'ancien template construisait
      // du JS par concaténation avec un escape `.replace(/"/g, '\\"')` qui ne
      // gère pas \n, backticks, $(...) ou \u-sequences → injection triviale
      // exécutée par npm.test au step suivant. Solution : JSON.stringify pour
      // produire une string littérale JS bien échappée par le parser JSON,
      // sûre dans tous les contextes.
      step(2, "filesystem.create_directory", "Crée le dossier source", {
        path: `${dir}/src`,
      }, [0]),
      step(3, "filesystem.write_file", "Écrit src/cli.ts", {
        path: `${dir}/src/cli.ts`,
        content: `#!/usr/bin/env node\nconsole.log(${JSON.stringify(purpose)});\n`,
      }, [1, 2]),
      step(4, "filesystem.write_file", "Écrit un test basique", {
        path: `${dir}/src/cli.test.ts`,
        content: `import { test } from "node:test";\nimport { strict as assert } from "node:assert";\ntest("runs", () => assert.ok(true));`,
      }, [1, 2]),
      step(5, "npm.test", "Lance les tests", { cwd: dir, script: "test" }, [3, 4]),
      step(6, "git.commit", "Commit initial", {
        cwd: dir,
        message: `feat: scaffold CLI ${name}`,
        files: ["package.json", "src/cli.ts", "src/cli.test.ts"],
      }, [5]),
      step(7, "gh.create_pr", "Ouvre une PR GitHub", {
        cwd: dir,
        title: `feat: CLI ${name}`,
        body: purpose,
      }, [6], true),
    ];
  },
};

// ---------------------------------------------------------------------------
// e) fine-tune
// ---------------------------------------------------------------------------
const fineTune: ProjectTemplate = {
  id: "fine-tune",
  name: "Fine-tune IA — dataset prep",
  description: "Prépare un dataset JSONL, génère la config, commit.",
  category: "ai",
  ask_for: [
    { name: "base_model", label: "Modèle de base", type: "text", required: true },
    { name: "dataset_url", label: "URL ou description du dataset", type: "text", required: true },
    { name: "task_description", label: "Description de la tâche", type: "textarea", required: true },
  ],
  generate_workflow(inputs): WorkflowStepSpec[] {
    const model = String(inputs.base_model ?? "gpt-4o");
    const ds = String(inputs.dataset_url ?? "");
    const task = String(inputs.task_description ?? "");
    const dir = slugify(model + "-" + task).slice(0, 40);
    return [
      step(0, "filesystem.create_directory", "Crée le dossier dataset", { path: dir }),
      step(1, "filesystem.write_file", "Écrit dataset.jsonl", {
        path: `${dir}/dataset.jsonl`,
        content: JSON.stringify({ instruction: task, input: ds, output: "placeholder" }),
      }, [0]),
      step(2, "boby_local.chat", "Review / formatte le dataset", {
        prompt: `Review ce dataset pour fine-tune ${model}. Task: ${task}.`,
      }, [1]),
      step(3, "filesystem.write_file", "Écrit training_config.json", {
        path: `${dir}/training_config.json`,
        content: JSON.stringify({ model, dataset: `${dir}/dataset.jsonl`, epochs: 3 }, null, 2),
      }, [0, 2]),
      step(4, "git.commit", "Commit dataset + config", {
        cwd: dir,
        message: `feat: dataset prep for ${model}`,
        files: ["dataset.jsonl", "training_config.json"],
      }, [3]),
    ];
  },
};

// ---------------------------------------------------------------------------
// f) marketing-campagne
// ---------------------------------------------------------------------------
const marketingCampagne: ProjectTemplate = {
  id: "marketing-campagne",
  name: "Campagne lancement produit",
  description: "Génère image hero + vidéo intro, publie sur les canaux configurés.",
  category: "marketing",
  ask_for: [
    { name: "product_name", label: "Nom du produit", type: "text", required: true },
    { name: "audience", label: "Audience cible", type: "text", required: true },
    { name: "tone", label: "Ton (fun, pro, technique)", type: "text", required: true },
    { name: "channels", label: "Canaux (slack, telegram)", type: "text", required: true },
  ],
  generate_workflow(inputs): WorkflowStepSpec[] {
    const product = String(inputs.product_name ?? "Produit");
    const audience = String(inputs.audience ?? "");
    const tone = String(inputs.tone ?? "pro");
    const channels = String(inputs.channels ?? "telegram");
    const steps: WorkflowStepSpec[] = [
      step(0, "media.fal.flux-2", "Génère l'image hero", {
        prompt: `Hero image for ${product}, targeting ${audience}, tone: ${tone}`,
      }),
      step(1, "media.fal.veo-3-1", "Génère la vidéo intro 5s", {
        prompt: `5-second intro video for ${product}, audience: ${audience}, tone: ${tone}`,
      }),
    ];
    let idx = 2;
    if (channels.includes("slack")) {
      steps.push(step(idx, "slack.post_message", "Poste sur Slack", {
        channel: "#general",
        text: `🚀 ${product} is live! Target: ${audience}. Tone: ${tone}.`,
      }, [0, 1]));
      idx++;
    }
    if (channels.includes("telegram")) {
      steps.push(step(idx, "telegram.send_message", "Poste sur Telegram", {
        chat_id: "default",
        text: `🚀 ${product} is live! Target: ${audience}. Tone: ${tone}.`,
      }, [0, 1]));
      idx++;
    }
    return steps;
  },
};

// ---------------------------------------------------------------------------
// g) prospection-cold
// ---------------------------------------------------------------------------
const prospectionCold: ProjectTemplate = {
  id: "prospection-cold",
  name: "Cold outreach commercial",
  description: "Recherche prospects, scrape LinkedIn, envoie email, log CRM.",
  category: "sales",
  ask_for: [
    { name: "target_segment", label: "Segment cible", type: "text", required: true },
    { name: "value_prop", label: "Proposition de valeur", type: "textarea", required: true },
    { name: "list_size", label: "Nombre de prospects visés", type: "number", required: true },
  ],
  generate_workflow(inputs): WorkflowStepSpec[] {
    const segment = String(inputs.target_segment ?? "startups");
    const value = String(inputs.value_prop ?? "");
    const size = Number(inputs.list_size ?? 10);
    return [
      step(0, "tavily.search", "Recherche de prospects", {
        query: `${segment} founders contact email`,
        max_results: Math.min(size, 10),
      }),
      step(1, "browser:navigate", "Ouvre LinkedIn", { url: "https://www.linkedin.com" }, [0]),
      step(2, "browser:get_text", "Scrape la page", { selector: "body" }, [1]),
      step(3, "gmail.send", "Envoie l'email de prospection", {
        to: "prospect@example.com",
        subject: `Quick question about ${segment}`,
        body: value,
      }, [2], true),
      step(4, "notion.create_page", "Log dans Notion", {
        parent: "Prospection",
        title: `Outreach ${segment}`,
        content: value,
      }, [3]),
    ];
  },
};

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------
export const PROJECT_TEMPLATES: Record<string, ProjectTemplate> = {
  [webVitrine.id]: webVitrine,
  [webBlog.id]: webBlog,
  [mobileExpo.id]: mobileExpo,
  [cliNode.id]: cliNode,
  [fineTune.id]: fineTune,
  [marketingCampagne.id]: marketingCampagne,
  [prospectionCold.id]: prospectionCold,
};

export function listTemplates(): ProjectTemplate[] {
  return Object.values(PROJECT_TEMPLATES);
}

export function getTemplate(id: string): ProjectTemplate | null {
  return PROJECT_TEMPLATES[id] ?? null;
}
