// Préchargement des seules pages locales de l'app (choix du boby, réglages, saisie rapide).
// Jamais chargé dans la page boby elle-même : elle n'a accès à aucune API de l'app. Chaque
// canal vérifie aussi, côté processus principal, la page qui l'appelle.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("bobyDesktop", {
  targets: (): Promise<unknown> => ipcRenderer.invoke("boby:targets"),
  choose: (id: string): void => ipcRenderer.send("boby:choose", id),
  quickSubmit: (text: string): Promise<string> => ipcRenderer.invoke("boby:quick-submit", text),
  quickCheck: (text: string): Promise<string> => ipcRenderer.invoke("boby:quick-check", text),
  quickClose: (): void => ipcRenderer.send("boby:quick-close"),
  quickInfo: (): Promise<unknown> => ipcRenderer.invoke("boby:quick-info"),
  quickOpen: (): void => ipcRenderer.send("boby:quick-open"),
  tokenInfo: (): Promise<unknown> => ipcRenderer.invoke("boby:token-info"),
  submitToken: (token: string): Promise<unknown> => ipcRenderer.invoke("boby:token-submit", token),
  settings: (): Promise<unknown> => ipcRenderer.invoke("boby:settings"),
  setTarget: (id: string): Promise<unknown> => ipcRenderer.invoke("boby:set-target", id),
  setShortcut: (keys: unknown): Promise<unknown> => ipcRenderer.invoke("boby:set-shortcut", keys),
  setNotifications: (on: boolean): Promise<unknown> => ipcRenderer.invoke("boby:set-notifications", on),
  setOpenAtLogin: (on: boolean): Promise<unknown> => ipcRenderer.invoke("boby:set-open-at-login", on),
  prepareCage: (): Promise<unknown> => ipcRenderer.invoke("boby:prepare-cage"),
  installTools: (): Promise<unknown> => ipcRenderer.invoke("boby:install-tools"),
});
