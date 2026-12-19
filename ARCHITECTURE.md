# ARCHITECTURE.md — Magic Voice Scriber (Thunderbird Edition)

Ce document décrit l'architecture technique interne, les flux de données et les choix d'ingénierie de **Magic Voice Scriber** pour Thunderbird 128+ ESR (Manifest V3).

---

## 1. Vue d'Ensemble du Système

**Magic Voice Scriber** est une WebExtension Manifest V3 pure en Vanilla JavaScript (zéro bundler, zéro dépendance externe, zéro Experiment API). Elle associe un **bouton flottant à ondes blanches injecté au curseur** (`compose/compose-injected.js`) à un moteur de capture audio microphone et d'orchestration réseau multi-moteurs dans l'Event Page (`background.js`, `mvs-providers.js`).

```mermaid
flowchart TD
    subgraph ComposeWindow["Fenêtre de Rédaction Thunderbird (Compose)"]
        Editor["Éditeur HTML (body[contenteditable='true'])"]
        CaretPill["compose/compose-injected.js\n(La Goutte Vocale sous le Curseur & Ghost Mode - Shadow DOM)"]
    end

    subgraph BackgroundContext["Arrière-Plan Privilégié (Event Page MV3)"]
        BG["background.js\n(Capture Audio, AnalyserNode 5 Barres, Buffer PCM & Routeur)"]
        Providers["mvs-providers.js\n(MVSProviders)"]
    end

    subgraph AIProviders["Moteurs d'IA (Trio BYOK 1-Passe)"]
        Gemini["1. Google Gemini API (Par défaut et Recommandé)\n• gemini-transcribe-1 (REST + customVocabulary)\n• gemini-transcribe-live-1 (WebSocket SMART + customVocabulary)"]
        Mistral["2. Mistral AI (Voxtral 3)\n• voxtral-small-transcribe-3-0 (SOTA ~24B)\n• voxtral-mini-transcribe-3-0 (Rapide ~4B)"]
        Local["3. Modèle 100% Local Souverain\n• STT : localhost:8000 (Whisper.cpp / Faster-Whisper)"]
    end

    CaretPill <-->|"startAudioSession / keepAliveAudioSession\nstopAndTranscribeSession"| BG
    BG --> Providers
    Providers --> Gemini
    Providers --> Mistral
    Providers --> Local
    CaretPill -->|"Insertion au curseur sans perte de focus\n(execCommand insertText / Range)"| Editor
```

---

## 2. Structure des Fichiers

```text
magic-voice-scriber-thunderbird/
├── manifest.json                  # Manifeste WebExtension MV3 (Thunderbird >= 128.0)
├── background.js                  # Event Page : capture micro, 5 barres d'ondes, streaming Live, KeepAlive
├── mvs-providers.js               # Orchestrateur des 3 familles de moteurs IA + prompts Rambler
├── compose/
│   └── compose-injected.js        # Goutte Vocale (20-22 px visuel, hitbox 32 px) + Ghost Mode accessible (Closed Shadow DOM)
├── setup/
│   ├── setup.html                 # Assistant de configuration initiale & diagnostic système (Onboarding Wizard, 5 étapes)
│   ├── setup.css                  # Styles du wizard (surfaces tonales opaques, tokens --mvs-brand-*, WCAG 2.1 AA / 1.4.11)
│   └── setup.js                   # Détection OS (Snap vs .deb), test micro Gecko #2080573 (1,8 s), test API & permissions optionnelles
├── options/
│   ├── options.html               # Interface de paramétrage multi-fournisseurs (role="switch", aria-describedby, SVG inline)
│   ├── options.css                # Styles de la page d'options (tokens --mvs-brand-*, prefers-reduced-motion)
│   └── options.js                 # Logique de configuration, permissions.contains fail-closed et contrôle refus permissions.request
├── icons/                         # Icônes PNG officielles avec bordure foncée (16, 32, 48, 64, 128)
├── _locales/                      # Dictionnaires i18n (en, fr, es, pt, de, vi)
├── test/
│   └── mvs.test.js                # Suite de tests unitaires automatisés (Node.js test runner)
├── build.sh                       # Script de packaging .xpi vers dist/ avec garde-fou DEBUG
└── icon.png                       # Icône officielle 128x128
```

---

## 3. Machine à États de la Goutte Vocale In-Situ (`compose/compose-injected.js`)

```mermaid
stateDiagram-v2
    [*] --> IDLE_FLOATING : Injection au curseur (20-22 px / hitbox 32 px, Ghost Mode accessible)
    IDLE_FLOATING --> ONBOARDING : Clé API Cloud manquante (Alt+Shift+S / Clic)
    IDLE_FLOATING --> RECORDING : Configuration valide & Micro autorisé
    RECORDING --> PAUSED : Touche Espace / Bouton Pause
    PAUSED --> RECORDING : Touche Espace / Bouton Reprendre
    RECORDING --> THINKING : Bouton Stop / Touche Entrée / Plafond 5 min
    PAUSED --> THINKING : Bouton Stop / Touche Entrée
    RECORDING --> IDLE_FLOATING : Touche Échap / Bouton Annuler (Annulation propre)
    PAUSED --> IDLE_FLOATING : Touche Échap / Bouton Annuler
    THINKING --> DONE : Texte nettoyé reçu & mutation DOM vérifiée
    THINKING --> IDLE_FLOATING : Silence HTTP 200 (notice non bloquante statusNoSpeech)
    THINKING --> ERROR : Échec réseau / Quota / Auth (conservation RAM temporaire pour Réessayer)
    DONE --> IDLE_FLOATING : Repli fluide vers la micro-pastille (450 ms)
    ERROR --> IDLE_FLOATING : Touche Échap / Fermeture bannière (purge RAM)
```

---

## 4. Détail des 3 Pipelines d'Intelligence Vocale (`mvs-providers.js`)

### 4.1 Pipeline 1 : Google Gemini (Par défaut)
- **Invariant Strict #1 (Gemini SMART = Zéro Prompt & Zéro Mode de Style)** :
  - L'API Gemini de transcription (`gemini-transcribe-1` et `gemini-transcribe-live-1`) fonctionne exclusivement en mode `SMART`.
  - Elle n'est PAS un LLM conversationnel et n'accepte AUCUN `systemInstruction`, AUCUN prompt utilisateur ni d'arguments de reformulation.
  - Le sélecteur de styles est masqué dès lors que Gemini est actif, valorisant la rapidité de traitement en 1 seule passe.
- **`gemini-transcribe-1` (REST)** :
  - Envoie le blob audio encodé en Base64 dans `contents[0].parts[0].inlineData` avec `generationConfig.audioTranscriptionConfig.mode = "SMART"`, et, si renseignés, `customVocabulary` (jusqu'à 1 000 termes) et `sourceText` (sélection active jusqu'à 64 KiB UTF-8 pour la retouche vocale native, sans prompt ni temperature). Un refus conversationnel anglais sur session sans `sourceText` est filtré en `{ success: true, text: "" }`.
- **Authentification** :
  - En mode REST (`gemini-transcribe-1`), la clé transite via l'en-tête HTTP `x-goog-api-key`.
  - En mode WebSocket Live (`gemini-transcribe-live-1`, `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`), la clé est transmise dans le paramètre `?key=` conformément à la contrainte officielle de l'API Gemini `v1beta` (sur transport TLS chiffré).
- **Résilience coupure WebSocket** : En cas de perte WS (y compris pendant une pause), `background.js` active un drapeau `wsDegraded` forçant le repli REST sur `blobFinal` à l'arrêt.
  - Avantage : Traitement natif en **une seule passe** (transcription + suppression des hésitations + résolution d'auto-corrections + ponctuation + biais contextuel sur noms propres et acronymes).
- **`gemini-transcribe-live-1` (WebSocket)** :
  - Établit une session WebSocket Bidi sur `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`.
  - Envoie le message initial `setup` avec `model: "models/gemini-transcribe-live-1"`, `responseModalities: ["TEXT"]` et `inputAudioTranscription: { mode: "SMART", languageCodes: [] }` (avec `customVocabulary` optionnel jusqu'à 1 000 termes et `sourceText` optionnel jusqu'à 30 KiB UTF-8 lors d'une retouche sur sélection).
  - **Contrat strict `SMART` & hygiène silence** : `background.js` n'ingère **jamais** `serverContent.modelTurn` (canal conversationnel) et **remplace** strictement `texteValideLive` à chaque `inputTranscription` (retour cumulatif officiel Google). Une garde RMS locale (`SEUIL_RMS_PAROLE = 0.006`, min. 2 trames actives) court-circuite les enregistrements silencieux vers `{ success: true, text: "" }` (notice pilule `statusNoSpeech` dans la langue de l'utilisateur). Les conteneurs live utilisent `white-space: pre-wrap` pour préserver les sauts de paragraphes.
  - Diffuse des tranches audio PCM 16 kHz (`audio/pcm;rate=16000`) et affiche les fragments transcrits en temps réel (masqués pendant une retouche sur sélection pour garder la sélection intacte jusqu'à la finalisation).

### 4.2 Pipeline 2 : Mistral AI (Génération Voxtral 3 en 1-Passe REST)
1. **Requête Multipart** : Requête `POST` vers `https://api.mistral.ai/v1/audio/transcriptions` avec en-tête `Authorization: Bearer <API_KEY>`.
2. **Choix du Modèle** :
   - `voxtral-small-transcribe-3-0` : Modèle SOTA ~24B haute précision multilingue, ponctuation et respect du jargon (\$0.0040/min, recommandé par défaut).
   - `voxtral-mini-transcribe-3-0` : Modèle ~4B ultra-léger et rapide pour les dictées courtes (\$0.0035/min).
3. **Traitement 1-Passe sans LLM Secondaire** : Nettoyage sémantique natif éliminant tics de langage et répétitions sans second appel vers `/v1/chat/completions`.

### 4.3 Pipeline 3 : Modèle Local Souverain (Whisper Local)
1. **Étape STT Locale (1 passe par défaut)** : Requête `POST` vers `http://localhost:8000/v1/audio/transcriptions` (compatible `faster-whisper-server`, `speaches`, `whisper.cpp`). Un nettoyage LLM optionnel n'est exécuté que si `localLlmUrl` est explicitement renseigné.
2. **Confidentialité Hors-Ligne & Permissions Optionnelles** : Les origines `http://localhost/*` et `http://127.0.0.1/*` sont déclarées en `optional_host_permissions` (retrait de `*://*/*`) et demandées à la demande. L'audio ne quitte jamais la machine locale de l'utilisateur.

---

## 5. Insertion Chirurgicale In-Situ dans l'Éditeur Thunderbird

L'insertion s'effectue directement depuis `compose/compose-injected.js` dans le contexte DOM du compositeur :
1. Restaure la position mémorisée du curseur dans `body[contenteditable='true']`.
2. Convertit et insère le texte nettoyé à la position exacte du curseur via `document.execCommand("insertText", false, texte)` afin de conserver l'historique d'annulation natif (`Ctrl+Z`).
3. En cas d'indisponibilité de `execCommand`, utilise un repli basé sur `window.getSelection().getRangeAt(0)` en générant des nœuds DOM sûrs (`createTextNode` et `<br>`).
4. Replie doucement l'interface vers la micro-pastille 14 px après 450 ms de confirmation visuelle.

---

## 6. Sécurité, Permissions & Accessibilité (WCAG 2.1 AA / 1.4.11)

- **Zéro injection HTML non sanitisée** : Aucune utilisation de `innerHTML`, `outerHTML` ou `insertAdjacentHTML`.
- **Zéro exécution dynamique** : Aucune utilisation de `eval()` ou `new Function()`.
- **Zéro dialogue bloquant** : Aucune utilisation de `window.alert()`, `confirm()` ou `prompt()`.
- **Cloisonnement IPC & clés** : `background.js` vérifie `expediteur.id === browser.runtime.id`, restreint les actions sensibles aux pages internes (`estPageInterne`), lie la sauvegarde audio temporaire au `tabId` propriétaire, valide strictement les URL (`https:` hors loopback exact, blocage `user:pass@` et link-local/metadata `169.254.169.254`) et isole strictement `mistralApiKey`.
- **Permissions moindre privilège** : `data_collection_permissions.required: ["personalCommunications"]`, `host_permissions` limitées à Google Gemini et Mistral AI, `optional_host_permissions` restreintes à `http://localhost/*` et `http://127.0.0.1/*` (aucun `*://*/*`).
- **Purge audio RAM** : Purge immédiate dès succès, `Échap`, fermeture bannière d'erreur, `pagehide` ou fermeture d'onglet ; conservation temporaire uniquement en cas d'erreur pour permettre « Réessayer ».
- **Accessibilité & Design Tokens** : Tokens `--mvs-brand-*` unifiés (clair `#b44304` + `#fff`, hover `#9a3412` ; sombre `#f97316` + `#0f172a`, hover `#fb923c` + `#0f172a`), pistes de switches `#64748b` (≥ 3:1), `role="switch"` sans double `<label>`, `aria-describedby`, `role="alert"` / `aria-live="assertive"` sur les erreurs, focus déplacé sur le `h2` de chaque étape dans `setup`, `@media (prefers-reduced-motion: reduce)` et suppression de `transition: all`. Surfaces tonales opaques sans `backdrop-filter` sur les grandes cartes `options`/`setup` ; flou limité aux petites surfaces flottantes avec fond `≥ 0.90` et fallbacks.

---

## 7. Cycle de Vie d'Onboarding & Diagnostic Système (`setup/`)

```mermaid
sequenceDiagram
    autonumber
    actor User as Utilisateur
    participant TB as Thunderbird
    participant BG as background.js
    participant Wizard as setup/setup.html
    participant Engine as MVSProviders

    Note over TB,BG: Première installation du module (.xpi)
    TB->>BG: browser.runtime.onInstalled (reason: "install")
    BG->>TB: browser.tabs.create("setup/setup.html")
    TB->>Wizard: Affichage du Wizard interactif (5 étapes)
    
    rect rgb(240, 248, 255)
    Note over Wizard: Étape 1 : Microphone & OS
    Wizard->>TB: browser.runtime.getPlatformInfo()
    Wizard->>TB: navigator.mediaDevices.getUserMedia()
    Wizard->>Wizard: Analyse FFT 5 barres (RMS temps réel)
    alt Linux & Signal = 0 (Snap bloqué)
        Wizard-->>User: Alerte Snap AppArmor & Guide d'installation .deb
    else Signal valide
        Wizard-->>User: Badge vert ✓ Microphone opérationnel
    end
    end

    rect rgb(255, 245, 238)
    Note over Wizard: Étape 2 : Moteur d'IA & Clé API
    Wizard->>BG: sendMessage({ action: "testProvider", config })
    BG-->>Wizard: Résultat du test (Connexion réussie ✓)
    end

    rect rgb(254, 243, 199)
    Note over Wizard: Étape 3 : Ergonomie & Raccourcis
    Wizard-->>User: Panneau SMART natif (Gemini Transcribe 1), switch Goutte Vocale & raccourci Alt+Shift+S
    end

    rect rgb(243, 232, 255)
    Note over Wizard: Étape 4 : Bac à Sable Interactif (« Essayez la Magie »)
    User->>Wizard: Lecture à voix haute de la phrase test avec hésitations
    Wizard->>Wizard: Capture audio & Analyseur FFT 5 barres
    Wizard->>Engine: MVSProviders.transcrire(config, audioBase64)
    Engine-->>Wizard: Texte nettoyé (« ...rapport financier d'ici vendredi à 14 heures ? »)
    Wizard-->>User: Affichage du résultat en direct + Badges verts ✓
    end

    rect rgb(245, 255, 245)
    Note over Wizard: Étape 5 : Clôture & Sauvegarde
    User->>Wizard: Clic "Enregistrer et commencer à dicter ✓"
    Wizard->>TB: browser.storage.local.set(config)
    Wizard->>TB: Fermeture propre de l'onglet setup
    end
```

- **Déclenchement automatique garanti** : Lors du premier démarrage (`onInstalled` avec `details.reason === "install"`), Thunderbird ouvre un onglet dédié présentant l'assistant. Les mises à jour ultérieures (`reason === "update"`) n'ouvrent aucun onglet intempestif afin de respecter la tranquillité de l'utilisateur ; seule une notice ponctuelle non bloquante dans le Shadow DOM du composeur avertit une unique fois les utilisateurs macOS passant d'une version `< 1.5.0` à `1.5.0` du passage au raccourci `Control + Maj + S` (`MacCtrl+Shift+S`, sauf raccourci déjà personnalisé dans `commands.getAll()`). Un anti-rebond de `500 ms` sur `basculerActivationWidget()` empêche tout double déclenchement entre `commands.onCommand` et l'écouteur `keydown` local.
- **Accès permanent** : L'assistant reste accessible à tout instant depuis la page des options via le bouton « Relancer l'assistant de configuration & diagnostic ».
- **Détection active du confinement Snap** : En inspectant à la fois l'OS retourné par l'API WebExtension et le niveau d'amplitude du microphone après ouverture du flux, l'assistant identifie immédiatement le silence absolu caractéristique de l'absence de plug `audio-record` dans le paquet Snap d'Ubuntu, orientant l'utilisateur vers la solution native `.deb` officielle sans ambiguïté.
- **Bac à sable interactif de validation immédiate** : Permet à l'utilisateur de tester en conditions réelles sa configuration microphone et sa clé API avant même d'ouvrir sa première fenêtre de rédaction.

