PR-MOBILE-DESKTOP — Apps mobile iOS/Android + desktop Mac/Win/Linux (v0.91.0)

STACK
- Mobile: PWA + Capacitor v6
- Desktop: Tauri v2
- Code base partagé: React UI existante

PHASES
1. PWA enabled (manifest, service worker)
2. Capacitor v6 setup iOS + Android
3. Push notifications (APNs + FCM)
4. Tauri v2 desktop apps
5. Monitoring /status intégré
6. Code signing (Apple Dev $99/an + Win cert ~$200/an)

DECISION RULE merge+tag v0.91.0:
- PWA installable iOS Safari + Chrome desktop
- iOS TestFlight buildable
- Tauri Mac DMG buildable
- cost cap dev $20 (hors $$ certs récurrents Bibi)
