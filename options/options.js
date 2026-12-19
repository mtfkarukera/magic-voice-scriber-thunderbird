/**
 * Magic Voice Scriber — Logique Métier de la Page de Paramètres (Options)
 * ═══════════════════════════════════════════════════════════════════════
 *
 * Responsabilités :
 *   1. Appliquer l'internationalisation native sur tous les nœuds déclaratifs (6 langues)
 *   2. Charger et sauvegarder les préférences dans browser.storage.local
 *   3. Gérer le trio de moteurs 1-passe (Google Gemini, Mistral AI Voxtral 3, Whisper Local)
 *   4. Vérifier et demander en 1 clic les permissions d'hôtes WebExtension
 *   5. Tester en direct la connexion au moteur sélectionné
 *
 * Auteur : MTF Karukera
 */

"use strict";

const DEBUG = false;
const api = globalThis.browser || globalThis.messenger;

/**
 * Récupère une chaîne traduite depuis _locales/<lang>/messages.json.
 * @param {string} cle - Identifiant de la clé i18n
 * @returns {string}
 */
function t(cle) {
  try {
    if (api && api.i18n && typeof api.i18n.getMessage === "function") {
      const msg = api.i18n.getMessage(cle);
      if (msg) return msg;
    }
  } catch {
    /* Ignorer */
  }
  return "";
}

/**
 * Parcourt le DOM et applique les traductions sur tous les attributs data-i18n*.
 */
function appliquerI18n() {
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const cle = el.getAttribute("data-i18n");
    const msg = t(cle);
    if (msg) el.textContent = msg;
  });

  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    const cle = el.getAttribute("data-i18n-placeholder");
    const msg = t(cle);
    if (msg) el.setAttribute("placeholder", msg);
  });

  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    const cle = el.getAttribute("data-i18n-title");
    const msg = t(cle);
    if (msg) el.setAttribute("title", msg);
  });

  document.querySelectorAll("[data-i18n-aria-label]").forEach((el) => {
    const cle = el.getAttribute("data-i18n-aria-label");
    const msg = t(cle);
    if (msg) el.setAttribute("aria-label", msg);
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  if (api && api.i18n && typeof api.i18n.getUILanguage === "function") {
    const langUi = api.i18n.getUILanguage();
    document.documentElement.lang = (typeof langUi === "string" && langUi.split(/[-_]/)[0]) || "en";
  }
  appliquerI18n();

  // ── Références DOM ─────────────────────────────────────────────────────────
  const form = document.getElementById("form-options");
  const selectProvider = document.getElementById("select-provider");
  const providerBadge = document.getElementById("provider-badge");
  const helpProvider = document.getElementById("help-provider");

  // Section 1A : Gemini
  const sectionGemini = document.getElementById("section-gemini");
  const inputGeminiKey = document.getElementById("gemini-api-key");
  const btnToggleGeminiKey = document.getElementById("btn-toggle-gemini-key");
  const selectGeminiModel = document.getElementById("gemini-model");
  const textareaGeminiVocab = document.getElementById("gemini-custom-vocabulary");
  const vocabCounter = document.getElementById("gemini-vocab-counter");
  const vocabWarning = document.getElementById("gemini-vocab-warning");

  // Section 1B : Mistral AI
  const sectionMistral = document.getElementById("section-mistral");
  const inputMistralKey = document.getElementById("mistral-api-key");
  const selectMistralModel = document.getElementById("mistral-model");
  const btnToggleMistralKey = document.getElementById("btn-toggle-mistral-key");

  // Section 1C : Modèle Local
  const sectionLocal = document.getElementById("section-local");
  const inputLocalSttUrl = document.getElementById("local-stt-url");
  const inputLocalSttModel = document.getElementById("local-stt-model");

  // Section 2 : Ergonomie & Affichage
  const switchCaretGem = document.getElementById("caret-gem-enabled");

  // Bannière Permission & Statut
  const permissionBanner = document.getElementById("permission-warning-banner");
  const permissionDomainCode = document.getElementById("permission-domain-code");
  const btnGrantPermission = document.getElementById("btn-grant-permission");
  const statusContainer = document.getElementById("status-container");
  const statusIcon = document.getElementById("status-icon");
  const statusText = document.getElementById("status-text");
  const btnTest = document.getElementById("btn-test");

  // ── Valeurs par défaut & Préréglages ───────────────────────────────────────
  const DEFAUTS = {
    provider: "gemini",
    geminiApiKey: "",
    geminiModel: "gemini-transcribe-live-1",
    geminiCustomVocabulary: [],
    mistralApiKey: "",
    mistralModel: "voxtral-small-transcribe-3-0",
    localSttUrl: "http://localhost:8000",
    localSttModel: "whisper-1",
    caretGemEnabled: false,
    voiceModePolicy: "remember",
    defaultVoiceMode: "natural",
    lastVoiceMode: "natural"
  };

  /**
   * Affiche un message dans la bannière de statut.
   * Bascule automatiquement vers role="alert" / aria-live="assertive" en cas d'erreur.
   * @param {'loading'|'success'|'error'} type
   * @param {string} message
   */
  function afficherStatut(type, message) {
    if (!statusContainer || !statusIcon || !statusText) return;
    statusContainer.className = `mvs-status-banner mvs-status-${type}`;
    statusContainer.setAttribute("role", type === "error" ? "alert" : "status");
    statusContainer.setAttribute("aria-live", type === "error" ? "assertive" : "polite");
    statusContainer.classList.remove("mvs-hidden");

    if (type === "loading") statusIcon.textContent = "⏳";
    else if (type === "success") statusIcon.textContent = "✓";
    else statusIcon.textContent = "⚠";

    statusText.textContent = message;
  }

  /**
   * Compte les termes uniques non vides saisis avant troncature à 1 000.
   * @param {string} texte
   * @returns {number}
   */
  function compterTermesUniquesVocabulaire(texte) {
    if (typeof texte !== "string" || !texte.trim()) return 0;
    const vus = new Set();
    for (const element of texte.split(/[\r\n,;]+/)) {
      const terme = element.trim();
      if (terme) vus.add(terme.toLowerCase());
    }
    return vus.size;
  }

  /**
   * Met à jour le compteur et l'alerte de plafond du vocabulaire personnalisé Gemini.
   */
  function actualiserCompteurVocabulaire() {
    if (!textareaGeminiVocab || !vocabCounter) return;
    const max = (globalThis.MVSProviders && globalThis.MVSProviders.MAX_TERMES_VOCABULAIRE_GEMINI) || 1000;
    const nbUniques = compterTermesUniquesVocabulaire(textareaGeminiVocab.value);
    const depassement = nbUniques > max;

    vocabCounter.textContent = `${nbUniques} / ${max}`;
    vocabCounter.classList.toggle("is-limit", depassement);
    if (vocabWarning) {
      vocabWarning.classList.toggle("mvs-hidden", !depassement);
    }
  }

  /**
   * Collecte la configuration actuelle saisie dans le formulaire.
   * @returns {typeof DEFAUTS}
   */
  function lireConfigFormulaire() {
    return {
      provider: selectProvider.value,
      geminiApiKey: inputGeminiKey.value.trim(),
      geminiModel: globalThis.MVSProviders && typeof globalThis.MVSProviders.normaliserModeleGemini === "function"
        ? globalThis.MVSProviders.normaliserModeleGemini(selectGeminiModel.value, "gemini-transcribe-live-1")
        : selectGeminiModel.value,
      geminiCustomVocabulary: globalThis.MVSProviders && typeof globalThis.MVSProviders.normaliserVocabulaireGemini === "function"
        ? globalThis.MVSProviders.normaliserVocabulaireGemini(textareaGeminiVocab ? textareaGeminiVocab.value : "")
        : [],
      mistralApiKey: inputMistralKey ? inputMistralKey.value.trim() : "",
      mistralModel: selectMistralModel
        ? (globalThis.MVSProviders ? globalThis.MVSProviders.normaliserModeleMistral(selectMistralModel.value) : selectMistralModel.value)
        : "voxtral-small-transcribe-3-0",
      localSttUrl: inputLocalSttUrl.value.trim() || "http://localhost:8000",
      localSttModel: inputLocalSttModel.value.trim() || "whisper-1",
      caretGemEnabled: switchCaretGem ? switchCaretGem.checked : false
    };
  }

  /**
   * Met à jour les panneaux visibles selon le fournisseur sélectionné.
   */
  function actualiserVisibiliteFournisseur() {
    const provider = selectProvider.value;

    sectionGemini.classList.add("mvs-hidden");
    if (sectionMistral) sectionMistral.classList.add("mvs-hidden");
    sectionLocal.classList.add("mvs-hidden");

    if (provider === "gemini") {
      sectionGemini.classList.remove("mvs-hidden");
      providerBadge.textContent = t("badgeDefault");
      helpProvider.textContent = t("helpProviderGemini");
    } else if (provider === "mistral") {
      if (sectionMistral) sectionMistral.classList.remove("mvs-hidden");
      providerBadge.textContent = "Mistral AI";
      helpProvider.textContent = t("helpProviderMistral") || "Mistral AI (Voxtral)";
    } else if (provider === "local") {
      sectionLocal.classList.remove("mvs-hidden");
      providerBadge.textContent = "Localhost";
      helpProvider.textContent = t("helpProviderLocal");
    }

    verifierPermissionOrigine();
  }

  /**
   * Vérifie si la permission réseau d'hôte est déjà accordée pour l'URL configurée.
   */
  async function verifierPermissionOrigine() {
    if (!globalThis.MVSProviders) return;
    const config = lireConfigFormulaire();
    const origines = globalThis.MVSProviders.obtenirPatternsOrigines
      ? globalThis.MVSProviders.obtenirPatternsOrigines(config.provider, config)
      : [globalThis.MVSProviders.obtenirPatternOrigine(config.provider, config)];
    const originesValides = (Array.isArray(origines) ? origines : []).filter(Boolean);
    if (originesValides.length === 0) {
      permissionBanner.classList.add("mvs-hidden");
      return;
    }

    try {
      if (api && api.permissions && api.permissions.contains) {
        const accorde = await api.permissions.contains({ origins: originesValides });
        if (!accorde) {
          permissionDomainCode.textContent = originesValides.join(", ");
          permissionBanner.classList.remove("mvs-hidden");
          return;
        }
        permissionBanner.classList.add("mvs-hidden");
        return;
      }
    } catch (err) {
      if (DEBUG) console.warn("[MagicVoiceScriber] Erreur permissions.contains :", err);
    }
    // Comportement fail-closed : afficher la bannière si le contrôle échoue ou est indisponible
    permissionDomainCode.textContent = originesValides.join(", ");
    permissionBanner.classList.remove("mvs-hidden");
  }

  /**
   * Configure un bouton Afficher / Masquer pour un champ de clé API.
   * @param {HTMLButtonElement} bouton
   * @param {HTMLInputElement} champ
   */
  function lierBoutonVisibiliteCle(bouton, champ) {
    if (!bouton || !champ) return;
    bouton.setAttribute("aria-pressed", "false");
    bouton.addEventListener("click", () => {
      const estMasque = champ.type === "password";
      champ.type = estMasque ? "text" : "password";
      bouton.setAttribute("aria-pressed", estMasque ? "true" : "false");
    });
  }

  lierBoutonVisibiliteCle(btnToggleGeminiKey, inputGeminiKey);
  lierBoutonVisibiliteCle(btnToggleMistralKey, inputMistralKey);

  // ── Chargement initial depuis browser.storage.local ────────────────────────
  try {
    const stocke = await api.storage.local.get(Object.keys(DEFAUTS));
    const cfg = { ...DEFAUTS, ...stocke };

    selectProvider.value = cfg.provider;
    inputGeminiKey.value = cfg.geminiApiKey || "";
    selectGeminiModel.value = globalThis.MVSProviders && typeof globalThis.MVSProviders.normaliserModeleGemini === "function"
      ? globalThis.MVSProviders.normaliserModeleGemini(cfg.geminiModel, "gemini-transcribe-live-1")
      : (cfg.geminiModel || "gemini-transcribe-live-1");
    if (textareaGeminiVocab) {
      textareaGeminiVocab.value = Array.isArray(cfg.geminiCustomVocabulary)
        ? cfg.geminiCustomVocabulary.join("\n")
        : "";
      actualiserCompteurVocabulaire();
    }

    if (inputMistralKey) inputMistralKey.value = cfg.mistralApiKey || "";
    if (selectMistralModel) {
      const modeleNormalise = globalThis.MVSProviders
        ? globalThis.MVSProviders.normaliserModeleMistral(cfg.mistralModel)
        : (cfg.mistralModel || "voxtral-small-transcribe-3-0");
      selectMistralModel.value = modeleNormalise;
    }

    inputLocalSttUrl.value = cfg.localSttUrl;
    inputLocalSttModel.value = cfg.localSttModel;

    if (typeof cfg.caretGemEnabled === "boolean" && switchCaretGem) {
      switchCaretGem.checked = cfg.caretGemEnabled;
    }
  } catch (err) {
    if (DEBUG) console.warn("[MagicVoiceScriber] Erreur lecture options :", err);
  }

  actualiserVisibiliteFournisseur();

  // ── Événements de Changement de Fournisseur ──────────────────────────────
  selectProvider.addEventListener("change", actualiserVisibiliteFournisseur);
  inputLocalSttUrl.addEventListener("input", verifierPermissionOrigine);
  if (textareaGeminiVocab) {
    textareaGeminiVocab.addEventListener("input", actualiserCompteurVocabulaire);
  }

  // ── Autorisation Réseau 1-Clic ─────────────────────────────────────────────
  if (btnGrantPermission) {
    btnGrantPermission.addEventListener("click", async () => {
      const config = lireConfigFormulaire();
      const origines = (globalThis.MVSProviders.obtenirPatternsOrigines
        ? globalThis.MVSProviders.obtenirPatternsOrigines(config.provider, config)
        : [globalThis.MVSProviders.obtenirPatternOrigine(config.provider, config)]).filter(Boolean);
      let accorde = false;
      try {
        if (origines.length > 0 && api.permissions && api.permissions.request) {
          accorde = Boolean(await api.permissions.request({ origins: origines }));
        }
      } catch (err) {
        if (DEBUG) console.warn("[MagicVoiceScriber] Erreur permissions.request :", err);
        accorde = false;
      }
      if (accorde) {
        permissionBanner.classList.add("mvs-hidden");
      } else {
        afficherStatut("error", t("statusPermissionDenied"));
      }
    });
  }

  // ── Test de Connexion en Direct ────────────────────────────────────────────
  if (btnTest) {
    btnTest.addEventListener("click", async () => {
      const config = lireConfigFormulaire();
      const origines = (globalThis.MVSProviders.obtenirPatternsOrigines
        ? globalThis.MVSProviders.obtenirPatternsOrigines(config.provider, config)
        : [globalThis.MVSProviders.obtenirPatternOrigine(config.provider, config)]).filter(Boolean);

      if (origines.length > 0 && api.permissions && api.permissions.request) {
        let accorde = false;
        try {
          accorde = Boolean(await api.permissions.request({ origins: origines }));
        } catch (err) {
          if (DEBUG) console.warn("[MagicVoiceScriber] Erreur permissions.request (test) :", err);
          accorde = false;
        }
        await verifierPermissionOrigine();
        if (!accorde) {
          afficherStatut("error", t("statusPermissionDenied"));
          return;
        }
      }

      afficherStatut("loading", t("statusTesting"));

      try {
        const res = await api.runtime.sendMessage({
          action: "testProvider",
          config
        });

        if (res && res.success) {
          afficherStatut("success", t("statusTestSuccess"));
        } else {
          const code = (res && (res.message || res.error)) || "SERVICE_UNAVAILABLE";
          const detail = code === "UNAUTHORIZED" ? t("errorUnauthorized") : code;
          afficherStatut("error", `${t("statusTestFailed")} ${detail}`);
        }
      } catch {
        afficherStatut("error", `${t("statusTestFailed")} ${t("errorNetwork")}`);
      }
    });
  }

  // ── Lancement du Wizard d'onboarding & diagnostic ──────────────────────────
  const btnOpenSetup = document.getElementById("btn-open-setup");
  if (btnOpenSetup) {
    btnOpenSetup.addEventListener("click", () => {
      if (api && api.runtime && typeof api.runtime.sendMessage === "function") {
        api.runtime.sendMessage({ action: "openSetup" }).catch((err) => {
          if (DEBUG) console.warn("[MagicVoiceScriber] Erreur ouverture assistant :", err);
        });
      } else {
        const urlSetup = api.runtime.getURL("setup/setup.html");
        window.open(urlSetup, "_blank", "noopener,noreferrer");
      }
    });
  }

  // ── Sauvegarde des Paramètres ──────────────────────────────────────────────
  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const config = lireConfigFormulaire();
      const origines = (globalThis.MVSProviders.obtenirPatternsOrigines
        ? globalThis.MVSProviders.obtenirPatternsOrigines(config.provider, config)
        : [globalThis.MVSProviders.obtenirPatternOrigine(config.provider, config)]).filter(Boolean);

      let permissionAccordee = true;
      if (origines.length > 0 && api.permissions && api.permissions.request) {
        try {
          permissionAccordee = Boolean(await api.permissions.request({ origins: origines }));
        } catch (err) {
          if (DEBUG) console.warn("[MagicVoiceScriber] Erreur permissions.request (sauvegarde) :", err);
          permissionAccordee = false;
        }
        await verifierPermissionOrigine();
      }

      try {
        await api.storage.local.set(config);
        if (textareaGeminiVocab) {
          textareaGeminiVocab.value = config.geminiCustomVocabulary.join("\n");
          actualiserCompteurVocabulaire();
        }
        // Ne jamais afficher statusSaved si la permission d'hôte a été refusée
        if (permissionAccordee) {
          afficherStatut("success", t("statusSaved"));
        } else {
          afficherStatut("error", t("statusPermissionDenied"));
        }
      } catch {
        afficherStatut("error", t("errorServiceUnavailable"));
      }
    });
  }
});
