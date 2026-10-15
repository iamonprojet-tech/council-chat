// Préchargement des seules pages locales de l'app (choix du boby, saisie rapide).
// Jamais chargé dans la page boby elle-même : elle n'a accès à aucune API de l'app.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("bobyDesktop", {
  targets: (): Promise<unknown> => ipcRenderer.invoke("boby:targets"),
  choose: (id: string): void => ipcRenderer.send("boby:choose", id),
  quickSubmit: (text: string): Promise<boolean> => ipcRenderer.invoke("boby:quick-submit", text),
  quickClose: (): void => ipcRenderer.send("boby:quick-close"),
});
