// Systèmes de notification sonores par synthèse AudioContext (Boby Cockpit Pro)
// Génère des sons locaux sans télécharger de fichiers ou faire de requêtes réseau.

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
  }
  if (audioCtx.state === "suspended") {
    void audioCtx.resume();
  }
  return audioCtx;
}

/** Joue un carillon de succès (Work Order approuvé, exécution réussie). */
export function playSuccessSound(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;

    const playTone = (freq: number, start: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.12, start + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(start);
      osc.stop(start + duration);
    };

    // Suite d'accords ascendants (Arpège C-major)
    playTone(523.25, now, 0.35); // C5
    playTone(659.25, now + 0.08, 0.35); // E5
    playTone(783.99, now + 0.16, 0.45); // G5
    playTone(1046.50, now + 0.24, 0.6); // C6
  } catch (err) {
    console.warn("Échec audio success :", err);
  }
}

/** Joue une double alerte grave (Erreur, échec exécution). */
export function playErrorSound(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;

    const playBeep = (freq: number, start: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sawtooth"; // Son plus tranchant
      osc.frequency.setValueAtTime(freq, start);

      // Filtre passe-bas pour adoucir le sawtooth
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(1000, start);

      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.15, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);

      osc.start(start);
      osc.stop(start + duration);
    };

    playBeep(220, now, 0.18); // A3
    playBeep(220, now + 0.22, 0.25); // A3
  } catch (err) {
    console.warn("Échec audio error :", err);
  }
}

/** Joue une sonnerie descendante neutre (Entrée en Cooldown, timeout). */
export function playCooldownSound(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "triangle";
    osc.frequency.setValueAtTime(440, now); // A4
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.4); // Slide down to A3

    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.15, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.45);
  } catch (err) {
    console.warn("Échec audio cooldown :", err);
  }
}
