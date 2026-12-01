// Arrêter prend la place d'Envoyer : le second clic d'un double clic tombait sur Arrêter et annulait la
// demande qui venait de partir. Un clic sur Arrêter juste après un clic sur Envoyer n'arrête donc rien.

/** Délai après un clic sur Envoyer pendant lequel un clic sur Arrêter est le second clic d'un double clic. */
export const STOP_GUARD_MS = 400;

/** `sentAt` : instant du dernier clic sur Envoyer (0 : jamais, ex. envoi par la touche Entrée). */
export const isDoubleClickStop = (sentAt: number, now: number): boolean => sentAt > 0 && now - sentAt < STOP_GUARD_MS;
