/**
 * Magic Voice Scriber — Script d'Arrière-Plan (Event Page Manifest V3)
 * ════════════════════════════════════════════════════════════════════
 *
 * Point d'entrée privilégié 100 % WebExtension Pure (compatible ATN & Thunderbird Release 153+).
 *
 * Responsabilités :
 *   1. Enregistrer automatiquement compose-injected.js (bouton flottant permanent près du curseur)
 *   2. Gérer le bouton de barre d'outils (compose_action), le menu contextuel et le raccourci Mac/PC
 *   3. Capturer le microphone en contexte d'extension (moz-extension://), réveiller l'AudioContext
 *      et calculer en temps réel l'amplitude des 5 barres d'ondes vocales (RMS + FFT)
 *   4. Piloter le streaming WebSocket temps réel (gemini-transcribe-live-1 v1beta) avec affichage
 *      des mots au fil de la voix, ainsi que les appels REST (Gemini, OpenAI/Mistral/Groq, Local)
 *
 * Auteur : MTF Karukera
 */

"use strict";

const DEBUG = false;
const api = globalThis.browser || globalThis.messenger;

// ═══════════════════════════════════════════════════════════════════════════
// 1. CONFIGURATION PAR DÉFAUT (storage.local)
// ═══════════════════════════════════════════════════════════════════════════

const CONFIG_DEFAUT = {
  // Fournisseur actif par défaut : Google Gemini
  provider: "gemini",

  // 1. Paramètres Google Gemini (gemini-transcribe-live-1 par défaut)
  geminiApiKey: "",
  geminiModel: "gemini-transcribe-live-1",
  geminiCustomVocabulary: [],

  // 2. Paramètres Mistral AI (Voxtral 3 — Haute fidélité)
  mistralApiKey: "",
  mistralModel: "voxtral-small-transcribe-3-0",

  // 2 bis. Paramètres Tiers Cloud compatibles (conservation rétro-compatible sans preset Mistral résiduel)
  openaiPreset: "openai",
  sttBaseUrl: "https://api.openai.com",
  sttApiKey: "",
  sttModel: "whisper-1",
  llmBaseUrl: "https://api.openai.com",
  llmApiKey: "",
  llmModel: "gpt-4o-mini",

  // 3. Paramètres Modèle 100 % Local (STT 1-passe par défaut ; LLM optionnel si localLlmUrl renseigné)
  localSttUrl: "http://localhost:8000",
  localSttModel: "whisper-1",
  localLlmPreset: "ollama",
  localLlmUrl: "",
  localLlmModel: "llama3.2",
  localApiKey: "",

  // 4. Préférences Ergonomie & Affichage (Goutte Vocale au repos sous le curseur)
  caretGemEnabled: false,

  // 5. Préférences du Sélecteur de Mode de Voix (pour OpenAI/Tiers et Local)
  voiceModePolicy: "remember", // "remember" | "default"
  defaultVoiceMode: "natural", // "natural" | "pro" | "bullets"
  lastVoiceMode: "natural"     // "natural" | "pro" | "bullets"
};

const MODES_VOIX_VALIDES = new Set(["natural", "pro", "bullets"]);

const CODES_ERREURS_CONNUS = new Set([
  "BUSY",
  "NO_AUDIO",
  "EMPTY_RECORDING",
  "SESSION_LOST",
  "MIC_DENIED",
  "MIC_PREF_REQUIRED",
  "UNAUTHORIZED",
  "RATE_LIMITED",
  "TIMEOUT",
  "NETWORK",
  "SERVICE_UNAVAILABLE",
  "INVALID_PAYLOAD",
  "PERMISSION_REQUIRED",
  "SELECTION_TOO_LONG"
]);

// Seuil local minimal d'activité vocale (RMS ~ -44 dBFS sur au moins 2 trames)
const SEUIL_RMS_PAROLE = 0.006;
const MIN_TRAMES_VOIX = 2;

/**
 * Charge la configuration complète depuis browser.storage.local en fusionnant avec CONFIG_DEFAUT.
 * @returns {Promise<typeof CONFIG_DEFAUT>}
 */
async function chargerConfiguration() {
  try {
    const stocke = await api.storage.local.get(Object.keys(CONFIG_DEFAUT));
    return { ...CONFIG_DEFAUT, ...stocke };
  } catch {
    return { ...CONFIG_DEFAUT };
  }
}

/**
 * Détermine le mode de voix initial à activer lors de l'ouverture de la capsule.
 * @param {typeof CONFIG_DEFAUT} config
 * @returns {string} 'natural', 'pro' ou 'bullets'
 */
function determinerModeVoixActif(config) {
  if (config.voiceModePolicy === "default") {
    return MODES_VOIX_VALIDES.has(config.defaultVoiceMode) ? config.defaultVoiceMode : "natural";
  }
  return MODES_VOIX_VALIDES.has(config.lastVoiceMode) ? config.lastVoiceMode : "natural";
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. ENREGISTREMENT DU SCRIPT DANS L'ÉDITEUR COMPOSE & RACCOURCIS
// ═══════════════════════════════════════════════════════════════════════════

(async function initialiserExtension() {
  const definitionCompose = {
    id: "magic-voice-scriber-compose-v1",
    js: ["compose/compose-injected.js"]
  };

  try {
    if (api && api.scripting && api.scripting.compose) {
      // Éviter le unregister/register à chaque réveil de l'Event Page MV3 (M-25)
      let dejaEnregistre = false;
      if (typeof api.scripting.compose.getRegisteredScripts === "function") {
        try {
          const existants = await api.scripting.compose.getRegisteredScripts({
            ids: [definitionCompose.id]
          });
          dejaEnregistre = Array.isArray(existants) && existants.some((s) => s && s.id === definitionCompose.id);
        } catch {
          dejaEnregistre = false;
        }
      }
      if (!dejaEnregistre) {
        await api.scripting.compose.registerScripts([definitionCompose]);
      }
    }
  } catch (err) {
    if (DEBUG) console.warn("[MagicVoiceScriber] Note registerScripts compose :", err);
  }
})();

/**
 * Envoie l'action "toggleVoicePill" à l'onglet de rédaction spécifié, avec injection
 * dynamique de secours si la fenêtre de rédaction était déjà ouverte avant l'installation.
 * @param {number} tabId - Identifiant de l'onglet de rédaction Thunderbird
 */
async function envoyerToggleVoicePill(tabId) {
  if (!tabId) return;
  try {
    await api.tabs.sendMessage(tabId, { action: "toggleVoicePill" });
  } catch {
    try {
      await api.scripting.executeScript({
        target: { tabId },
        files: ["compose/compose-injected.js"]
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      await api.tabs.sendMessage(tabId, { action: "toggleVoicePill" });
    } catch (errSecours) {
      if (DEBUG) console.error("[MagicVoiceScriber] Échec injection compose :", errSecours);
    }
  }
}

// ── Clic sur le bouton "Dicter" dans la barre d'action de rédaction ──────────
if (api && api.composeAction && api.composeAction.onClicked) {
  api.composeAction.onClicked.addListener((tab) => {
    if (tab && tab.id) {
      envoyerToggleVoicePill(tab.id);
    }
  });
}

// ── Raccourci clavier global (Alt+Maj+S sur PC / ⌃⇧S sur Mac) ───────────────
if (api && api.commands && api.commands.onCommand) {
  api.commands.onCommand.addListener(async (commande) => {
    if (commande !== "toggle-voice-scriber" && commande !== "_execute_compose_action") {
      return;
    }
    try {
      const onglets = await api.tabs.query({ active: true, currentWindow: true });
      if (onglets && onglets[0] && onglets[0].id) {
        await envoyerToggleVoicePill(onglets[0].id);
      }
    } catch (err) {
      if (DEBUG) console.warn("[MagicVoiceScriber] Erreur raccourci clavier :", err);
    }
  });
}

// ── Menu contextuel clic-droit sur le bouton de rédaction ────────────────────
if (api && api.menus) {
  api.menus.onClicked.addListener((info) => {
    if (info.menuItemId === "open-options-compose") {
      api.runtime.openOptionsPage().catch(() => {});
    }
  });

  (async function initialiserMenuContextuel() {
    try {
      if (typeof api.menus.removeAll === "function") {
        await api.menus.removeAll();
      } else if (typeof api.menus.remove === "function") {
        await api.menus.remove("open-options-compose").catch(() => {});
      }
    } catch {
      /* Ignorer si aucun menu existant */
    }

    let titreMenu = "Magic Voice Scriber";
    try {
      if (api.i18n && api.i18n.getMessage) {
        titreMenu = api.i18n.getMessage("menuOptionsTitle") || titreMenu;
      }
    } catch {
      /* Ignorer */
    }

    try {
      await api.menus.create({
        id: "open-options-compose",
        title: titreMenu,
        contexts: ["compose_action"]
      });
    } catch (err) {
      if (DEBUG) console.warn("[MagicVoiceScriber] Note création menu contextuel :", err);
    }
  })();
}

// Nettoyage immédiat des ressources audio et de la sauvegarde si l'onglet est fermé (M-12)
if (api && api.tabs && api.tabs.onRemoved) {
  api.tabs.onRemoved.addListener((tabId) => {
    if (sessionAudio.active && sessionAudio.tabId === tabId) {
      if (DEBUG) console.log("[MagicVoiceScriber] Onglet fermé, libération de la session :", tabId);
      libererSessionAudio();
    } else if (sessionAudio.tabId === tabId) {
      libererSessionAudio();
    }
    purgerSauvegardeAudio(tabId);
  });
}

/**
 * Compare deux numéros de version pointés (ex. "1.4.3" et "1.5.0").
 * Retourne true uniquement si versionA est strictement inférieure à versionB.
 * @param {string} versionA
 * @param {string} versionB
 * @returns {boolean}
 */
function estVersionStrictementInferieure(versionA, versionB) {
  if (typeof versionA !== "string" || typeof versionB !== "string") return false;
  const aTrim = versionA.trim();
  const bTrim = versionB.trim();
  if (!aTrim || !bTrim) return false;

  const segA = aTrim.split(".").map((n) => parseInt(n, 10) || 0);
  const segB = bTrim.split(".").map((n) => parseInt(n, 10) || 0);
  const longueurMax = Math.max(segA.length, segB.length);

  for (let i = 0; i < longueurMax; i++) {
    const valA = segA[i] || 0;
    const valB = segB[i] || 0;
    if (valA < valB) return true;
    if (valA > valB) return false;
  }
  return false;
}

// ── Ouverture automatique du Wizard d'onboarding au premier démarrage ───────
if (api && api.runtime && api.runtime.onInstalled) {
  api.runtime.onInstalled.addListener(async (details) => {
    if (details && details.reason === "install") {
      try {
        const urlSetup = api.runtime.getURL("setup/setup.html");
        await api.tabs.create({ url: urlSetup });
      } catch (err) {
        if (DEBUG) console.warn("[MagicVoiceScriber] Note onInstalled setup tab :", err);
      }
    } else if (details && details.reason === "update") {
      try {
        if (!estVersionStrictementInferieure(details.previousVersion, "1.5.0")) {
          return;
        }
        const infoPlateforme = api.runtime.getPlatformInfo
          ? await api.runtime.getPlatformInfo()
          : null;
        if (!infoPlateforme || infoPlateforme.os !== "mac") {
          return;
        }
        const etatNotice = await api.storage.local.get(["macShortcutNoticeShownOnce"]);
        if (etatNotice && etatNotice.macShortcutNoticeShownOnce) {
          return;
        }
        let raccourciPersonnalise = false;
        if (api.commands && typeof api.commands.getAll === "function") {
          try {
            const commandes = await api.commands.getAll();
            const cmd = Array.isArray(commandes)
              ? commandes.find((c) => c && c.name === "toggle-voice-scriber")
              : null;
            if (
              cmd &&
              typeof cmd.shortcut === "string" &&
              cmd.shortcut.trim() !== "" &&
              !/^MacCtrl\+Shift\+S$/i.test(cmd.shortcut.trim())
            ) {
              raccourciPersonnalise = true;
            }
          } catch {
            // Si getAll échoue, conserver l'affichage ponctuel par défaut
          }
        }
        if (raccourciPersonnalise) {
          await api.storage.local.set({
            macShortcutNoticeShownOnce: true,
            macShortcutNoticePending: false
          });
          return;
        }
        await api.storage.local.set({
          macShortcutNoticePending: true,
          macShortcutNoticeShownOnce: true
        });
      } catch (err) {
        if (DEBUG) console.warn("[MagicVoiceScriber] Note onInstalled update notice :", err);
      }
    }
  });
}


// ═══════════════════════════════════════════════════════════════════════════
// 3. MOTEUR DE CAPTURE AUDIO, ONDES VOCALES & STREAMING GEMINI LIVE
// ═══════════════════════════════════════════════════════════════════════════

let demarrageSessionEnCours = false;
let compteurSessionId = 0;

let sessionSauvegardeAudio = {
  dernierBlob: null,
  dernierMimeType: "audio/webm",
  dernierVoiceMode: "natural",
  sourceText: "",
  tabId: null
};

/**
 * Purge immédiatement la sauvegarde temporaire audio en RAM (entièrement ou pour un onglet donné).
 * @param {number | null} [tabIdOptionnel=null]
 */
function purgerSauvegardeAudio(tabIdOptionnel = null) {
  if (
    tabIdOptionnel !== null &&
    sessionSauvegardeAudio.tabId !== null &&
    sessionSauvegardeAudio.tabId !== tabIdOptionnel
  ) {
    return;
  }
  sessionSauvegardeAudio.dernierBlob = null;
  sessionSauvegardeAudio.dernierMimeType = "audio/webm";
  sessionSauvegardeAudio.dernierVoiceMode = "natural";
  sessionSauvegardeAudio.sourceText = "";
  sessionSauvegardeAudio.tabId = null;
}

let sessionAudio = {
  active: false,
  sessionId: 0,
  etat: "IDLE", // "IDLE" | "RECORDING" | "PAUSED" | "STOPPING"
  tabId: null,
  configSnapshot: null,
  sourceText: "",
  estModeRetouche: false,
  detecteurRmsActif: false,
  rmsMaxSession: 0,
  tramesVoixDetectees: 0,
  aDetecteParole: false,
  fluxMedia: null,
  mediaRecorder: null,
  tranchesAudio: [],
  mimeType: "audio/webm",
  contexteAudio: null,
  noeudSource: null,
  analyseur: null,
  donneesFreq: null,
  donneesTemps: null,
  intervalleOndes: null,
  socketLive: null,
  wsPret: false,
  wsDegraded: false,
  processeurPcm: null,
  gainMuet: null,
  texteValideLive: "",
  texteInterimLive: "",
  dernierTexteInterimValide: "",
  resolveurFinLive: null,
  activiteDemarree: false,
  tamponPcmAvantPret: []
};

/**
 * Sélectionne le meilleur format audio supporté par MediaRecorder dans Gecko.
 * @returns {string}
 */
function choisirMimeTypeSupporte() {
  const candidats = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/mp4"
  ];
  if (typeof MediaRecorder !== "undefined" && typeof MediaRecorder.isTypeSupported === "function") {
    for (const type of candidats) {
      if (MediaRecorder.isTypeSupported(type)) return type;
    }
  }
  return "";
}

/**
 * Convertit un tampon Float32Array en PCM 16-bit Little-Endian Base64 à 16 kHz pour Gemini Live.
 * @param {Float32Array} echantillons
 * @param {number} tauxSource
 * @returns {string}
 */
function encoderPcm16kBase64(echantillons, tauxSource) {
  const tauxCible = 16000;
  const ratio = tauxSource / tauxCible;
  const longueurSortie = Math.max(1, Math.floor(echantillons.length / ratio));
  const bufferPcm = new ArrayBuffer(longueurSortie * 2);
  const vue = new DataView(bufferPcm);

  for (let i = 0; i < longueurSortie; i++) {
    const idxSource = Math.min(echantillons.length - 1, Math.floor(i * ratio));
    const s = Math.max(-1, Math.min(1, echantillons[idxSource]));
    const int16 = s < 0 ? s * 0x8000 : s * 0x7fff;
    vue.setInt16(i * 2, int16, true);
  }

  const octets = new Uint8Array(bufferPcm);
  // Encodage par tranches Uint8Array pour éviter la concaténation octet par octet (M-25)
  const morceaux = [];
  const tailleTranche = 4096;
  for (let i = 0; i < octets.length; i += tailleTranche) {
    morceaux.push(String.fromCharCode.apply(null, octets.subarray(i, i + tailleTranche)));
  }
  return btoa(morceaux.join(""));
}

/**
 * Convertit un Blob audio en chaîne Base64 pure.
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
function blobVersBase64(blob) {
  return new Promise((resolve, reject) => {
    const lecteur = new FileReader();
    lecteur.onloadend = () => {
      if (typeof lecteur.result === "string") {
        const base64 = lecteur.result.includes(",")
          ? lecteur.result.split(",")[1]
          : lecteur.result;
        resolve(base64);
      } else {
        reject(new Error("NO_AUDIO"));
      }
    };
    lecteur.onerror = () => reject(new Error("NO_AUDIO"));
    lecteur.readAsDataURL(blob);
  });
}

/**
 * Calcule les hauteurs normalisées (0.18 à 1.0) des 5 barres verticales blanches du bouton rouge
 * en combinant l'énergie vocale temporelle (RMS) et la répartition fréquentielle (FFT).
 * @returns {number[]} Tableau de 5 valeurs entre 0.18 et 1.0
 */
function calculerCinqBarresVocales() {
  if (!sessionAudio.analyseur || !sessionAudio.donneesFreq || sessionAudio.etat !== "RECORDING") {
    return [0.22, 0.35, 0.5, 0.35, 0.22];
  }

  // Réveil proactif de l'AudioContext s'il était suspendu en arrière-plan
  if (sessionAudio.contexteAudio && sessionAudio.contexteAudio.state === "suspended") {
    sessionAudio.contexteAudio.resume().catch(() => {});
  }

  sessionAudio.analyseur.getByteFrequencyData(sessionAudio.donneesFreq);
  const donnees = sessionAudio.donneesFreq;

  // 1. Calcul RMS temporel (garantit une réaction vive même à voix douce)
  let energieRms = 0;
  if (sessionAudio.donneesTemps) {
    sessionAudio.analyseur.getByteTimeDomainData(sessionAudio.donneesTemps);
    const temps = sessionAudio.donneesTemps;
    let sommeCarres = 0;
    for (let i = 0; i < temps.length; i++) {
      const ecart = (temps[i] - 128) / 128;
      sommeCarres += ecart * ecart;
    }
    const rms = Math.sqrt(sommeCarres / temps.length);
    enregistrerNiveauVocal(rms);
    energieRms = Math.min(1, rms * 6.8);
  }

  // 2. Découpage du spectre vocal en 5 bandes expressives
  const plages = [
    [1, 4],
    [4, 9],
    [9, 18],
    [18, 32],
    [32, 52]
  ];

  // Profil symétrique naturel (les barres centrales sont plus élancées)
  const profilSymetrique = [0.65, 0.9, 1.15, 0.9, 0.65];
  const coefficientsFreq = [2.2, 3.0, 3.6, 3.0, 2.2];

  return plages.map(([debut, fin], idx) => {
    let somme = 0;
    const limite = Math.min(fin, donnees.length);
    const nb = Math.max(1, limite - debut);
    for (let i = debut; i < limite; i++) {
      somme += donnees[i];
    }
    const moyenneFreq = somme / (nb * 255);
    const composanteFreq = moyenneFreq * coefficientsFreq[idx];
    const composanteRms = energieRms * profilSymetrique[idx];
    const valeur = 0.18 + Math.max(composanteFreq, composanteRms);
    return Number(Math.min(1, Math.max(0.18, valeur)).toFixed(2));
  });
}

/**
 * Concatène proprement deux segments de transcription avec gestion de l'espace séparatrice.
 * @param {string} base
 * @param {string} ajout
 * @returns {string}
 */
function assemblerSegmentsLive(base, ajout) {
  const b = (base || "").trim();
  const a = (ajout || "").trim();
  if (!b) return a;
  if (!a) return b;
  if (/^[,.;:!?]/.test(a)) {
    return `${b}${a}`;
  }
  return `${b} ${a}`;
}

/**
 * Met à jour le détecteur local d'activité vocale (Noise Gate RMS) de la session active.
 * @param {number} rms - Amplitude quadratique moyenne normalisée (0 à 1)
 */
function enregistrerNiveauVocal(rms) {
  if (!Number.isFinite(rms) || rms <= 0) return;
  if (rms > sessionAudio.rmsMaxSession) {
    sessionAudio.rmsMaxSession = rms;
  }
  if (rms >= SEUIL_RMS_PAROLE) {
    sessionAudio.tramesVoixDetectees += 1;
    if (sessionAudio.tramesVoixDetectees >= MIN_TRAMES_VOIX) {
      sessionAudio.aDetecteParole = true;
    }
  }
}

/**
 * Diffuse en temps réel la transcription en cours vers l'éditeur de rédaction.
 */
function diffuserTexteLiveVersEditeur() {
  if (!sessionAudio.tabId || sessionAudio.estModeRetouche) return;
  const texteComplet = assemblerSegmentsLive(
    sessionAudio.texteValideLive,
    sessionAudio.texteInterimLive
  );
  api.tabs
    .sendMessage(sessionAudio.tabId, {
      action: "updateLiveTranscript",
      committedText: sessionAudio.texteValideLive,
      interimText: sessionAudio.texteInterimLive,
      fullLiveText: texteComplet
    })
    .catch(() => {});
}

/**
 * Réveille un AudioContext avec un timeout borné (M-20).
 * @param {AudioContext} contexte
 * @param {number} [delaiMs=1500]
 * @returns {Promise<void>}
 */
async function reprendreContexteAudioBorne(contexte, delaiMs = 1500) {
  if (!contexte || contexte.state !== "suspended") return;
  let timer = null;
  try {
    await Promise.race([
      contexte.resume(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("TIMEOUT")), delaiMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Libère immédiatement le microphone, l'AudioContext, le timer d'ondes et le WebSocket.
 */
function libererSessionAudio() {
  // Invalider toute opération asynchrone de démarrage/arrêt liée à l'ancienne session (F-08)
  compteurSessionId += 1;
  sessionAudio.sessionId = compteurSessionId;

  if (sessionAudio.intervalleOndes) {
    clearInterval(sessionAudio.intervalleOndes);
    sessionAudio.intervalleOndes = null;
  }

  if (sessionAudio.processeurPcm) {
    try {
      sessionAudio.processeurPcm.onaudioprocess = null;
      sessionAudio.processeurPcm.disconnect();
    } catch {
      /* Ignorer */
    }
    sessionAudio.processeurPcm = null;
  }

  if (sessionAudio.gainMuet) {
    try {
      sessionAudio.gainMuet.disconnect();
    } catch {
      /* Ignorer */
    }
    sessionAudio.gainMuet = null;
  }

  if (sessionAudio.noeudSource) {
    try {
      sessionAudio.noeudSource.disconnect();
    } catch {
      /* Ignorer */
    }
    sessionAudio.noeudSource = null;
  }

  if (sessionAudio.socketLive) {
    const ws = sessionAudio.socketLive;
    sessionAudio.socketLive = null;
    try {
      ws.close();
    } catch {
      /* Ignorer */
    }
  }
  sessionAudio.wsPret = false;
  sessionAudio.wsDegraded = false;
  sessionAudio.activiteDemarree = false;
  sessionAudio.tamponPcmAvantPret = [];

  if (typeof sessionAudio.resolveurFinLive === "function") {
    try {
      sessionAudio.resolveurFinLive(true);
    } catch {
      /* Ignorer */
    }
    sessionAudio.resolveurFinLive = null;
  }

  // Arrêter le MediaRecorder avant de couper les pistes audio (m-11)
  if (sessionAudio.mediaRecorder) {
    try {
      if (sessionAudio.mediaRecorder.state !== "inactive") {
        sessionAudio.mediaRecorder.stop();
      }
    } catch {
      /* Ignorer */
    }
    sessionAudio.mediaRecorder = null;
  }

  if (sessionAudio.fluxMedia) {
    sessionAudio.fluxMedia.getTracks().forEach((piste) => {
      try {
        piste.stop();
      } catch {
        /* Ignorer */
      }
    });
    sessionAudio.fluxMedia = null;
  }

  if (sessionAudio.contexteAudio && sessionAudio.contexteAudio.state !== "closed") {
    sessionAudio.contexteAudio.close().catch(() => {});
    sessionAudio.contexteAudio = null;
  }

  // Purge intégrale de la mémoire vive audio et des textes
  sessionAudio.tranchesAudio = [];
  sessionAudio.texteValideLive = "";
  sessionAudio.texteInterimLive = "";
  sessionAudio.dernierTexteInterimValide = "";
  sessionAudio.configSnapshot = null;
  sessionAudio.sourceText = "";
  sessionAudio.estModeRetouche = false;
  sessionAudio.detecteurRmsActif = false;
  sessionAudio.rmsMaxSession = 0;
  sessionAudio.tramesVoixDetectees = 0;
  sessionAudio.aDetecteParole = false;
  sessionAudio.tabId = null;
  sessionAudio.analyseur = null;
  sessionAudio.donneesFreq = null;
  sessionAudio.donneesTemps = null;
  sessionAudio.active = false;
  sessionAudio.etat = "IDLE";
}

/**
 * Arrête proprement toutes les pistes d'un MediaStream.
 * @param {MediaStream | null} flux
 */
function arreterPistesFlux(flux) {
  if (!flux) return;
  flux.getTracks().forEach((piste) => {
    try {
      piste.stop();
    } catch {
      /* Ignorer */
    }
  });
}

/**
 * Démarre une nouvelle session d'enregistrement microphone pour l'onglet de rédaction.
 * @param {number} tabId
 * @param {string} [sourceTextBrut=""] - Sélection optionnelle à retoucher (Google Gemini uniquement)
 * @returns {Promise<Object>}
 */
async function demarrerSessionAudio(tabId, sourceTextBrut = "") {
  if (demarrageSessionEnCours) {
    return { success: false, error: "BUSY" };
  }
  demarrageSessionEnCours = true;

  try {
    libererSessionAudio();
    // Capturer un identifiant unique pour cette tentative afin d'éviter toute fuite si annulée (F-08)
    const idSession = ++compteurSessionId;
    sessionAudio.sessionId = idSession;

    const config = await chargerConfiguration();
    if (idSession !== compteurSessionId) {
      return { success: false, error: "SESSION_LOST" };
    }

    if (!globalThis.MVSProviders.estConfigure(config)) {
      return {
        success: false,
        error: "NOT_CONFIGURED",
        activeVoiceMode: determinerModeVoixActif(config),
        provider: config.provider
      };
    }

    // Validation optionnelle du texte sélectionné (retouche vocale Gemini uniquement)
    let sourceTextValide = "";
    const estGemini = config.provider === "gemini";
    const estGeminiLiveModele =
      estGemini &&
      globalThis.MVSProviders.normaliserModeleGemini(config.geminiModel, "gemini-transcribe-live-1") === "gemini-transcribe-live-1";

    if (estGemini && typeof sourceTextBrut === "string" && sourceTextBrut.trim().length > 0) {
      const limiteOctets = estGeminiLiveModele
        ? globalThis.MVSProviders.MAX_OCTETS_SOURCE_TEXT_LIVE
        : globalThis.MVSProviders.MAX_OCTETS_SOURCE_TEXT_REST;
      const normSource = globalThis.MVSProviders.normaliserSourceTextGemini(sourceTextBrut, limiteOctets);
      if (normSource.tropLong) {
        return {
          success: false,
          error: "SELECTION_TOO_LONG",
          provider: config.provider
        };
      }
      sourceTextValide = normSource.texte;
    }

    // Détection en 1,8 s du bug Thunderbird #2080573 (getUserMedia restant pending si media.navigator.permission.disabled = false)
    let flux;
    let idTimeoutMic = null;
    let promesseMic = null;
    try {
      promesseMic = navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });

      const promesseDelai = new Promise((_, reject) => {
        idTimeoutMic = setTimeout(() => {
          reject(new Error("MIC_PREF_REQUIRED"));
        }, 1800);
      });

      flux = await Promise.race([promesseMic, promesseDelai]);
      if (idTimeoutMic) clearTimeout(idTimeoutMic);
    } catch (err) {
      if (idTimeoutMic) clearTimeout(idTimeoutMic);
      // Garde-fou B2 : si le flux micro arrive en retard après le timeout, couper immédiatement ses pistes
      if (promesseMic) {
        promesseMic
          .then((fluxTardif) => {
            arreterPistesFlux(fluxTardif);
          })
          .catch(() => {});
      }
      if (DEBUG) console.error("[MagicVoiceScriber] Erreur getUserMedia :", err);
      if (err && err.message === "MIC_PREF_REQUIRED") {
        return {
          success: false,
          error: "MIC_PREF_REQUIRED",
          provider: config.provider
        };
      }
      return {
        success: false,
        error: "MIC_DENIED",
        provider: config.provider
      };
    }

    if (idSession !== compteurSessionId) {
      arreterPistesFlux(flux);
      return { success: false, error: "SESSION_LOST" };
    }

    // Figer la configuration active au démarrage de la session (M-21)
    const configSnapshot = { ...config };
    sessionAudio.fluxMedia = flux;
    sessionAudio.tabId = tabId;
    sessionAudio.configSnapshot = configSnapshot;
    sessionAudio.sourceText = sourceTextValide;
    sessionAudio.estModeRetouche = Boolean(sourceTextValide);
    sessionAudio.detecteurRmsActif = false;
    sessionAudio.rmsMaxSession = 0;
    sessionAudio.tramesVoixDetectees = 0;
    sessionAudio.aDetecteParole = false;
    sessionAudio.tranchesAudio = [];
    sessionAudio.texteValideLive = "";
    sessionAudio.texteInterimLive = "";
    sessionAudio.dernierTexteInterimValide = "";
    sessionAudio.resolveurFinLive = null;
    sessionAudio.wsPret = false;
    sessionAudio.wsDegraded = false;
    sessionAudio.activiteDemarree = false;
    sessionAudio.tamponPcmAvantPret = [];

    // Initialisation et réveil borné de l'AudioContext pour les 5 barres d'ondes blanches
    try {
      const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        sessionAudio.contexteAudio = ctx;
        if (ctx.state === "suspended") {
          await reprendreContexteAudioBorne(ctx, 1500);
        }

        if (idSession !== compteurSessionId) {
          libererSessionAudio();
          return { success: false, error: "SESSION_LOST" };
        }

        const source = ctx.createMediaStreamSource(flux);
        sessionAudio.noeudSource = source;
        sessionAudio.analyseur = ctx.createAnalyser();
        sessionAudio.analyseur.fftSize = 128;
        sessionAudio.analyseur.smoothingTimeConstant = 0.65;
        source.connect(sessionAudio.analyseur);
        sessionAudio.donneesFreq = new Uint8Array(sessionAudio.analyseur.frequencyBinCount);
        sessionAudio.donneesTemps = new Uint8Array(sessionAudio.analyseur.fftSize);
        sessionAudio.detecteurRmsActif = true;

        // Si le moteur est Gemini avec gemini-transcribe-live-1, ouvrir le flux WebSocket v1beta
        const estGeminiLive =
          configSnapshot.provider === "gemini" &&
          globalThis.MVSProviders.normaliserModeleGemini(configSnapshot.geminiModel, "gemini-transcribe-live-1") === "gemini-transcribe-live-1" &&
          Boolean(configSnapshot.geminiApiKey && configSnapshot.geminiApiKey.trim());

        if (estGeminiLive) {
          initialiserWebSocketLive(configSnapshot, source, idSession, sourceTextValide);
        }
      }
    } catch (err) {
      if (DEBUG) console.warn("[MagicVoiceScriber] Analyseur audio non disponible :", err);
      if (idSession !== compteurSessionId) {
        libererSessionAudio();
        return { success: false, error: "SESSION_LOST" };
      }
    }

    // Démarrage du MediaRecorder avec rollback complet en cas d'exception (F-08)
    const mime = choisirMimeTypeSupporte();
    sessionAudio.mimeType = mime || "audio/webm";
    try {
      let recorder;
      try {
        recorder = mime
          ? new MediaRecorder(flux, { mimeType: mime })
          : new MediaRecorder(flux);
      } catch {
        recorder = new MediaRecorder(flux);
      }
      sessionAudio.mediaRecorder = recorder;

      recorder.addEventListener("dataavailable", (e) => {
        if (sessionAudio.sessionId !== idSession) return;
        if (e.data && e.data.size > 0) {
          sessionAudio.tranchesAudio.push(e.data);
        }
      });

      recorder.start(200);
    } catch (errRecorder) {
      if (DEBUG) console.error("[MagicVoiceScriber] Échec démarrage MediaRecorder :", errRecorder);
      libererSessionAudio();
      return {
        success: false,
        error: "SERVICE_UNAVAILABLE",
        provider: configSnapshot.provider
      };
    }

    sessionAudio.active = true;
    sessionAudio.etat = "RECORDING";

    // Envoi périodique (50 ms = 20 FPS) des 5 hauteurs de barres au bouton flottant
    if (tabId) {
      sessionAudio.intervalleOndes = setInterval(() => {
        if (!sessionAudio.active || sessionAudio.etat !== "RECORDING" || sessionAudio.sessionId !== idSession) return;
        const bars = calculerCinqBarresVocales();
        api.tabs
          .sendMessage(tabId, {
            action: "updateVoiceBars",
            bars
          })
          .catch(() => {});
      }, 50);
    }

    return {
      success: true,
      state: "RECORDING",
      activeVoiceMode: determinerModeVoixActif(configSnapshot),
      provider: configSnapshot.provider,
      geminiModel: configSnapshot.geminiModel,
      editMode: Boolean(sourceTextValide)
    };
  } finally {
    demarrageSessionEnCours = false;
  }
}

/**
 * Initialise la session WebSocket temps réel Gemini Transcribe Live 1 (v1beta).
 * @param {typeof CONFIG_DEFAUT} config
 * @param {MediaStreamAudioSourceNode} sourceNode
 * @param {number} idSession
 * @param {string} [sourceText=""] - Texte source optionnel pour la retouche vocale (Option C)
 */
function initialiserWebSocketLive(config, sourceNode, idSession, sourceText = "") {
  try {
    const wsUrl = globalThis.MVSProviders.obtenirUrlWebSocketGeminiLive(config.geminiApiKey);
    const setupMsg = globalThis.MVSProviders.construireSetupGeminiLive({
      customVocabulary: config.geminiCustomVocabulary,
      sourceText
    });

    const ws = new WebSocket(wsUrl);
    sessionAudio.socketLive = ws;

    ws.addEventListener("open", () => {
      if (sessionAudio.sessionId !== idSession || sessionAudio.socketLive !== ws) return;
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(setupMsg));
        // Note : On ne débloque plus arbitrairement après 180 ms ; wsPret attend la confirmation setupComplete du serveur.
      }
    });

    ws.addEventListener("error", (errEvent) => {
      if (sessionAudio.sessionId !== idSession || sessionAudio.socketLive !== ws) return;
      if (DEBUG) console.warn("[MagicVoiceScriber] Erreur WebSocket Live :", errEvent);
      sessionAudio.wsPret = false;
      // Marquer la session comme dégradée pour forcer la bascule REST sur blobFinal (F-08)
      sessionAudio.wsDegraded = true;
      if (typeof sessionAudio.resolveurFinLive === "function") {
        try {
          sessionAudio.resolveurFinLive(true);
        } catch {}
      }
    });

    ws.addEventListener("close", (closeEvent) => {
      if (sessionAudio.sessionId !== idSession || sessionAudio.socketLive !== ws) return;
      if (DEBUG) {
        console.info(
          `[MagicVoiceScriber] Fermeture WebSocket Live (code: ${closeEvent.code}, raison: ${closeEvent.reason})`
        );
      }
      sessionAudio.wsPret = false;
      // Toute coupure avant l'arrêt volontaire (y compris pendant PAUSED) force le repli REST (F-08)
      if (sessionAudio.etat === "RECORDING" || sessionAudio.etat === "PAUSED") {
        sessionAudio.wsDegraded = true;
      }
      if (typeof sessionAudio.resolveurFinLive === "function") {
        try {
          sessionAudio.resolveurFinLive(true);
        } catch {}
      }
    });

    ws.addEventListener("message", async (event) => {
      try {
        const brut = event.data instanceof Blob ? await event.data.text() : String(event.data);
        if (sessionAudio.sessionId !== idSession || sessionAudio.socketLive !== ws) return;
        const msg = JSON.parse(brut);
        if (!msg) return;

        if (msg.setupComplete !== undefined) {
          sessionAudio.wsPret = true;
          // Dès confirmation du setup par Gemini Live, émettre activityStart (Manual VAD)
          // puis flusher les trames audio PCM accumulées pendant le handshake
          if (
            sessionAudio.socketLive &&
            sessionAudio.socketLive.readyState === WebSocket.OPEN &&
            !sessionAudio.activiteDemarree
          ) {
            try {
              sessionAudio.socketLive.send(
                JSON.stringify({
                  realtimeInput: {
                    activityStart: {}
                  }
                })
              );
              sessionAudio.activiteDemarree = true;
            } catch {}
          }
          if (
            Array.isArray(sessionAudio.tamponPcmAvantPret) &&
            sessionAudio.tamponPcmAvantPret.length > 0
          ) {
            for (const payloadPcm of sessionAudio.tamponPcmAvantPret) {
              if (
                sessionAudio.socketLive &&
                sessionAudio.socketLive.readyState === WebSocket.OPEN
              ) {
                try {
                  sessionAudio.socketLive.send(payloadPcm);
                } catch {}
              }
            }
            sessionAudio.tamponPcmAvantPret = [];
          }
        }

        if (msg.serverContent) {
          const sc = msg.serverContent;
          let modifie = false;
          let aRecuSegmentValide = false;

          // 1. Mots provisoires en temps réel pendant que l'utilisateur parle
          if (
            sc.interimInputTranscription &&
            typeof sc.interimInputTranscription.text === "string"
          ) {
            if (!sessionAudio.detecteurRmsActif || sessionAudio.aDetecteParole) {
              const rawInterim = sc.interimInputTranscription.text;
              sessionAudio.texteInterimLive = rawInterim;
              if (rawInterim && rawInterim.trim()) {
                sessionAudio.dernierTexteInterimValide = rawInterim.trim();
              }
              modifie = true;
            }
          }

          // 2. Segment validé et nettoyé par le mode SMART de Gemini Transcribe Live 1
          // En mode SMART, inputTranscription renvoie l'intégralité cumulative du tour : remplacer strictement
          // le buffer au lieu de concaténer (contrat officiel Live API). Ne jamais ingérer sc.modelTurn.
          if (sc.inputTranscription && typeof sc.inputTranscription.text === "string") {
            const segmentPropre = sc.inputTranscription.text.trim();
            if (!sessionAudio.detecteurRmsActif || sessionAudio.aDetecteParole) {
              const estRefus =
                globalThis.MVSProviders?.estRefusConversationnelSansSource &&
                globalThis.MVSProviders.estRefusConversationnelSansSource(segmentPropre, sessionAudio.estModeRetouche);
              if (estRefus) {
                sessionAudio.texteValideLive = "";
                sessionAudio.texteInterimLive = "";
                sessionAudio.dernierTexteInterimValide = "";
              } else {
                sessionAudio.texteValideLive = segmentPropre;
                sessionAudio.texteInterimLive = "";
                if (segmentPropre) {
                  modifie = true;
                  aRecuSegmentValide = true;
                }
              }
            }
          }

          if (modifie && !sessionAudio.estModeRetouche) {
            diffuserTexteLiveVersEditeur();
          }

          // Déblocage réactif si le tour est complètement terminé par Gemini (B1)
          if (sc.generationComplete === true || sc.turnComplete === true) {
            if (typeof sessionAudio.resolveurFinLive === "function") {
              sessionAudio.resolveurFinLive(true);
            }
          } else if (aRecuSegmentValide) {
            // Relance le timer de silence (1200 ms) sans fermer prématurément pour préserver la mise en forme finale
            if (typeof sessionAudio.resolveurFinLive === "function") {
              sessionAudio.resolveurFinLive(false);
            }
          }
        }
      } catch {
        /* Ignorer les trames non JSON */
      }
    });

    const proc = sessionAudio.contexteAudio.createScriptProcessor(4096, 1, 1);
    sessionAudio.processeurPcm = proc;
    sourceNode.connect(proc);

    // Évite tout retour sonore dans les écouteurs/haut-parleurs tout en maintenant onaudioprocess actif sous Gecko
    const gainMuet = sessionAudio.contexteAudio.createGain();
    gainMuet.gain.value = 0;
    sessionAudio.gainMuet = gainMuet;
    proc.connect(gainMuet);
    gainMuet.connect(sessionAudio.contexteAudio.destination);

    proc.onaudioprocess = (e) => {
      if (sessionAudio.sessionId !== idSession || sessionAudio.etat !== "RECORDING") return;
      if (!sessionAudio.socketLive || sessionAudio.socketLive.readyState !== WebSocket.OPEN) {
        // Socket perdue pendant l'enregistrement : forcer le repli REST à l'arrêt (F-08)
        sessionAudio.wsDegraded = true;
        return;
      }

      const entree = e.inputBuffer.getChannelData(0);
      // Mesure RMS locale sur les échantillons PCM pour filtrer les enregistrements silencieux
      let sommeCarresPcm = 0;
      for (let i = 0; i < entree.length; i++) {
        sommeCarresPcm += entree[i] * entree[i];
      }
      const rmsPcm = entree.length > 0 ? Math.sqrt(sommeCarresPcm / entree.length) : 0;
      enregistrerNiveauVocal(rmsPcm);

      const taux = sessionAudio.contexteAudio ? sessionAudio.contexteAudio.sampleRate : 48000;
      const base64Pcm = encoderPcm16kBase64(entree, taux);
      const payloadAudio = JSON.stringify({
        realtimeInput: {
          audio: {
            data: base64Pcm,
            mimeType: "audio/pcm;rate=16000"
          }
        }
      });

      // Si le handshake setup n'est pas encore complété par le serveur Gemini, tamponner
      if (!sessionAudio.wsPret) {
        if (!Array.isArray(sessionAudio.tamponPcmAvantPret)) {
          sessionAudio.tamponPcmAvantPret = [];
        }
        // Calibrer dynamiquement le tampon à ~5 secondes réelles selon le sampleRate (ex: ~59 trames à 48 kHz) (M-25)
        const dureeTrameSec = entree.length / Math.max(8000, taux);
        const maxTrames5Sec = Math.max(10, Math.ceil(5 / Math.max(0.01, dureeTrameSec)));
        if (sessionAudio.tamponPcmAvantPret.length < maxTrames5Sec) {
          sessionAudio.tamponPcmAvantPret.push(payloadAudio);
        }
        return;
      }

      // Mode Manual VAD (Push-to-Talk) : émettre activityStart au tout début de l'élocution
      if (!sessionAudio.activiteDemarree) {
        try {
          sessionAudio.socketLive.send(
            JSON.stringify({
              realtimeInput: {
                activityStart: {}
              }
            })
          );
          sessionAudio.activiteDemarree = true;
        } catch {}
      }

      // Contrat officiel Gemini Transcribe Live 1 : realtimeInput.audio
      try {
        sessionAudio.socketLive.send(payloadAudio);
      } catch {}
    };
  } catch (err) {
    if (DEBUG) console.warn("[MagicVoiceScriber] WebSocket Live non initialisé :", err);
  }
}

/**
 * Arrête l'enregistrement en cours, libère le micro et exécute/finalise la transcription IA.
 * @param {string} modeVoixDemande
 * @param {string} [texteSecoursClient=""] - Transcription visible déjà présente dans le DOM côté client
 * @returns {Promise<Object>}
 */
async function arreterEtTranscrireSession(modeVoixDemande, texteSecoursClient = "") {
  if (!sessionAudio.active || !sessionAudio.mediaRecorder) {
    libererSessionAudio();
    return { success: false, error: "SESSION_LOST" };
  }

  const idSessionArret = sessionAudio.sessionId;
  const tabIdProprietaire = sessionAudio.tabId;
  const configFigee = sessionAudio.configSnapshot ? { ...sessionAudio.configSnapshot } : null;
  const sourceTextSession = sessionAudio.sourceText || "";
  const estModeRetoucheSession = Boolean(sessionAudio.estModeRetouche);
  const paroleDetectee = !sessionAudio.detecteurRmsActif || sessionAudio.aDetecteParole;

  // Passer en état STOPPING pour cesser immédiatement d'envoyer du flux audio au WebSocket
  sessionAudio.etat = "STOPPING";

  // Garde silence locale (Noise Gate RMS) : ne pas émettre activityEnd ni solliciter Gemini sur un silence pur
  if (!paroleDetectee) {
    libererSessionAudio();
    purgerSauvegardeAudio(tabIdProprietaire);
    const configSilence = configFigee || (await chargerConfiguration());
    return {
      success: true,
      text: "",
      provider: configSilence.provider,
      wasLiveStreamed: false
    };
  }

  // Si un WebSocket Gemini Live est ouvert, signaler la fin du flux audio et attendre réactivement la finalisation
  if (sessionAudio.socketLive && sessionAudio.socketLive.readyState === WebSocket.OPEN) {
    try {
      await new Promise((resolve) => {
        let timerSecurite = null;
        let timerSilence = null;

        const nettoyerEtResoudre = () => {
          if (timerSecurite) clearTimeout(timerSecurite);
          if (timerSilence) clearTimeout(timerSilence);
          if (sessionAudio.sessionId === idSessionArret) {
            sessionAudio.resolveurFinLive = null;
          }
          resolve();
        };

        sessionAudio.resolveurFinLive = (estComplet = false) => {
          if (estComplet) {
            nettoyerEtResoudre();
          } else {
            // Relance le timer de silence (1200 ms) après chaque segment reçu pour préserver la mise en forme finale
            if (timerSilence) clearTimeout(timerSilence);
            timerSilence = setTimeout(nettoyerEtResoudre, 1200);
          }
        };

        // Délai de sécurité global maximal de 6 secondes
        timerSecurite = setTimeout(() => {
          nettoyerEtResoudre();
        }, 6000);

        try {
          // Mode Manual VAD (Push-to-Talk) : clôture explicite du tour par activityEnd
          sessionAudio.socketLive.send(
            JSON.stringify({
              realtimeInput: {
                activityEnd: {}
              }
            })
          );
        } catch {
          nettoyerEtResoudre();
        }
      });
    } catch {
      /* Ignorer */
    }
  }

  // Garde après await WS : si la session a été annulée pendant l'attente, éviter TypeError (M-20)
  const recorder = sessionAudio.mediaRecorder;
  if (!sessionAudio.active || sessionAudio.sessionId !== idSessionArret || !recorder) {
    return { success: false, error: "SESSION_LOST" };
  }

  const mime = sessionAudio.mimeType || "audio/webm";
  const wsDegraded = Boolean(sessionAudio.wsDegraded);
  let timerStopRecorder = null;

  const blobFinal = await Promise.race([
    new Promise((resolve) => {
      if (recorder.state === "inactive") {
        resolve(new Blob(sessionAudio.tranchesAudio, { type: mime }));
        return;
      }
      recorder.addEventListener(
        "stop",
        () => {
          resolve(new Blob(sessionAudio.tranchesAudio, { type: mime }));
        },
        { once: true }
      );
      try {
        // Sous Gecko/Thunderbird, forcer le flush du buffer interne vers dataavailable avant le stop
        if (typeof recorder.requestData === "function" && recorder.state === "recording") {
          recorder.requestData();
        }
        recorder.stop();
      } catch {
        resolve(new Blob(sessionAudio.tranchesAudio, { type: mime }));
      }
    }),
    new Promise((resolve) => {
      // Timeout borné sur MediaRecorder.stop pour ne jamais figer la dictée (M-20)
      timerStopRecorder = setTimeout(() => {
        resolve(new Blob(sessionAudio.tranchesAudio, { type: mime }));
      }, 2500);
    })
  ]);
  if (timerStopRecorder) clearTimeout(timerStopRecorder);

  if (!sessionAudio.active || sessionAudio.sessionId !== idSessionArret) {
    return { success: false, error: "SESSION_LOST" };
  }

  // Priorité au segment validé et nettoyé par SMART (uniquement si le flux WS n'a pas été dégradé)
  let texteLiveFinal = (sessionAudio.texteValideLive || "").trim();
  if (!texteLiveFinal && !estModeRetoucheSession) {
    const texteInterimSecours =
      sessionAudio.texteInterimLive || sessionAudio.dernierTexteInterimValide || "";
    texteLiveFinal = texteInterimSecours.trim();
  }

  if (!texteLiveFinal && !estModeRetoucheSession && typeof texteSecoursClient === "string" && texteSecoursClient.trim()) {
    texteLiveFinal = texteSecoursClient.trim();
  }

  // Filet de sécurité anti-refus conversationnel anglais sur session sans sourceText
  if (
    globalThis.MVSProviders?.estRefusConversationnelSansSource &&
    globalThis.MVSProviders.estRefusConversationnelSansSource(texteLiveFinal, estModeRetoucheSession)
  ) {
    texteLiveFinal = "";
  }

  // Sauvegarde temporaire liée au tabId propriétaire en cas d'erreur API (purgée dès succès, F-07, M-12)
  sessionSauvegardeAudio.dernierBlob = blobFinal;
  sessionSauvegardeAudio.dernierMimeType = blobFinal.type || mime;
  sessionSauvegardeAudio.dernierVoiceMode = modeVoixDemande;
  sessionSauvegardeAudio.sourceText = sourceTextSession;
  sessionSauvegardeAudio.tabId = tabIdProprietaire;

  libererSessionAudio();

  const config = configFigee || (await chargerConfiguration());
  const voiceMode = MODES_VOIX_VALIDES.has(modeVoixDemande)
    ? modeVoixDemande
    : determinerModeVoixActif(config);

  // Si Gemini Live est sain (!wsDegraded) et a déjà produit le texte en direct, retour instantané et purge RAM (F-08, M-12)
  const estModeGeminiLive =
    config.provider === "gemini" &&
    globalThis.MVSProviders.normaliserModeleGemini(config.geminiModel, "gemini-transcribe-live-1") === "gemini-transcribe-live-1";

  if (estModeGeminiLive && !wsDegraded && texteLiveFinal) {
    purgerSauvegardeAudio(tabIdProprietaire);
    return {
      success: true,
      text: texteLiveFinal,
      provider: config.provider,
      wasLiveStreamed: true
    };
  }

  if (!blobFinal || blobFinal.size < 100) {
    purgerSauvegardeAudio(tabIdProprietaire);
    return { success: false, error: "EMPTY_RECORDING" };
  }

  let audioBase64;
  try {
    audioBase64 = await blobVersBase64(blobFinal);
  } catch {
    purgerSauvegardeAudio(tabIdProprietaire);
    return { success: false, error: "EMPTY_RECORDING" };
  }

  try {
    const optionsTranscrire = sourceTextSession ? { sourceText: sourceTextSession } : {};
    const resultat = await globalThis.MVSProviders.transcrire(
      config,
      audioBase64,
      blobFinal.type || mime,
      voiceMode,
      optionsTranscrire
    );
    // Purge immédiate en cas de succès ou de silence HTTP 200 (M-12, M-19)
    purgerSauvegardeAudio(tabIdProprietaire);
    if (!resultat || !resultat.text || !resultat.text.trim()) {
      return {
        success: true,
        text: "",
        provider: config.provider,
        wasLiveStreamed: false
      };
    }
    return {
      success: true,
      text: resultat.text,
      provider: config.provider,
      wasLiveStreamed: false
    };
  } catch (erreur) {
    const code = erreur && erreur.message ? erreur.message : "SERVICE_UNAVAILABLE";
    return {
      success: false,
      error: CODES_ERREURS_CONNUS.has(code) ? code : "SERVICE_UNAVAILABLE"
    };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. GESTIONNAIRE DE MESSAGES INTERNES (Widget Flottant Compose & Options)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Vérifie si un message provient strictement d'une page interne moz-extension:// de l'extension (F-07).
 * @param {Object} expediteur
 * @returns {boolean}
 */
function estPageInterne(expediteur) {
  if (!api || !api.runtime || !api.runtime.id || typeof api.runtime.getURL !== "function") {
    return false;
  }
  return Boolean(
    expediteur &&
    expediteur.id === api.runtime.id &&
    typeof expediteur.url === "string" &&
    expediteur.url.startsWith(api.runtime.getURL(""))
  );
}

/**
 * Traite les messages internes de manière asynchrone et sécurisée.
 * @param {Object} message - Requête reçue
 * @param {Object} expediteur - Métadonnées de l'expéditeur
 * @returns {Promise<Object>} Réponse structurée
 */
async function traiterMessage(message, expediteur) {
  if (!message || typeof message.action !== "string") {
    return { success: false, error: "INVALID_PAYLOAD" };
  }

  // Validation stricte de l'expéditeur (fail-closed si runtime.id absent, m-03)
  if (!api || !api.runtime || !api.runtime.id || !expediteur || expediteur.id !== api.runtime.id) {
    return { success: false, error: "UNAUTHORIZED" };
  }

  const tabIdExpediteur = expediteur.tab && expediteur.tab.id ? expediteur.tab.id : null;

  // Contrôle de session multi-onglets (M3) : empêcher une autre fenêtre d'interférer avec une dictée en cours
  if (
    sessionAudio.active &&
    sessionAudio.tabId !== null &&
    tabIdExpediteur !== null &&
    sessionAudio.tabId !== tabIdExpediteur
  ) {
    if (message.action === "startAudioSession") {
      return { success: false, error: "BUSY" };
    }
    if (
      message.action === "pauseResumeAudioSession" ||
      message.action === "stopAndTranscribeSession" ||
      message.action === "cancelAudioSession" ||
      message.action === "keepAliveAudioSession"
    ) {
      return { success: false, error: "UNAUTHORIZED" };
    }
  }

  // ── Action 1 : Récupérer l'état et la configuration pour la capsule ────────
  if (message.action === "getConfig") {
    const config = await chargerConfiguration();
    const fournisseur = globalThis.MVSProviders.obtenirFournisseur(config.provider, config);
    const estConfigure = globalThis.MVSProviders.estConfigure(config);
    const requiredOrigins = globalThis.MVSProviders.obtenirPatternsOrigines(config.provider, config);
    const requiredOrigin = requiredOrigins[0] || "";
    const activeVoiceMode = determinerModeVoixActif(config);

    // Fail-closed sur permissions.contains (m-03, M-23)
    let hasPermission = false;
    try {
      if (requiredOrigins.length > 0 && api.permissions && api.permissions.contains) {
        hasPermission = await api.permissions.contains({ origins: requiredOrigins });
      }
    } catch {
      hasPermission = false;
    }

    return {
      success: true,
      provider: config.provider,
      geminiModel: globalThis.MVSProviders.normaliserModeleGemini(config.geminiModel, "gemini-transcribe-live-1"),
      providerLabel: fournisseur.label,
      providerNom: fournisseur.nomComplet,
      isConfigured: estConfigure,
      hasPermission: Boolean(hasPermission),
      requiredOrigin,
      requiredOrigins,
      activeVoiceMode,
      voiceModePolicy: config.voiceModePolicy
    };
  }

  // ── Action 2 : Sauvegarder le changement de mode de voix (pages internes uniquement, F-07) ─
  if (message.action === "saveVoiceMode") {
    if (!estPageInterne(expediteur)) {
      return { success: false, error: "UNAUTHORIZED" };
    }
    const mode = message.voiceMode;
    if (!MODES_VOIX_VALIDES.has(mode)) {
      return { success: false, error: "INVALID_PAYLOAD" };
    }
    try {
      await api.storage.local.set({ lastVoiceMode: mode });
      return { success: true, voiceMode: mode };
    } catch {
      return { success: false, error: "SERVICE_UNAVAILABLE" };
    }
  }

  // ── Action 3 : Démarrer la capture audio en arrière-plan ───────────────────
  if (message.action === "startAudioSession") {
    return await demarrerSessionAudio(tabIdExpediteur, message.sourceText);
  }

  // ── Action 3bis : Maintien de l'Event Page MV3 en vie pendant la dictée ─────
  if (message.action === "keepAliveAudioSession") {
    if (sessionAudio.contexteAudio && sessionAudio.contexteAudio.state === "suspended") {
      sessionAudio.contexteAudio.resume().catch(() => {});
    }
    return {
      success: true,
      active: Boolean(sessionAudio.active),
      state: sessionAudio.etat
    };
  }

  // ── Action 4 : Mettre en pause / Reprendre la capture audio (m-09, F-08) ───
  if (message.action === "pauseResumeAudioSession") {
    if (!sessionAudio.active || !sessionAudio.mediaRecorder) {
      return { success: false, error: "NO_AUDIO" };
    }
    try {
      if (sessionAudio.etat === "RECORDING" && sessionAudio.mediaRecorder.state === "recording") {
        sessionAudio.mediaRecorder.pause();
        sessionAudio.etat = "PAUSED";
        return { success: true, state: "PAUSED" };
      }
      if (sessionAudio.etat === "PAUSED" && sessionAudio.mediaRecorder.state === "paused") {
        sessionAudio.mediaRecorder.resume();
        sessionAudio.etat = "RECORDING";
        // Si la socket Gemini Live s'est coupée pendant la pause, basculer vers le repli REST à l'arrêt (F-08)
        const cfgSnap = sessionAudio.configSnapshot;
        const estLive =
          cfgSnap &&
          cfgSnap.provider === "gemini" &&
          globalThis.MVSProviders.normaliserModeleGemini(cfgSnap.geminiModel, "gemini-transcribe-live-1") === "gemini-transcribe-live-1";
        if (estLive && (!sessionAudio.socketLive || sessionAudio.socketLive.readyState !== WebSocket.OPEN)) {
          sessionAudio.wsDegraded = true;
        }
        return { success: true, state: "RECORDING" };
      }
    } catch {
      return { success: false, error: "SERVICE_UNAVAILABLE" };
    }
    return { success: true, state: sessionAudio.etat };
  }

  // ── Action 5 : Arrêter l'enregistrement et lancer la transcription ─────────
  if (message.action === "stopAndTranscribeSession") {
    return await arreterEtTranscrireSession(message.voiceMode, message.lastKnownLiveText);
  }

  // ── Action 6 : Annuler l'enregistrement et purger la mémoire audio (M-12) ──
  if (message.action === "cancelAudioSession") {
    libererSessionAudio();
    purgerSauvegardeAudio(tabIdExpediteur);
    return { success: true };
  }

  // ── Action 6ter : Purger explicitement le dernier audio en RAM (M-12) ──────
  if (message.action === "clearLastAudio") {
    purgerSauvegardeAudio(tabIdExpediteur);
    return { success: true };
  }

  // ── Action 6bis : Réessayer la transcription (vérification tabId propriétaire, F-07) ──
  if (message.action === "retryLastTranscription") {
    if (!sessionSauvegardeAudio.dernierBlob) {
      return { success: false, error: "NO_AUDIO" };
    }
    if (sessionSauvegardeAudio.tabId === null || sessionSauvegardeAudio.tabId !== tabIdExpediteur) {
      return { success: false, error: "UNAUTHORIZED" };
    }
    const config = await chargerConfiguration();
    const voiceMode = MODES_VOIX_VALIDES.has(message.voiceMode)
      ? message.voiceMode
      : sessionSauvegardeAudio.dernierVoiceMode || determinerModeVoixActif(config);

    let audioBase64;
    try {
      audioBase64 = await blobVersBase64(sessionSauvegardeAudio.dernierBlob);
    } catch {
      purgerSauvegardeAudio(tabIdExpediteur);
      return { success: false, error: "EMPTY_RECORDING" };
    }

    try {
      const optionsRetry = sessionSauvegardeAudio.sourceText
        ? { sourceText: sessionSauvegardeAudio.sourceText }
        : {};
      const res = await globalThis.MVSProviders.transcrire(
        config,
        audioBase64,
        sessionSauvegardeAudio.dernierMimeType || "audio/webm",
        voiceMode,
        optionsRetry
      );
      purgerSauvegardeAudio(tabIdExpediteur);
      return {
        success: true,
        text: (res && typeof res.text === "string") ? res.text : "",
        provider: config.provider,
        wasLiveStreamed: false
      };
    } catch (err) {
      const code = err && err.message ? err.message : "SERVICE_UNAVAILABLE";
      return {
        success: false,
        error: CODES_ERREURS_CONNUS.has(code) ? code : "SERVICE_UNAVAILABLE"
      };
    }
  }

  // ── Action 7 : Transcrire un payload Base64 direct (rétro-compatibilité) ───
  if (message.action === "transcribeAudio") {
    if (typeof message.audioBase64 !== "string" || !message.audioBase64.trim()) {
      return { success: false, error: "NO_AUDIO" };
    }

    const config = await chargerConfiguration();
    const voiceMode = MODES_VOIX_VALIDES.has(message.voiceMode)
      ? message.voiceMode
      : determinerModeVoixActif(config);
    const mimeType = typeof message.mimeType === "string" ? message.mimeType : "audio/webm";

    try {
      const resultat = await globalThis.MVSProviders.transcrire(
        config,
        message.audioBase64,
        mimeType,
        voiceMode
      );
      return {
        success: true,
        text: (resultat && typeof resultat.text === "string") ? resultat.text : "",
        provider: config.provider
      };
    } catch (erreur) {
      const code = erreur && erreur.message ? erreur.message : "SERVICE_UNAVAILABLE";
      return {
        success: false,
        error: CODES_ERREURS_CONNUS.has(code) ? code : "SERVICE_UNAVAILABLE"
      };
    }
  }

  // ── Action 8 : Tester la connexion à un fournisseur depuis les pages internes (F-07) ─
  if (message.action === "testProvider") {
    const urlOptions = (api && api.runtime && typeof api.runtime.getURL === "function") ? api.runtime.getURL("options/") : "";
    const urlSetup = (api && api.runtime && typeof api.runtime.getURL === "function") ? api.runtime.getURL("setup/") : "";
    const expediteurValide =
      estPageInterne(expediteur) &&
      ((urlOptions && expediteur.url.startsWith(urlOptions)) || (urlSetup && expediteur.url.startsWith(urlSetup)));

    if (!expediteurValide) {
      return { success: false, error: "UNAUTHORIZED", message: "UNAUTHORIZED" };
    }
    if (!message.config || typeof message.config !== "object") {
      return { success: false, error: "INVALID_PAYLOAD", message: "INVALID_PAYLOAD" };
    }
    return await globalThis.MVSProviders.testerConnexion(message.config);
  }

  // ── Action 9 : Ouvrir la page des paramètres (libère uniquement après succès et propriétaire, F-07, m-16) ─
  if (message.action === "openOptions") {
    try {
      await api.runtime.openOptionsPage();
      if (sessionAudio.active && sessionAudio.tabId !== null && sessionAudio.tabId === tabIdExpediteur) {
        libererSessionAudio();
      }
      return { success: true };
    } catch {
      return { success: false, error: "SERVICE_UNAVAILABLE" };
    }
  }

  // ── Action 10 : Ouvrir l'assistant de configuration & diagnostic (F-07, m-16) ─
  if (message.action === "openSetup") {
    try {
      const urlSetup = api.runtime.getURL("setup/setup.html");
      await api.tabs.create({ url: urlSetup });
      if (sessionAudio.active && sessionAudio.tabId !== null && sessionAudio.tabId === tabIdExpediteur) {
        libererSessionAudio();
      }
      return { success: true };
    } catch {
      return { success: false, error: "SERVICE_UNAVAILABLE" };
    }
  }

  return { success: false, error: "INVALID_PAYLOAD" };
}

// Écouteur synchrone WebExtension MV3 (Règle 13 : retourne true de manière synchrone)
if (api && api.runtime && api.runtime.onMessage) {
  api.runtime.onMessage.addListener((message, expediteur, sendResponse) => {
    traiterMessage(message, expediteur)
      .then((reponse) => {
        sendResponse(reponse);
      })
      .catch((err) => {
        sendResponse({
          success: false,
          error: (err && CODES_ERREURS_CONNUS.has(err.message)) ? err.message : "SERVICE_UNAVAILABLE"
        });
      });
    return true;
  });
}
