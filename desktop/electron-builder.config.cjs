// Empaquetage Mac (electron-builder) : .dmg universel (Apple Silicon et Intel).
// Non signé par défaut : signature ad hoc seulement (sans elle, macOS refuse de lancer un
// binaire arm64). Pour signer et notariser, voir README.md (identité Developer ID).

/** @type {import("electron-builder").Configuration} */
module.exports = {
  appId: "org.myboby.desktop",
  productName: "boby",
  copyright: "© boby",
  directories: { output: "release" },
  files: ["dist/**", "pages/**", "assets/trayTemplate*.png", "package.json"],
  // Serveur boby et Node officiel pour « boby sur ce Mac » (scripts/stage-server.mjs).
  // Copiés depuis build/ et non build/server : electron-builder écarte toujours le node_modules
  // racine d'une ressource, dont le serveur a besoin.
  extraResources: [
    { from: "build", to: ".", filter: ["server/**/*", "node/**/*"] },
    // Gabarit de la VM de l'espace isolé (Lima), lu à sa préparation.
    { from: "cage", to: "cage" },
    // Avis et licences du code tiers embarqué (Hermes Desktop, skills…), exigés avec chaque copie.
    { from: "../THIRD_PARTY_NOTICES.md", to: "THIRD_PARTY_NOTICES.md" },
  ],
  asar: true,
  // Seules les langues de l'interface : un Mac en anglais garde les menus système en anglais.
  electronLanguages: ["fr", "en"],
  mac: {
    target: [{ target: "dmg", arch: ["universal"] }],
    category: "public.app-category.productivity",
    icon: "assets/icon.png",
    identity: process.env.CSC_NAME ? undefined : "-",
    hardenedRuntime: true,
    entitlements: "entitlements.mac.plist",
    entitlementsInherit: "entitlements.mac.plist",
    // Le serveur et Node sont déjà universels ou sans binaire propre à une architecture.
    x64ArchFiles: "Contents/Resources/{server,node}/**",
    extendInfo: {
      NSMicrophoneUsageDescription: "boby utilise le micro pour la dictée.",
      LSApplicationCategoryType: "public.app-category.productivity",
    },
  },
  dmg: { title: "boby" },
  // Fusibles Electron : l'app ne peut pas servir de Node détourné ni être déboguée de l'extérieur,
  // et ne charge que son archive vérifiée.
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    enableCookieEncryption: true,
    loadBrowserProcessSpecificV8Snapshot: false,
    grantFileProtocolExtraPrivileges: false,
  },
};
