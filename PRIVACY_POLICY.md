# Politique de Confidentialité / Privacy Policy — Magic Voice Scriber

*Dernière mise à jour : 19 décembre 2026*

---

## 🇫🇷 Version Française

### 1. Principe Fondamental : Zéro Collecte de Données
**Magic Voice Scriber** est conçu selon le principe du respect absolu de la vie privée (*Privacy by Design*) :
- **Aucun serveur intermédiaire** : L'extension est développée par **MTF Karukera** et fonctionne intégralement en local au sein de votre client Thunderbird. Nous ne possédons aucun serveur de collecte et n'interceptons jamais vos enregistrements vocaux, vos courriels ou vos clés d'API.
- **Aucune télémétrie ni pistage** : Aucun outil d'analyse, traceur publicitaire ou script de télémétrie n'est intégré dans l'extension.

### 2. Traitement des Données Vocales et Textuelles
Lorsque vous déclenchez manuellement une dictée vocale (via le bouton de rédaction ou le raccourci clavier `Alt+Shift+S` / `⌃⇧S` sur macOS) :
- L'audio capturé par votre microphone est conservé temporairement en mémoire vive (RAM) le temps de l'enregistrement. En cas de succès ou d'annulation (`Échap`), il est immédiatement purgé. **Exception unique pour la résilience** : en cas d'échec réseau ou serveur, le dernier enregistrement reste conservé temporairement en RAM uniquement pour permettre l'action « Réessayer » ; il est purgé dès qu'une tentative réussit, à la pression de `Échap`, à la fermeture de la bannière d'erreur, lors de l'événement `pagehide` ou à la fermeture de l'onglet de rédaction.
- **Selon le fournisseur que vous avez explicitement choisi dans les paramètres** :
  1. **Google Gemini API (Recommandé & Par défaut)** : L'audio est envoyé directement à l'API officielle de Google (`generativelanguage.googleapis.com`) avec votre propre clé API (mode SMART 1 passe natif). **Retouche vocale sur sélection (`sourceText`)** : uniquement lorsque vous sélectionnez volontairement du texte dans votre courriel avant de lancer la dictée avec Gemini, ce texte sélectionné (plafonné à 30 KiB en Live et 64 KiB en REST, sans jamais envoyer le reste du mail ni votre signature) est transmis à l'API Google Gemini puis purgé immédiatement de la RAM comme l'audio. En mode REST, la clé transite dans l'en-tête HTTP `x-goog-api-key` ; en mode WebSocket Live (`wss://`), elle est transmise dans le paramètre de requête `?key=` conformément au contrat officiel de l'API Gemini `v1beta` (sur connexion chiffrée TLS).
  2. **Mistral AI (Voxtral 3 — Haute Fidélité)** : L'audio est transmis directement à l'API officielle de Mistral (`api.mistral.ai`) en 1 passe REST avec votre clé API personnelle strictement isolée (`mistralApiKey`).
  3. **Modèle 100 % Local (Whisper local)** : L'intégralité du traitement vocal s'effectue en 1 passe à 100 % sur votre propre machine (`http://localhost` / `http://127.0.0.1`). Aucune donnée ne quitte votre ordinateur. Un nettoyage LLM local complémentaire n'est déclenché que s'il est explicitement configuré.

### 3. Stockage Local (`storage`) & Modèle BYOK
Vos préférences (fournisseur actif, vocabulaire personnalisé Gemini, URLs et clés d'API personnelles) sont enregistrées exclusivement en local dans le stockage interne de votre profil Thunderbird via `browser.storage.local` (stockage local non chiffré au sein du profil système de l'utilisateur, selon le modèle BYOK — *Bring Your Own Key*). Aucune clé d'API n'est jamais transmise à MTF Karukera ni partagée entre deux fournisseurs distincts. Lorsque le fournisseur Google Gemini est actif et que vous déclenchez une dictée, votre liste de vocabulaire personnalisé (jusqu'à 1 000 termes) est transmise uniquement à l'API Google Gemini (`generativelanguage.googleapis.com`) avec votre enregistrement pour améliorer la reconnaissance des noms propres et sigles.

### 4. Déclaration de Collecte & Justification des Permissions
- **`data_collection_permissions.required: ["personalCommunications"]`** : Déclaration requise par Mozilla/ATN car, lorsqu'un fournisseur Cloud BYOK (Google Gemini ou Mistral AI) est sélectionné et que l'utilisateur lance manuellement une dictée, l'audio dicté (ainsi que le vocabulaire personnalisé Gemini optionnel) est transmis directement à l'API officielle du fournisseur choisi pour être transcrit. MTF Karukera ne collecte, ne reçoit ni ne stocke aucune donnée.
- **`compose` & `scripting`** : Nécessaires uniquement pour injecter la capsule vocale et insérer le texte transcrit à la position exacte de votre curseur dans la fenêtre de rédaction du courriel actif.
- **`storage`** : Permet de sauvegarder localement vos préférences et la configuration de votre moteur IA (clés BYOK incluses).
- **`menus`** : Permet d'accéder rapidement aux paramètres via un clic droit sur l'icône de l'extension.
- **`clipboardWrite`** : Permet de copier en 1 clic le nom de la préférence Thunderbird (`media.navigator.permission.disabled`) ou la commande d'installation native `.deb` Linux lors de l'assistant de configuration microphone.
- **Permissions d'hôtes obligatoires (`host_permissions`)** : Uniquement `https://generativelanguage.googleapis.com/*` et `https://api.mistral.ai/*`, pour contacter directement les API Cloud sélectionnées par l'utilisateur. Les domaines tiers non utilisés (tels qu'OpenAI ou Groq) sont strictement exclus.
- **Permissions d'hôtes optionnelles (`optional_host_permissions`)** : Restreintes à `http://localhost/*` et `http://127.0.0.1/*` (suppression du wildcard `*://*/*`), demandées uniquement à la demande lorsque l'utilisateur configure ou teste le mode 100 % Local.

---

## 🇬🇧 English Version

### 1. Core Principle: Zero Data Collection
**Magic Voice Scriber** is built with strict *Privacy by Design* principles:
- **No intermediate servers**: Developed by **MTF Karukera**, this extension runs 100% locally inside your Thunderbird client. We do not operate any backend servers and never collect, store, or intercept your voice recordings, emails, or API keys.
- **No telemetry or tracking**: No analytics, tracking scripts, or telemetry tools are included.

### 2. Voice and Text Processing
When you manually trigger voice dictation (via the compose toolbar button or the `Alt+Shift+S` shortcut / `⌃⇧S` on macOS):
- Captured microphone audio is held in volatile memory (RAM) during recording and immediately discarded upon successful transcription or cancellation (`Escape`). **Sole resilience exception**: if a network or server error occurs, the last recording is temporarily retained in RAM strictly to enable the "Retry" action; it is purged as soon as a retry succeeds, when pressing `Escape`, when closing the error banner, on `pagehide`, or when the compose tab is closed.
- **Depending on the provider you explicitly configured in the settings**:
  1. **Google Gemini API (Recommended & Default)**: Audio is sent directly to Google's official API (`generativelanguage.googleapis.com`) using your own API key (native 1-pass SMART mode). **Voice editing on selection (`sourceText`)**: strictly when you manually select text inside your email before triggering dictation with Gemini, that selected text (capped at 30 KiB in Live and 64 KiB in REST, never the rest of the email or your signature) is transmitted to Google's Gemini API and immediately purged from RAM alongside the audio. REST requests transmit the key in the `x-goog-api-key` HTTP header; Live WebSocket (`wss://`) sessions pass it via the `?key=` query parameter as required by Google's Gemini `v1beta` protocol (over encrypted TLS).
  2. **Mistral AI (Voxtral 3 — High Fidelity)**: Audio is sent directly to Mistral's official API (`api.mistral.ai`) via 1-pass REST using your own strictly isolated personal API key (`mistralApiKey`).
  3. **100% Local Model (Local Whisper)**: All speech-to-text processing runs in 1 pass 100% offline on your own computer (`http://localhost` / `http://127.0.0.1`). Zero data ever leaves your device. Optional local LLM cleanup runs only if explicitly configured.

### 3. Local Storage (`storage`) & BYOK Model
Your preferences (active provider, Gemini custom vocabulary, endpoints, and personal API keys) are stored exclusively on your device within your Thunderbird profile using `browser.storage.local` (plaintext local profile storage under the BYOK — *Bring Your Own Key* — model). No API key is ever sent to MTF Karukera or shared across different providers. When Google Gemini is active and you trigger dictation, your custom vocabulary list (up to 1,000 terms) is transmitted solely to Google's official Gemini API (`generativelanguage.googleapis.com`) alongside your audio to improve recognition of proper nouns and domain terminology.

### 4. Data Collection Declaration & Permissions Justification
- **`data_collection_permissions.required: ["personalCommunications"]`**: Declared for Mozilla/ATN transparency because, when a Cloud BYOK provider (Google Gemini or Mistral AI) is selected and the user manually triggers dictation, dictated audio (plus optional Gemini custom vocabulary) is transmitted directly to the selected provider's official API for transcription. MTF Karukera never collects, receives, or stores any data.
- **`compose` & `scripting`**: Required solely to display the floating pill and insert the cleaned transcript at the exact cursor position in the active email composition window.
- **`storage`**: Used to locally save your preferences and AI provider settings (including BYOK API keys).
- **`menus`**: Provides quick access to the extension settings via right-click on the toolbar button.
- **`clipboardWrite`**: Enables one-click copying of the Thunderbird preference name (`media.navigator.permission.disabled`) or Linux `.deb` APT command during microphone onboarding.
- **Required Host Permissions (`host_permissions`)**: Strictly `https://generativelanguage.googleapis.com/*` and `https://api.mistral.ai/*` to communicate directly with the user-selected Cloud APIs. Unused third-party hosts (such as OpenAI or Groq) are strictly excluded.
- **Optional Host Permissions (`optional_host_permissions`)**: Restricted to `http://localhost/*` and `http://127.0.0.1/*` (wildcard `*://*/*` removed), requested only on demand when configuring or testing the 100% Local mode.
