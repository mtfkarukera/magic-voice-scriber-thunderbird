/**
 * Magic Voice Scriber — Bouton Flottant Permanent & Pilule à Ondes Vocales près du Curseur
 * ════════════════════════════════════════════════════════════════════════════════════════
 *
 * S'exécute directement dans l'éditeur de rédaction de Thunderbird 128+ / 157+
 * via un Shadow DOM isolé (attaché à document.documentElement pour ne jamais
 * polluer le corps HTML du courriel envoyé).
 *
 * Caractéristiques :
 *   1. Bouton d'enregistrement rond flottant EN PERMANENCE à 10 px à droite du curseur (IDLE_FLOATING)
 *   2. Déploiement sur place en 1 clic vers la pilule complète (5 barres blanches animées, chrono, pause)
 *   3. Affichage des mots EN DIRECT au fur et à mesure de la parole (gemini-transcribe-live-1)
 *   4. Sélecteur de Mode à 3 états (🎙️ / 👔 / 📋) réservé aux moteurs OpenAI/Tiers & Local (masqué pour Gemini SMART)
 *   5. Zéro perte de curseur (mousedown -> e.preventDefault()) et aide 1-clic pour la préférence micro Thunderbird
 *
 * Auteur : MTF Karukera
 */

"use strict";

const DEBUG = false;

(function initialiserWidgetFlottantMVS() {
  // Garde d'idempotence : éviter toute double initialisation dans le même éditeur
  if (window.__MVS_CARET_WIDGET_LOADED__) {
    return;
  }
  window.__MVS_CARET_WIDGET_LOADED__ = true;

  const api = globalThis.browser || globalThis.messenger;
  const DUREE_OPTIMALE_MAX_SEC = 300; // 5 minutes par segment optimal
  const DELAI_ANTIREBOND_BASCULE_MS = 500; // Anti-rebond entre commands.onCommand et keydown local

  // ── État interne du widget flottant ───────────────────────────────────────
  // "IDLE_FLOATING" | "ONBOARDING" | "MIC_PREF_GUIDE" | "RECORDING" | "PAUSED" | "THINKING" | "DONE" | "ERROR"
  let etatCourant = "IDLE_FLOATING";
  let caretGemEnabled = false;
  let shortcutKey = "S";
  let noticeRaccourciMacVisible = false;
  let horodatageDerniereBascule = 0;
  let fournisseurActif = "gemini";
  let modeVoixActif = "natural";
  let secondesEcoulees = 0;
  let idIntervalleChrono = null;
  let idBoucleAnimation = null;
  let phaseOnde = 0;
  let ciblesBarres = [0.22, 0.35, 0.5, 0.35, 0.22];
  let hauteursBarres = [0.22, 0.35, 0.5, 0.35, 0.22];
  let dernierRangeCurseur = null;
  let elementCibleActif = null;
  let timestampDerniereFrappeTexte = 0;
  let demarrageEnCours = false;
  let pauseEnCours = false;
  let timerRepli = null;
  let timerA11yPolite = null;
  let timerA11yAlerte = null;
  let timerCopiePref = null;

  // Éléments de transcription en direct dans le corps du mail (gemini-transcribe-live-1)
  let conteneurTexteLiveEl = null;
  let spanValideLiveEl = null;
  let spanInterimLiveEl = null;
  let prefixeEspaceLive = "";
  // Retouche vocale sur sélection (Option C : sourceText Google Gemini uniquement)
  let rangeSelectionRetouche = null;
  let estModeRetoucheActif = false;

  // Références DOM à l'intérieur du Shadow Root
  let hoteShadow = null;
  let racineShadow = null;
  let conteneurFlottant = null;
  let zoneStatutA11y = null;
  let zoneAlerteA11y = null;
  let vueCapsule = null;
  let vueOnboarding = null;
  let txtOnboardingEl = null;
  let btnActionOnboardingEl = null;
  let btnOndeRouge = null;
  let barresBlanchesEls = [];
  let timerEl = null;
  let statutCourtEl = null;
  let btnPause = null;
  let btnAnnuler = null;
  let vueNoticeRaccourciMac = null;
  let btnAcquitterNoticeMacEl = null;

  /**
   * Annule tout repli différé en attente (M-21).
   */
  function annulerTimerRepli() {
    if (timerRepli) {
      clearTimeout(timerRepli);
      timerRepli = null;
    }
  }

  /**
   * Planifie un repli annulable vers le bouton de veille (M-21).
   * @param {number} delaiMs
   */
  function planifierRepli(delaiMs) {
    annulerTimerRepli();
    timerRepli = setTimeout(() => {
      timerRepli = null;
      replierVersBoutonVeille();
    }, delaiMs);
  }

  /**
   * Vocalise un message d'état accessible pour les lecteurs d'écran (M-09, m-15).
   * Route les erreurs vers zoneAlerteA11y (role="alert") et les statuts vers zoneStatutA11y (polite).
   * @param {string} message
   * @param {boolean} [estErreur=false]
   */
  function annoncerA11y(message, estErreur = false) {
    if (!message) return;
    if (estErreur) {
      if (!zoneAlerteA11y) return;
      if (timerA11yAlerte) {
        clearTimeout(timerA11yAlerte);
        timerA11yAlerte = null;
      }
      zoneAlerteA11y.textContent = "";
      timerA11yAlerte = setTimeout(() => {
        timerA11yAlerte = null;
        if (zoneAlerteA11y) zoneAlerteA11y.textContent = message;
      }, 50);
      return;
    }
    if (!zoneStatutA11y) return;
    if (timerA11yPolite) {
      clearTimeout(timerA11yPolite);
      timerA11yPolite = null;
    }
    zoneStatutA11y.textContent = "";
    timerA11yPolite = setTimeout(() => {
      timerA11yPolite = null;
      if (zoneStatutA11y) zoneStatutA11y.textContent = message;
    }, 50);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 1. INTERNATIONALISATION (i18n — Zéro texte codé en dur)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Récupère une chaîne traduite depuis _locales/<lang>/messages.json.
   * @param {string} cle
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
   * Formate un nombre de secondes en MM:SS.
   * @param {number} sec
   * @returns {string}
   */
  function formaterDuree(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. GESTION DU CURSEUR (CARET) & POSITIONNEMENT PERMANENT À 10 PX
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Sauvegarde la position actuelle du curseur dans l'éditeur de courriel.
   */
  function sauvegarderPositionCurseur() {
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        const conteneur = range.commonAncestorContainer;
        if (document.body && conteneur && conteneur.isConnected && document.body.contains(conteneur)) {
          dernierRangeCurseur = range.cloneRange();
          elementCibleActif = conteneur.nodeType === Node.ELEMENT_NODE ? conteneur : conteneur.parentElement;
        }
      }
    } catch {
      /* Ignorer */
    }
  }

  /**
   * Restaure le focus et la position exacte du curseur dans l'éditeur de courriel.
   */
  function restaurerPositionCurseur() {
    try {
      const editeur =
        (elementCibleActif && elementCibleActif.isConnected && document.body && document.body.contains(elementCibleActif)
          ? (document.querySelector("body[contenteditable='true']") || document.body)
          : (document.querySelector("body[contenteditable='true']") || document.body));
      if (editeur && typeof editeur.focus === "function") {
        editeur.focus({ preventScroll: true });
      }
      const sel = window.getSelection();
      if (!sel) return;

      if (
        sel.rangeCount > 0 &&
        document.body &&
        sel.anchorNode &&
        sel.anchorNode.isConnected &&
        document.body.contains(sel.anchorNode)
      ) {
        sauvegarderPositionCurseur();
        return;
      }

      // Vérifier la connexion DOM du range sauvegardé avant restauration (M-12)
      if (
        dernierRangeCurseur &&
        dernierRangeCurseur.commonAncestorContainer &&
        dernierRangeCurseur.commonAncestorContainer.isConnected
      ) {
        sel.removeAllRanges();
        sel.addRange(dernierRangeCurseur);
      } else if (editeur) {
        dernierRangeCurseur = null;
        elementCibleActif = editeur;
        const range = document.createRange();
        range.selectNodeContents(editeur);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        dernierRangeCurseur = range.cloneRange();
      }
    } catch {
      /* Ignorer */
    }
  }

  /**
   * Calcule le rectangle exact (en coordonnées viewport) du curseur de texte actif
   * (ou de la fin du texte en cours de dictée live).
   * @returns {{ right: number, top: number, bottom: number, height: number }}
   */
  function obtenirRectangleCurseur() {
    const defaut = { left: 24, right: 24, top: 20, bottom: 40, height: 20 };
    try {
      // Si un flux live est en cours d'écriture, on se cale juste après le span live
      if (
        conteneurTexteLiveEl &&
        conteneurTexteLiveEl.isConnected &&
        document.body &&
        document.body.contains(conteneurTexteLiveEl)
      ) {
        const rectsLive = conteneurTexteLiveEl.getClientRects();
        if (rectsLive && rectsLive.length > 0) {
          const dernier = rectsLive[rectsLive.length - 1];
          if (dernier.width > 0 || dernier.height > 0) {
            return {
              left: dernier.left,
              right: dernier.right,
              top: dernier.top,
              bottom: dernier.bottom,
              height: dernier.height || 18
            };
          }
        }
      }

      const sel = window.getSelection();
      let range = null;
      if (sel && sel.rangeCount > 0) {
        range = sel.getRangeAt(0);
      } else if (
        dernierRangeCurseur &&
        dernierRangeCurseur.commonAncestorContainer &&
        dernierRangeCurseur.commonAncestorContainer.isConnected
      ) {
        range = dernierRangeCurseur;
      }
      if (!range) return defaut;

      const clone = range.cloneRange();
      clone.collapse(false);

      const rects = clone.getClientRects();
      if (rects && rects.length > 0) {
        const r = rects[rects.length - 1];
        if (r.top > 0 || r.left > 0 || r.height > 0) {
          return {
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            height: r.height || 18
          };
        }
      }

      // Repli en lecture seule sur ligne vide sans jamais muter l'arbre DOM (M8)
      const elementParent = clone.startContainer.nodeType === Node.ELEMENT_NODE
        ? clone.startContainer
        : clone.startContainer.parentElement;

      if (elementParent && typeof elementParent.getBoundingClientRect === "function") {
        const rParent = elementParent.getBoundingClientRect();
        if (rParent && (rParent.top > 0 || rParent.left > 0 || rParent.height > 0)) {
          const styleParent = window.getComputedStyle(elementParent);
          const padLeft = parseFloat(styleParent.paddingLeft) || 0;
          const lineH = parseFloat(styleParent.lineHeight) || 18;
          return {
            left: rParent.left + padLeft,
            right: rParent.left + padLeft,
            top: rParent.top,
            bottom: rParent.top + lineH,
            height: lineH
          };
        }
      }
    } catch {
      /* Ignorer */
    }
    return defaut;
  }

  /**
   * Positionne le widget sous le curseur (Goutte Vocale en veille, ou pilule déployée en enregistrement),
   * tout en garantissant qu'il ne sorte jamais des limites visibles de la fenêtre.
   */
  function positionnerPresDuCurseur() {
    if (!conteneurFlottant) return;

    const estEnVeille = etatCourant === "IDLE_FLOATING";
    if (estEnVeille && !caretGemEnabled) {
      conteneurFlottant.classList.add("mvs-hidden");
      if (vueCapsule) vueCapsule.classList.add("mvs-hidden");
      return;
    }

    const rectCurseur = obtenirRectangleCurseur();
    const rectWidget = conteneurFlottant.getBoundingClientRect();
    const largeurW = rectWidget.width || (estEnVeille ? 20 : 210);
    const hauteurW = rectWidget.height || (estEnVeille ? 20 : 38);

    const largeurFenetre = window.innerWidth || document.documentElement.clientWidth || 800;
    const hauteurFenetre = window.innerHeight || document.documentElement.clientHeight || 600;

    const refX = rectCurseur.left !== undefined ? rectCurseur.left : rectCurseur.right;
    let gauche = 0;
    let haut = 0;

    if (estEnVeille) {
      // Goutte Vocale (20 px) : suspendue 2 px sous le curseur, alignée sur le trait vertical
      gauche = refX - 4;
      haut = rectCurseur.bottom + 2;

      // Si débordement en bas de fenêtre, bascule au-dessus de la ligne
      if (haut + hauteurW > hauteurFenetre - 6) {
        haut = Math.max(6, rectCurseur.top - hauteurW - 2);
      }
    } else {
      // 🎙️ Pilule active déployée (210 px) : sous le flux de dictée live
      gauche = refX - 8;
      haut = rectCurseur.bottom + 4;

      // Si débordement à droite, aligner à droite
      if (gauche + largeurW > largeurFenetre - 12) {
        gauche = Math.max(12, largeurFenetre - largeurW - 12);
      }
      // Si débordement en bas, passer au-dessus
      if (haut + hauteurW > hauteurFenetre - 8) {
        haut = Math.max(6, rectCurseur.top - hauteurW - 6);
      }
    }

    gauche = Math.max(8, Math.min(gauche, largeurFenetre - largeurW - 8));
    haut = Math.max(6, Math.min(haut, hauteurFenetre - hauteurW - 6));

    conteneurFlottant.style.left = `${Math.round(gauche)}px`;
    conteneurFlottant.style.top = `${Math.round(haut)}px`;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. CONSTRUCTION DU SHADOW DOM (ZÉRO INNERHTML — RÈGLE 11)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Construit l'hôte Shadow DOM et l'interface du bouton flottant permanent.
   */
  function construireInterfaceShadowDom() {
    if (hoteShadow && racineShadow) return;

    hoteShadow = document.createElement("div");
    hoteShadow.id = "mvs-caret-floating-host";
    hoteShadow.style.pointerEvents = "none";
    (document.documentElement || document.body).appendChild(hoteShadow);

    racineShadow = hoteShadow.attachShadow({ mode: "closed" });

    const styleEl = document.createElement("style");
    styleEl.textContent = `
      :host {
        all: initial;
        pointer-events: none !important;
        /* Tokens de marque unifiés — Thème clair (WCAG 2.1 AA / 1.4.11) */
        --mvs-brand: #b44304;
        --mvs-brand-hover: #9a3412;
        --mvs-brand-fg: #ffffff;
        --mvs-pause: #b45309;
        --mvs-success: #047857;
        --mvs-error: #b91c1c;
        --mvs-surface: rgba(255, 255, 255, 0.94);
        --mvs-surface-opaque: #ffffff;
        --mvs-text: #0f172a;
        --mvs-text-muted: #334155;
        --mvs-border: #64748b;
        --mvs-idle-border: #7c2d12;
        --mvs-shadow: 0 8px 24px rgba(15, 23, 42, 0.18),
                      0 0 0 1px rgba(15, 23, 42, 0.06) inset;
        --mvs-warning-text: #b45309;
        --mvs-error-text: #b91c1c;
        --mvs-mini-bg: rgba(15, 23, 42, 0.08);
        --mvs-mini-bg-hover: rgba(15, 23, 42, 0.16);
        --mvs-mini-fg: #0f172a;
        --mvs-wave-thinking: #ffffff;
      }
      @media (prefers-color-scheme: dark) {
        :host {
          /* Tokens de marque unifiés — Thème sombre (WCAG 2.1 AA / 1.4.11) */
          --mvs-brand: #f97316;
          --mvs-brand-hover: #fb923c;
          --mvs-brand-fg: #0f172a;
          --mvs-pause: #b45309;
          --mvs-success: #047857;
          --mvs-error: #b91c1c;
          --mvs-surface: rgba(15, 23, 42, 0.92);
          --mvs-surface-opaque: #0f172a;
          --mvs-text: #f8fafc;
          --mvs-text-muted: #cbd5e1;
          --mvs-border: rgba(249, 115, 22, 0.55);
          --mvs-idle-border: #fb923c;
          --mvs-shadow: 0 8px 24px rgba(2, 6, 23, 0.50),
                        0 0 0 1px rgba(255, 255, 255, 0.08) inset;
          --mvs-warning-text: #fbbf24;
          --mvs-error-text: #fca5a5;
          --mvs-mini-bg: rgba(255, 255, 255, 0.12);
          --mvs-mini-bg-hover: rgba(255, 255, 255, 0.22);
          --mvs-mini-fg: #f8fafc;
          --mvs-wave-thinking: #0f172a;
        }
      }
      .mvs-floating-root {
        position: fixed;
        left: 28px;
        top: 20px;
        z-index: 2147483647;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 12px;
        color: var(--mvs-text);
        user-select: none;
        -webkit-user-select: none;
        pointer-events: none !important;
        transition: left 0.10s cubic-bezier(0.22, 1, 0.36, 1),
                    top 0.10s cubic-bezier(0.22, 1, 0.36, 1);
      }
      .mvs-red-wave-btn,
      .mvs-mini-btn,
      .mvs-onboarding-btn {
        pointer-events: auto !important;
      }
      /* ── Capsule principale (Mode Actif vs Mode Veille Compact) ── */
      .mvs-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 8px 4px 4px;
        border-radius: 999px;
        background: var(--mvs-surface);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border: 1px solid var(--mvs-border);
        box-shadow: var(--mvs-shadow);
        transition: padding 0.18s ease, background-color 0.18s ease, box-shadow 0.18s ease;
      }
      /* En veille permanente à côté du curseur : uniquement la Goutte Vocale */
      .mvs-pill.mvs-pill-idle {
        padding: 0;
        gap: 0;
        background: transparent;
        border-color: transparent;
        box-shadow: none;
        backdrop-filter: none;
        -webkit-backdrop-filter: none;
      }
      .mvs-floating-root.mvs-hidden,
      .mvs-pill.mvs-hidden {
        display: none !important;
      }
      /* ── Le Bouton Rond avec les 5 Ondes Vocales Blanches (ou Icône Micro en Veille) ── */
      .mvs-red-wave-btn {
        position: relative;
        width: 30px;
        height: 30px;
        border-radius: 50%;
        border: none;
        padding: 0;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 2.3px;
        background: var(--mvs-error);
        box-shadow: 0 2px 10px rgba(185, 28, 28, 0.45);
        transition: transform 0.16s cubic-bezier(0.34, 1.56, 0.64, 1),
                    opacity 0.18s ease,
                    background-color 0.18s ease,
                    box-shadow 0.18s ease,
                    width 0.18s ease,
                    height 0.18s ease;
        flex-shrink: 0;
      }
      /* En état de veille permanente sous le curseur : Goutte Vocale 20 px dans hitbox 32x32 px (M-04) */
      .mvs-red-wave-btn.state-idle {
        width: 20px;
        height: 20px;
        opacity: 0.92;
        background: var(--mvs-brand);
        border: 1.5px solid var(--mvs-idle-border);
        box-shadow: 0 2px 6px rgba(15, 23, 42, 0.25);
      }
      /* Hitbox tactile invisible de 32x32 px (20 + 2*6) */
      .mvs-red-wave-btn.state-idle::before {
        content: "";
        position: absolute;
        inset: -6px;
        border-radius: 50%;
        background: transparent;
      }
      /* Micro-zoom au survol ou au focus clavier (22x22 px) */
      .mvs-red-wave-btn.state-idle:hover,
      .mvs-red-wave-btn.state-idle:focus-visible {
        width: 22px;
        height: 22px;
        opacity: 1;
        background: var(--mvs-brand-hover);
        box-shadow: 0 0 10px rgba(180, 67, 4, 0.45), 0 2px 8px rgba(15, 23, 42, 0.28);
      }
      /* Ghost Mode (M-04) : masqué et non focusable uniquement pendant la frappe active */
      .mvs-floating-root.is-typing .mvs-red-wave-btn.state-idle {
        opacity: 0;
        pointer-events: none !important;
        transform: scale(0.85);
      }
      .mvs-red-wave-btn:hover {
        transform: scale(1.06);
      }
      .mvs-red-wave-btn:active {
        transform: scale(0.94);
      }
      /* État En Pause : Ambre contrasté */
      .mvs-red-wave-btn.state-paused,
      .mvs-red-wave-btn.state-notice {
        background: var(--mvs-pause);
        box-shadow: 0 2px 10px rgba(180, 83, 9, 0.40);
      }
      /* État Erreur : Rouge contrasté */
      .mvs-red-wave-btn.state-error {
        background: var(--mvs-error);
        box-shadow: 0 2px 10px rgba(185, 28, 28, 0.45);
      }
      /* État Réflexion IA : Orange de marque cohérent (zéro violet, M-02) */
      .mvs-red-wave-btn.state-thinking {
        background: var(--mvs-brand);
        box-shadow: 0 2px 10px rgba(180, 67, 4, 0.45);
        cursor: wait;
      }
      .mvs-red-wave-btn.state-thinking .mvs-wave-bar {
        background: var(--mvs-wave-thinking);
      }
      /* État Succès : Émeraude contrasté */
      .mvs-red-wave-btn.state-done {
        background: var(--mvs-success);
        box-shadow: 0 2px 10px rgba(4, 120, 87, 0.45);
      }
      /* Icône SVG miniature du microphone en veille */
      .mvs-idle-mic-icon {
        display: none;
        width: 12px;
        height: 12px;
        pointer-events: none;
        stroke: var(--mvs-brand-fg);
        transition: width 0.15s ease, height 0.15s ease;
      }
      .mvs-red-wave-btn.state-idle .mvs-idle-mic-icon {
        display: block;
      }
      .mvs-red-wave-btn.state-idle:hover .mvs-idle-mic-icon,
      .mvs-red-wave-btn.state-idle:focus-visible .mvs-idle-mic-icon {
        width: 13px;
        height: 13px;
      }
      /* Masquer les 5 barres d'ondes en veille */
      .mvs-red-wave-btn.state-idle .mvs-wave-bar {
        display: none !important;
      }
      /* Les 5 barres verticales blanches à l'intérieur du bouton (GPU scaleY) */
      .mvs-wave-bar {
        width: 2.4px;
        height: 18px;
        border-radius: 999px;
        background: #ffffff;
        transform: scaleY(0.25);
        transform-origin: bottom center;
        will-change: transform;
        transition: transform 0.06s ease-out, opacity 0.15s ease;
        pointer-events: none;
      }
      /* ── Chronomètre & Statut compact ── */
      .mvs-timer {
        font-variant-numeric: tabular-nums;
        font-weight: 600;
        font-size: 11.5px;
        color: var(--mvs-text);
        padding: 0 3px;
        white-space: nowrap;
      }
      .mvs-timer.is-warning {
        color: var(--mvs-warning-text);
      }
      .mvs-status-short {
        font-size: 11.5px;
        font-weight: 500;
        color: var(--mvs-text-muted);
        max-width: 220px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .mvs-status-short.is-error {
        color: var(--mvs-error-text);
        font-weight: 600;
      }
      /* ── Petits boutons icônes (Pause, Annuler) ── */
      .mvs-mini-btn {
        width: 24px;
        height: 24px;
        border-radius: 50%;
        border: 1px solid transparent;
        background: var(--mvs-mini-bg);
        color: var(--mvs-mini-fg);
        font-size: 11px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        padding: 0;
        transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
      }
      .mvs-mini-btn:hover {
        background: var(--mvs-mini-bg-hover);
      }
      /* ── Carte d'accueil Onboarding / Aide Préférence Micro ── */
      .mvs-onboarding-card {
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-width: 300px;
        padding: 10px 12px;
        border-radius: 14px;
        background: var(--mvs-surface);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border: 1px solid var(--mvs-border);
        box-shadow: var(--mvs-shadow);
        transition: opacity 0.18s ease, transform 0.18s ease;
      }
      .mvs-onboarding-card.mvs-hidden {
        display: none !important;
      }
      .mvs-onboarding-text {
        margin: 0;
        font-size: 11.5px;
        line-height: 1.42;
        color: var(--mvs-text);
      }
      .mvs-onboarding-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .mvs-onboarding-btn {
        flex: 1;
        height: 28px;
        border-radius: 8px;
        border: none;
        background: var(--mvs-brand);
        color: var(--mvs-brand-fg);
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        padding: 0 10px;
        transition: background-color 0.15s ease;
      }
      .mvs-onboarding-btn:hover {
        background: var(--mvs-brand-hover);
      }
      /* ── Notice ponctuelle de changement de raccourci macOS ── */
      .mvs-update-notice {
        position: fixed;
        right: 16px;
        bottom: 16px;
        z-index: 2147483646;
        pointer-events: auto;
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-width: 320px;
        padding: 10px 12px;
        border-radius: 14px;
        background: var(--mvs-surface);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border: 1px solid var(--mvs-border);
        box-shadow: var(--mvs-shadow);
        transition: opacity 0.18s ease, transform 0.18s ease;
      }
      .mvs-update-notice.mvs-hidden {
        display: none !important;
      }
      /* Fallbacks glassmorphism (M-05) */
      @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
        .mvs-pill:not(.mvs-pill-idle),
        .mvs-onboarding-card,
        .mvs-update-notice {
          background: var(--mvs-surface-opaque);
          backdrop-filter: none;
          -webkit-backdrop-filter: none;
        }
      }
      @media (prefers-reduced-transparency: reduce) {
        .mvs-pill:not(.mvs-pill-idle),
        .mvs-onboarding-card,
        .mvs-update-notice {
          background: var(--mvs-surface-opaque);
          backdrop-filter: none;
          -webkit-backdrop-filter: none;
        }
      }
      /* Visibilité du focus clavier WCAG 2.1 AA */
      button:focus-visible,
      .mvs-red-wave-btn:focus-visible,
      .mvs-mini-btn:focus-visible,
      .mvs-onboarding-btn:focus-visible {
        outline: 2px solid var(--mvs-brand) !important;
        outline-offset: 2px !important;
      }
      /* Masquage visuel accessible aux lecteurs d'écran */
      .mvs-sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        margin: -1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        white-space: nowrap;
        border: 0;
      }
      /* Respect de prefers-reduced-motion sur toutes les surfaces flottantes (M-03) */
      @media (prefers-reduced-motion: reduce) {
        .mvs-floating-root,
        .mvs-pill,
        .mvs-onboarding-card,
        .mvs-update-notice,
        .mvs-wave-bar,
        .mvs-red-wave-btn,
        .mvs-mini-btn,
        .mvs-onboarding-btn,
        .mvs-idle-mic-icon {
          transition: none !important;
          animation: none !important;
        }
      }
    `;

    conteneurFlottant = document.createElement("div");
    conteneurFlottant.className = caretGemEnabled ? "mvs-floating-root" : "mvs-floating-root mvs-hidden";
    conteneurFlottant.setAttribute("role", "region");
    conteneurFlottant.setAttribute("aria-label", t("composeActionLabel"));

    zoneStatutA11y = document.createElement("div");
    zoneStatutA11y.className = "mvs-sr-only";
    zoneStatutA11y.setAttribute("role", "status");
    zoneStatutA11y.setAttribute("aria-live", "polite");
    conteneurFlottant.appendChild(zoneStatutA11y);

    zoneAlerteA11y = document.createElement("div");
    zoneAlerteA11y.className = "mvs-sr-only";
    zoneAlerteA11y.setAttribute("role", "alert");
    conteneurFlottant.appendChild(zoneAlerteA11y);

    // ⚠️ RÈGLE CRITIQUE : Empêcher toute perte du focus / curseur lors d'un clic sur le widget !
    conteneurFlottant.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    conteneurFlottant.addEventListener("mouseenter", () => {
      reinitialiserAttenuatonFrappe();
    });
    conteneurFlottant.addEventListener("focusin", () => {
      reinitialiserAttenuatonFrappe();
    });

    // ── 1. Capsule flottante (Veille compacte ou Enregistrement déployé) ──────
    vueCapsule = document.createElement("div");
    vueCapsule.className = caretGemEnabled ? "mvs-pill mvs-pill-idle" : "mvs-pill mvs-pill-idle mvs-hidden";

    // Bouton principal rond avec micro SVG en veille et 5 barres verticales blanches en enregistrement (F-04 : tabindex="0")
    btnOndeRouge = document.createElement("button");
    btnOndeRouge.type = "button";
    btnOndeRouge.tabIndex = 0;
    btnOndeRouge.setAttribute("tabindex", "0");
    btnOndeRouge.className = "mvs-red-wave-btn state-idle";
    btnOndeRouge.setAttribute("title", t("composeActionTitle"));
    btnOndeRouge.setAttribute("aria-label", t("composeActionLabel"));

    // Micro-icône SVG miniature pour la Goutte Vocale en veille (Règle 11 : Zéro innerHTML)
    const nsSvg = "http://www.w3.org/2000/svg";
    const svgMic = document.createElementNS(nsSvg, "svg");
    svgMic.setAttribute("class", "mvs-idle-mic-icon");
    svgMic.setAttribute("viewBox", "0 0 24 24");
    svgMic.setAttribute("fill", "none");
    svgMic.setAttribute("stroke", "currentColor");
    svgMic.setAttribute("stroke-width", "2.6");
    svgMic.setAttribute("stroke-linecap", "round");
    svgMic.setAttribute("stroke-linejoin", "round");
    svgMic.setAttribute("aria-hidden", "true");

    const pathCapsule = document.createElementNS(nsSvg, "path");
    pathCapsule.setAttribute("d", "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z");
    svgMic.appendChild(pathCapsule);

    const pathArc = document.createElementNS(nsSvg, "path");
    pathArc.setAttribute("d", "M19 10v2a7 7 0 0 1-14 0v-2");
    svgMic.appendChild(pathArc);

    const lignePied = document.createElementNS(nsSvg, "line");
    lignePied.setAttribute("x1", "12");
    lignePied.setAttribute("y1", "19");
    lignePied.setAttribute("x2", "12");
    lignePied.setAttribute("y2", "22");
    svgMic.appendChild(lignePied);

    btnOndeRouge.appendChild(svgMic);

    const hauteursRepos = [0.28, 0.50, 0.72, 0.50, 0.28];
    barresBlanchesEls = [];
    for (let i = 0; i < 5; i++) {
      const barre = document.createElement("span");
      barre.className = "mvs-wave-bar";
      barre.setAttribute("aria-hidden", "true");
      barre.style.transform = `scaleY(${hauteursRepos[i]})`;
      btnOndeRouge.appendChild(barre);
      barresBlanchesEls.push(barre);
    }

    btnOndeRouge.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (etatCourant === "IDLE_FLOATING" || etatCourant === "ERROR") {
        demarrerSessionFlottante();
      } else if (etatCourant === "RECORDING" || etatCourant === "PAUSED") {
        arreterEtInsererTexte();
      }
    });

    // Compteur temporel (00:00) — masqué au lecteur d'écran (B3)
    timerEl = document.createElement("span");
    timerEl.className = "mvs-timer";
    timerEl.textContent = "00:00";
    timerEl.setAttribute("aria-hidden", "true");
    timerEl.style.display = "none";

    // Texte court d'état (affiché pendant la réflexion ou en cas d'erreur)
    statutCourtEl = document.createElement("span");
    statutCourtEl.className = "mvs-status-short";
    statutCourtEl.style.display = "none";

    // Bouton Pause / Reprise (⏸ / ▶) — accessible clavier (F-04)
    btnPause = document.createElement("button");
    btnPause.type = "button";
    btnPause.tabIndex = 0;
    btnPause.setAttribute("tabindex", "0");
    btnPause.className = "mvs-mini-btn";
    btnPause.textContent = "⏸";
    btnPause.style.display = "none";
    btnPause.setAttribute("aria-pressed", "false");
    btnPause.setAttribute("title", t("btnPauseTitle"));
    btnPause.setAttribute("aria-label", t("btnPauseTitle"));
    btnPause.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      basculerPauseReprise();
    });

    // Bouton Annuler (✕) — accessible clavier (F-04)
    btnAnnuler = document.createElement("button");
    btnAnnuler.type = "button";
    btnAnnuler.tabIndex = 0;
    btnAnnuler.setAttribute("tabindex", "0");
    btnAnnuler.className = "mvs-mini-btn";
    btnAnnuler.textContent = "✕";
    btnAnnuler.style.display = "none";
    btnAnnuler.setAttribute("title", t("btnCancelTitle"));
    btnAnnuler.setAttribute("aria-label", t("btnCancelLabel"));
    btnAnnuler.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      annulerSessionEtReplier();
    });

    vueCapsule.appendChild(btnOndeRouge);
    vueCapsule.appendChild(timerEl);
    vueCapsule.appendChild(statutCourtEl);
    vueCapsule.appendChild(btnPause);
    vueCapsule.appendChild(btnAnnuler);

    // ── 2. Carte d'accueil Onboarding / Aide Préférence Micro ────────────────
    vueOnboarding = document.createElement("div");
    vueOnboarding.className = "mvs-onboarding-card mvs-hidden";
    vueOnboarding.setAttribute("role", "dialog");
    vueOnboarding.setAttribute("aria-modal", "false");
    vueOnboarding.setAttribute("aria-label", t("composeActionLabel"));

    txtOnboardingEl = document.createElement("p");
    txtOnboardingEl.className = "mvs-onboarding-text";
    txtOnboardingEl.textContent = t("onboardingMessage");

    const barreActionsOnboarding = document.createElement("div");
    barreActionsOnboarding.className = "mvs-onboarding-actions";

    btnActionOnboardingEl = document.createElement("button");
    btnActionOnboardingEl.type = "button";
    btnActionOnboardingEl.tabIndex = 0;
    btnActionOnboardingEl.setAttribute("tabindex", "0");
    btnActionOnboardingEl.className = "mvs-onboarding-btn";
    btnActionOnboardingEl.textContent = t("btnOpenSettings");
    btnActionOnboardingEl.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (etatCourant === "MIC_PREF_GUIDE") {
        const prefNom = "media.navigator.permission.disabled";
        let copieReussie = false;
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            await navigator.clipboard.writeText(prefNom);
            copieReussie = true;
          }
        } catch {
          /* Fallback textarea execCommand */
        }
        if (!copieReussie) {
          try {
            const zoneCopie = document.createElement("textarea");
            zoneCopie.value = prefNom;
            zoneCopie.setAttribute("readonly", "");
            zoneCopie.style.position = "fixed";
            zoneCopie.style.left = "-9999px";
            zoneCopie.style.top = "-9999px";
            zoneCopie.style.opacity = "0";
            document.body.appendChild(zoneCopie);
            zoneCopie.focus();
            zoneCopie.select();
            copieReussie = document.execCommand("copy");
            zoneCopie.remove();
          } catch {
            copieReussie = false;
          }
        }
        if (copieReussie) {
          btnActionOnboardingEl.textContent = t("btnCopyMicPrefCopied");
          if (timerCopiePref) clearTimeout(timerCopiePref);
          timerCopiePref = setTimeout(() => {
            timerCopiePref = null;
            if (etatCourant === "MIC_PREF_GUIDE") {
              btnActionOnboardingEl.textContent = t("btnCopyMicPref");
            }
          }, 3000);
        }
        return;
      }
      api.runtime.sendMessage({ action: "openOptions" }).catch(() => {});
      replierVersBoutonVeille();
    });

    const btnFermerOnboarding = document.createElement("button");
    btnFermerOnboarding.type = "button";
    btnFermerOnboarding.tabIndex = 0;
    btnFermerOnboarding.setAttribute("tabindex", "0");
    btnFermerOnboarding.className = "mvs-mini-btn";
    btnFermerOnboarding.textContent = "✕";
    btnFermerOnboarding.setAttribute("aria-label", t("btnCancelLabel"));
    btnFermerOnboarding.setAttribute("title", t("btnCancelLabel"));
    btnFermerOnboarding.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      replierVersBoutonVeille();
    });

    barreActionsOnboarding.appendChild(btnActionOnboardingEl);
    barreActionsOnboarding.appendChild(btnFermerOnboarding);
    vueOnboarding.appendChild(txtOnboardingEl);
    vueOnboarding.appendChild(barreActionsOnboarding);

    conteneurFlottant.appendChild(vueCapsule);
    conteneurFlottant.appendChild(vueOnboarding);

    // ── 3. Notice ponctuelle de changement de raccourci macOS (hors curseur) ─
    vueNoticeRaccourciMac = document.createElement("div");
    vueNoticeRaccourciMac.className = "mvs-update-notice mvs-hidden";
    vueNoticeRaccourciMac.setAttribute("role", "status");
    vueNoticeRaccourciMac.setAttribute("aria-live", "polite");
    vueNoticeRaccourciMac.setAttribute("aria-label", t("composeActionLabel"));
    vueNoticeRaccourciMac.addEventListener("mousedown", (e) => {
      e.preventDefault();
    });

    const txtNoticeMac = document.createElement("p");
    txtNoticeMac.className = "mvs-onboarding-text";
    txtNoticeMac.textContent = t("macShortcutUpdateNotice");

    const barreActionsNoticeMac = document.createElement("div");
    barreActionsNoticeMac.className = "mvs-onboarding-actions";

    btnAcquitterNoticeMacEl = document.createElement("button");
    btnAcquitterNoticeMacEl.type = "button";
    btnAcquitterNoticeMacEl.tabIndex = 0;
    btnAcquitterNoticeMacEl.setAttribute("tabindex", "0");
    btnAcquitterNoticeMacEl.className = "mvs-onboarding-btn";
    btnAcquitterNoticeMacEl.textContent = t("btnDismissNotice");
    btnAcquitterNoticeMacEl.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      acquitterNoticeRaccourciMac();
    });

    const btnFermerNoticeMac = document.createElement("button");
    btnFermerNoticeMac.type = "button";
    btnFermerNoticeMac.tabIndex = 0;
    btnFermerNoticeMac.setAttribute("tabindex", "0");
    btnFermerNoticeMac.className = "mvs-mini-btn";
    btnFermerNoticeMac.textContent = "✕";
    btnFermerNoticeMac.setAttribute("aria-label", t("btnCancelLabel"));
    btnFermerNoticeMac.setAttribute("title", t("btnCancelLabel"));
    btnFermerNoticeMac.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      acquitterNoticeRaccourciMac();
    });

    barreActionsNoticeMac.appendChild(btnAcquitterNoticeMacEl);
    barreActionsNoticeMac.appendChild(btnFermerNoticeMac);
    vueNoticeRaccourciMac.appendChild(txtNoticeMac);
    vueNoticeRaccourciMac.appendChild(barreActionsNoticeMac);

    racineShadow.appendChild(styleEl);
    racineShadow.appendChild(conteneurFlottant);
    racineShadow.appendChild(vueNoticeRaccourciMac);

    positionnerPresDuCurseur();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 4. ANIMATION DES 5 BARRES BLANCHES
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Boucle d'animation 60 FPS des 5 barres verticales blanches à l'intérieur du bouton rouge.
   */
  function animerBarresBouton() {
    // Suspendre la boucle RAF si l'onglet est masqué ou mouvement réduit (M-03, M-25)
    if (
      document.hidden ||
      (etatCourant !== "RECORDING" &&
        etatCourant !== "PAUSED" &&
        etatCourant !== "THINKING" &&
        etatCourant !== "DONE")
    ) {
      idBoucleAnimation = null;
      return;
    }

    const mouvementReduit =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (mouvementReduit) {
      const statiques = etatCourant === "PAUSED"
        ? [0.24, 0.24, 0.24, 0.24, 0.24]
        : [0.35, 0.55, 0.72, 0.55, 0.35];
      for (let i = 0; i < 5; i++) {
        if (barresBlanchesEls[i]) {
          barresBlanchesEls[i].style.transform = `scaleY(${statiques[i]})`;
        }
      }
      idBoucleAnimation = null;
      return;
    }

    phaseOnde += 0.16;

    for (let i = 0; i < 5; i++) {
      let cible = 0.25;

      if (etatCourant === "RECORDING") {
        // Interpolation vive vers les niveaux vocaux réels + oscillation organique
        const baseAudio = ciblesBarres[i] || 0.22;
        const profilOnde = 0.08 * Math.sin(phaseOnde * 1.5 + i * 1.05);
        cible = Math.min(1, Math.max(0.2, baseAudio + profilOnde));
      } else if (etatCourant === "PAUSED") {
        cible = 0.24;
      } else if (etatCourant === "THINKING") {
        cible = 0.25 + 0.65 * (0.5 + 0.5 * Math.sin(phaseOnde * 1.6 - i * 0.75));
      } else if (etatCourant === "DONE") {
        cible = 0.55;
      }

      hauteursBarres[i] += (cible - hauteursBarres[i]) * 0.38;
      const facteurEchelle = Math.max(0.18, Math.min(1.0, hauteursBarres[i]));
      if (barresBlanchesEls[i]) {
        barresBlanchesEls[i].style.transform = `scaleY(${facteurEchelle.toFixed(3)})`;
      }
    }

    idBoucleAnimation = requestAnimationFrame(animerBarresBouton);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 5. AFFICHAGE EN DIRECT DES MOTS DICTÉS (GEMINI 3.5 TRANSCRIBE LIVE)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Crée ou met à jour en direct dans l'éditeur de mail les mots dictés au fil de l'eau.
   * @param {string} committedText - Segments validés et nettoyés par le mode SMART
   * @param {string} interimText - Mots provisoires en cours de prononciation
   */
  function actualiserTranscriptionEnDirectDOM(committedText, interimText) {
    const valide = (committedText || "").trim();
    const interim = (interimText || "").trim();
    if (!valide && !interim) return;

    try {
      // Création du conteneur live lors du tout premier mot reçu
      if (
        !conteneurTexteLiveEl ||
        !conteneurTexteLiveEl.isConnected ||
        !document.body ||
        !document.body.contains(conteneurTexteLiveEl)
      ) {
        restaurerPositionCurseur();
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return;

        const range = sel.getRangeAt(0);
        range.collapse(false);

        // Vérifier s'il faut insérer une espace séparatrice devant le bloc dicté
        prefixeEspaceLive = "";
        if (range.startContainer && range.startContainer.nodeType === Node.TEXT_NODE) {
          const texteNoeud = range.startContainer.nodeValue || "";
          const charPrecedent = texteNoeud.slice(Math.max(0, range.startOffset - 1), range.startOffset);
          const premierChar = (valide || interim).charAt(0);
          if (charPrecedent && !/\s/.test(charPrecedent) && !/^[,.;:!?]/.test(premierChar)) {
            prefixeEspaceLive = " ";
          }
        }

        conteneurTexteLiveEl = document.createElement("span");
        conteneurTexteLiveEl.setAttribute("data-mvs-live", "true");

        spanValideLiveEl = document.createElement("span");
        spanValideLiveEl.style.whiteSpace = "pre-wrap";
        spanInterimLiveEl = document.createElement("span");
        spanInterimLiveEl.style.whiteSpace = "pre-wrap";
        spanInterimLiveEl.style.opacity = "0.62";
        spanInterimLiveEl.style.fontStyle = "italic";

        conteneurTexteLiveEl.appendChild(spanValideLiveEl);
        conteneurTexteLiveEl.appendChild(spanInterimLiveEl);

        range.insertNode(conteneurTexteLiveEl);
      }

      const sep = valide && interim && !/^[,.;:!?]/.test(interim) ? " " : "";
      spanValideLiveEl.textContent = valide ? `${prefixeEspaceLive}${valide}` : "";
      spanInterimLiveEl.textContent = interim
        ? `${valide ? sep : prefixeEspaceLive}${interim}`
        : "";

      // Placer le curseur juste après le conteneur live pour que la pilule suive la phrase
      const sel = window.getSelection();
      if (sel && conteneurTexteLiveEl.parentNode) {
        const nouveauRange = document.createRange();
        nouveauRange.setStartAfter(conteneurTexteLiveEl);
        nouveauRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nouveauRange);
        dernierRangeCurseur = nouveauRange.cloneRange();
      }

      positionnerPresDuCurseur();
    } catch (err) {
      if (DEBUG) console.warn("[MagicVoiceScriber] Erreur mise à jour live DOM :", err);
    }
  }

  /**
   * Supprime le conteneur de texte live temporaire (ex: lors d'une annulation ou avant remplacement final).
   */
  function nettoyerConteneurLiveDOM() {
    try {
      if (conteneurTexteLiveEl && conteneurTexteLiveEl.parentNode) {
        const parent = conteneurTexteLiveEl.parentNode;
        const rangeApres = document.createRange();
        rangeApres.setStartBefore(conteneurTexteLiveEl);
        rangeApres.collapse(true);
        conteneurTexteLiveEl.remove();
        parent.normalize();

        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(rangeApres);
          dernierRangeCurseur = rangeApres.cloneRange();
        }
      }
    } catch {
      /* Ignorer */
    }
    conteneurTexteLiveEl = null;
    spanValideLiveEl = null;
    spanInterimLiveEl = null;
    prefixeEspaceLive = "";
  }

  /**
   * Fige définitivement dans l'éditeur le texte dicté en direct en le transformant
   * en un nœud texte natif permanent (politique Zero Data Loss).
   * @returns {string} Le texte conservé et figé
   */
  function figerConteneurLiveDOM() {
    let texteConserve = "";
    try {
      if (conteneurTexteLiveEl && conteneurTexteLiveEl.parentNode) {
        texteConserve = (conteneurTexteLiveEl.textContent || "").trim();
        if (texteConserve) {
          const parent = conteneurTexteLiveEl.parentNode;
          const noeudTexte = document.createTextNode(
            prefixeEspaceLive ? `${prefixeEspaceLive}${texteConserve}` : texteConserve
          );
          parent.replaceChild(noeudTexte, conteneurTexteLiveEl);
          parent.normalize();

          const rangeApres = document.createRange();
          rangeApres.setStartAfter(noeudTexte);
          rangeApres.collapse(true);

          const sel = window.getSelection();
          if (sel) {
            sel.removeAllRanges();
            sel.addRange(rangeApres);
            dernierRangeCurseur = rangeApres.cloneRange();
          }
        } else {
          nettoyerConteneurLiveDOM();
        }
      }
    } catch (err) {
      if (DEBUG) console.warn("[MagicVoiceScriber] Erreur figeage texte live :", err);
    } finally {
      conteneurTexteLiveEl = null;
      spanValideLiveEl = null;
      spanInterimLiveEl = null;
      prefixeEspaceLive = "";
    }
    return texteConserve;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 6. CYCLE DE DICTÉE (DÉPLOIEMENT SUR PLACE, PAUSE, FINALISATION & REPLI)
  // ═══════════════════════════════════════════════════════════════════════════

  let ticksChrono = 0;

  function demarrerChrono() {
    arreterChrono();
    secondesEcoulees = 0;
    ticksChrono = 0;
    actualiserChronoUI();

    idIntervalleChrono = setInterval(() => {
      ticksChrono += 1;

      // Garde-fou MV3 : émettre un keepAlive toutes les 4 secondes (y compris en PAUSE)
      // pour empêcher Gecko de suspendre l'Event Page après 30s d'inactivité
      if (ticksChrono % 4 === 0) {
        api.runtime.sendMessage({ action: "keepAliveAudioSession" }).catch(() => {});
      }

      if (etatCourant !== "RECORDING") return;
      secondesEcoulees += 1;
      actualiserChronoUI();

      if (secondesEcoulees >= DUREE_OPTIMALE_MAX_SEC) {
        arreterEtInsererTexte();
      }
    }, 1000);
  }

  function arreterChrono() {
    if (idIntervalleChrono) {
      clearInterval(idIntervalleChrono);
      idIntervalleChrono = null;
    }
  }

  function actualiserChronoUI() {
    if (!timerEl) return;
    timerEl.textContent = formaterDuree(secondesEcoulees);
    if (secondesEcoulees >= 240) {
      timerEl.classList.add("is-warning");
    } else {
      timerEl.classList.remove("is-warning");
    }
  }

  /**
   * Déploie sur place le bouton flottant en pilule d'enregistrement et démarre l'écoute microphone.
   */
  async function demarrerSessionFlottante() {
    if (demarrageEnCours || etatCourant === "RECORDING" || etatCourant === "STARTING") return;
    annulerTimerRepli();
    demarrageEnCours = true;
    etatCourant = "STARTING";

    try {
      // Capturer une éventuelle sélection active dans le composeur AVANT toute restauration de curseur (Option C)
      rangeSelectionRetouche = null;
      estModeRetoucheActif = false;
      let texteSelectionSource = "";
      try {
        const selInitiale = window.getSelection();
        if (selInitiale && selInitiale.rangeCount > 0 && !selInitiale.isCollapsed) {
          const rangeSel = selInitiale.getRangeAt(0);
          const ancetre = rangeSel.commonAncestorContainer;
          const brutSel = selInitiale.toString();
          if (
            document.body &&
            ancetre &&
            ancetre.isConnected &&
            document.body.contains(ancetre) &&
            brutSel &&
            brutSel.trim().length > 0
          ) {
            rangeSelectionRetouche = rangeSel.cloneRange();
            texteSelectionSource = brutSel;
          }
        }
      } catch {
        rangeSelectionRetouche = null;
        texteSelectionSource = "";
      }

      construireInterfaceShadowDom();
      if (!rangeSelectionRetouche) {
        restaurerPositionCurseur();
      }
      reinitialiserAttenuatonFrappe();
      nettoyerConteneurLiveDOM();

      if (conteneurFlottant) conteneurFlottant.classList.remove("mvs-hidden");
      if (noticeRaccourciMacVisible) {
        acquitterNoticeRaccourciMac();
      }
      vueOnboarding.classList.add("mvs-hidden");
      vueCapsule.classList.remove("mvs-hidden", "mvs-pill-idle");

      btnOndeRouge.className = "mvs-red-wave-btn";
      btnOndeRouge.setAttribute("title", t("btnStopTitle"));
      btnOndeRouge.setAttribute("aria-label", t("btnStopLabel"));

      timerEl.style.display = "inline";
      statutCourtEl.style.display = "none";
      statutCourtEl.classList.remove("is-error");
      statutCourtEl.removeAttribute("title");
      btnPause.style.display = "inline-flex";
      btnPause.textContent = "⏸";
      btnPause.setAttribute("aria-pressed", "false");
      btnAnnuler.style.display = "inline-flex";

      positionnerPresDuCurseur();

      let reponse;
      try {
        const payloadStart = { action: "startAudioSession" };
        if (texteSelectionSource) {
          payloadStart.sourceText = texteSelectionSource;
        }
        reponse = await api.runtime.sendMessage(payloadStart);
      } catch {
        reponse = { success: false, error: "SERVICE_UNAVAILABLE" };
      }

      // Garde de concurrence (M-21) : si annulé (Échap / pagehide) pendant l'await, libérer la session distante
      if (etatCourant !== "STARTING") {
        api.runtime.sendMessage({ action: "cancelAudioSession" }).catch(() => {});
        return;
      }

      if (reponse && reponse.provider) {
        fournisseurActif = reponse.provider;
      }

      if (!reponse || !reponse.success) {
        if (reponse && reponse.error === "NOT_CONFIGURED") {
          etatCourant = "ONBOARDING";
          txtOnboardingEl.textContent = t("onboardingMessage");
          btnActionOnboardingEl.textContent = t("btnOpenSettings");
          vueCapsule.classList.add("mvs-hidden");
          vueOnboarding.classList.remove("mvs-hidden");
          positionnerPresDuCurseur();
          // Rendre la carte immédiatement exploitable au clavier (F-04)
          btnActionOnboardingEl.focus({ preventScroll: true });
          annoncerA11y(t("onboardingMessage"), true);
          return;
        }
        if (reponse && reponse.error === "MIC_PREF_REQUIRED") {
          etatCourant = "MIC_PREF_GUIDE";
          txtOnboardingEl.textContent = t("micPrefRequiredMessage");
          btnActionOnboardingEl.textContent = t("btnCopyMicPref");
          vueCapsule.classList.add("mvs-hidden");
          vueOnboarding.classList.remove("mvs-hidden");
          positionnerPresDuCurseur();
          // Rendre la carte guide micro immédiatement exploitable au clavier (F-04)
          btnActionOnboardingEl.focus({ preventScroll: true });
          annoncerA11y(t("micPrefRequiredMessage"), true);
          return;
        }
        afficherErreurDansCapsule((reponse && reponse.error) || "MIC_DENIED");
        return;
      }

      etatCourant = "RECORDING";
      estModeRetoucheActif = Boolean(reponse.editMode && rangeSelectionRetouche);
      if (estModeRetoucheActif) {
        const msgRetouche = t("statusEditingSelection");
        statutCourtEl.style.display = "inline";
        statutCourtEl.textContent = msgRetouche;
        statutCourtEl.setAttribute("title", msgRetouche);
        annoncerA11y(msgRetouche, false);
      } else {
        rangeSelectionRetouche = null;
        annoncerA11y(t("statusRecording"), false);
      }
      ciblesBarres = [0.25, 0.45, 0.65, 0.45, 0.25];
      demarrerChrono();
      positionnerPresDuCurseur();

      if (!idBoucleAnimation) {
        idBoucleAnimation = requestAnimationFrame(animerBarresBouton);
      }
    } finally {
      demarrageEnCours = false;
    }
  }

  /**
   * Met en pause ou reprend l'enregistrement (Touche Espace ou bouton ⏸) avec anti-réentrance (m-09).
   */
  async function basculerPauseReprise() {
    if (pauseEnCours || (etatCourant !== "RECORDING" && etatCourant !== "PAUSED")) return;
    pauseEnCours = true;
    try {
      const rep = await api.runtime.sendMessage({ action: "pauseResumeAudioSession" });
      if (etatCourant !== "RECORDING" && etatCourant !== "PAUSED") return;
      if (rep && rep.success) {
        if (rep.state === "PAUSED") {
          etatCourant = "PAUSED";
          btnOndeRouge.classList.add("state-paused");
          btnPause.textContent = "▶";
          btnPause.setAttribute("aria-pressed", "true");
          annoncerA11y(t("statusPaused"), false);
        } else {
          etatCourant = "RECORDING";
          btnOndeRouge.classList.remove("state-paused");
          btnPause.textContent = "⏸";
          btnPause.setAttribute("aria-pressed", "false");
          annoncerA11y(t("statusRecording"), false);
        }
      }
    } catch {
      /* Ignorer */
    } finally {
      pauseEnCours = false;
    }
  }

  /**
   * Arrête l'enregistrement, finalise la transcription et insère le texte propre au curseur.
   */
  async function arreterEtInsererTexte() {
    if (etatCourant !== "RECORDING" && etatCourant !== "PAUSED") return;

    annulerTimerRepli();
    arreterChrono();
    etatCourant = "THINKING";

    btnOndeRouge.className = "mvs-red-wave-btn state-thinking";
    timerEl.style.display = "none";
    btnPause.style.display = "none";
    statutCourtEl.style.display = "inline";
    statutCourtEl.classList.remove("is-error");
    statutCourtEl.removeAttribute("title");
    const msgPensee = t("statusThinking");
    statutCourtEl.textContent = msgPensee;
    annoncerA11y(msgPensee, false);
    positionnerPresDuCurseur();

    // Mémorisation du texte en direct déjà présent dans l'éditeur (politique Zero Data Loss)
    const texteLiveAffiche =
      conteneurTexteLiveEl && conteneurTexteLiveEl.isConnected && conteneurTexteLiveEl.textContent
        ? conteneurTexteLiveEl.textContent.trim()
        : "";

    let reponse;
    try {
      reponse = await api.runtime.sendMessage({
        action: "stopAndTranscribeSession",
        voiceMode: modeVoixActif,
        lastKnownLiveText: texteLiveAffiche
      });
    } catch {
      reponse = { success: false, error: "SERVICE_UNAVAILABLE" };
    }

    if (etatCourant !== "THINKING") {
      // La session a été annulée (ex: touche Échap ou fermeture) pendant le traitement
      return;
    }

    // Échec explicite : conserver le texte live éventuel (Zero Data Loss) mais NE JAMAIS afficher DONE vert (M-18)
    if (!reponse || !reponse.success) {
      if (texteLiveAffiche) {
        figerConteneurLiveDOM();
      } else {
        nettoyerConteneurLiveDOM();
      }
      afficherErreurDansCapsule((reponse && reponse.error) || "SERVICE_UNAVAILABLE");
      return;
    }

    // Silence HTTP 200 ou filtre RMS ({ success: true, text: "" }) : notice non bloquante (M-19)
    // Politique Zero Data Loss : en mode retouche, conserver intacte la sélection d'origine
    if (!reponse.text || !reponse.text.trim()) {
      nettoyerConteneurLiveDOM();
      rangeSelectionRetouche = null;
      estModeRetoucheActif = false;
      etatCourant = "DONE";
      btnOndeRouge.className = "mvs-red-wave-btn state-notice";
      const msgSilence = t("statusNoSpeech");
      statutCourtEl.textContent = msgSilence;
      statutCourtEl.classList.remove("is-error");
      statutCourtEl.setAttribute("title", msgSilence);
      annoncerA11y(msgSilence, false);
      positionnerPresDuCurseur();
      planifierRepli(1200);
      return;
    }

    // Si un conteneur live était affiché, on le retire juste avant d'insérer la version finale propre
    nettoyerConteneurLiveDOM();

    const succes = insererTextePropreAuCurseur(reponse.text, estModeRetoucheActif);
    rangeSelectionRetouche = null;
    estModeRetoucheActif = false;
    if (!succes) {
      afficherErreurDansCapsule("INSERT_FAILED");
      return;
    }

    // Confirmation brève puis repli fluide vers le petit bouton flottant permanent près du curseur
    etatCourant = "DONE";
    btnOndeRouge.className = "mvs-red-wave-btn state-done";
    const msgInsere = t("statusInserted");
    statutCourtEl.textContent = msgInsere;
    annoncerA11y(msgInsere, false);
    positionnerPresDuCurseur();

    planifierRepli(450);
  }

  /**
   * Insère chirurgicalement le texte nettoyé à la position du curseur (ou remplace la sélection
   * mémorisée en mode retouche vocale), en vérifiant la mutation effective du DOM (M-18).
   * @param {string} textePropre
   * @param {boolean} [remplacerSelection=false]
   * @returns {boolean}
   */
  function insererTextePropreAuCurseur(textePropre, remplacerSelection = false) {
    if (!textePropre) return false;
    try {
      const editeur = document.querySelector("body[contenteditable='true']") || document.body;
      if (!editeur || !editeur.isConnected) return false;

      let selectionAvant = "";
      if (
        remplacerSelection &&
        rangeSelectionRetouche &&
        rangeSelectionRetouche.commonAncestorContainer &&
        rangeSelectionRetouche.commonAncestorContainer.isConnected &&
        editeur.contains(rangeSelectionRetouche.commonAncestorContainer)
      ) {
        if (typeof editeur.focus === "function") {
          editeur.focus({ preventScroll: true });
        }
        const selRetouche = window.getSelection();
        if (selRetouche) {
          selRetouche.removeAllRanges();
          selRetouche.addRange(rangeSelectionRetouche);
          selectionAvant = selRetouche.toString();
        }
      } else {
        restaurerPositionCurseur();
      }

      let texteAInserer = textePropre;
      if (!remplacerSelection) {
        try {
          const sel = window.getSelection();
          if (sel && sel.anchorNode && sel.anchorNode.nodeType === Node.TEXT_NODE) {
            const texteNoeud = sel.anchorNode.nodeValue || "";
            const charPrecedent = texteNoeud.slice(Math.max(0, sel.anchorOffset - 1), sel.anchorOffset);
            if (charPrecedent && !/\s/.test(charPrecedent) && !/^[,.;:!?\n]/.test(texteAInserer)) {
              texteAInserer = " " + texteAInserer;
            }
          }
        } catch {
          /* Ignorer */
        }
      }

      const texteAvant = editeur.textContent || "";
      const succesExec = document.execCommand("insertText", false, texteAInserer);
      const texteInchangeVolontaire =
        remplacerSelection && texteAInserer.trim() === selectionAvant.trim();
      let mute = succesExec && ((editeur.textContent || "") !== texteAvant || texteInchangeVolontaire);

      if (!mute) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          range.deleteContents();

          const fragment = document.createDocumentFragment();
          const lignes = texteAInserer.split("\n");
          lignes.forEach((ligne, idx) => {
            if (idx > 0) {
              fragment.appendChild(document.createElement("br"));
            }
            if (ligne) {
              fragment.appendChild(document.createTextNode(ligne));
            }
          });

          range.insertNode(fragment);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
          mute = (editeur.textContent || "") !== texteAvant;
        }
      }

      if (!mute) {
        return false;
      }

      sauvegarderPositionCurseur();
      return true;
    } catch (err) {
      if (DEBUG) console.error("[MagicVoiceScriber] Erreur insertion :", err);
      return false;
    }
  }

  /**
   * Affiche un message d'erreur explicite dans la capsule flottante.
   * @param {string} codeErreur
   */
  function afficherErreurDansCapsule(codeErreur) {
    annulerTimerRepli();
    arreterChrono();
    etatCourant = "ERROR";

    const correspondances = {
      MIC_DENIED: "errorMicPermission",
      NO_AUDIO: "errorNoAudio",
      EMPTY_RECORDING: "errorEmptyRecording",
      SESSION_LOST: "errorSessionLost",
      UNAUTHORIZED: "errorUnauthorized",
      RATE_LIMITED: "errorRateLimited",
      TIMEOUT: "errorTimeout",
      NETWORK: "errorNetwork",
      PERMISSION_REQUIRED: "statusPermissionRequired",
      INSERT_FAILED: "errorInsertFailed",
      SELECTION_TOO_LONG: "errorSelectionTooLong"
    };

    const cle = correspondances[codeErreur] || "errorServiceUnavailable";
    const msgErreur = t(cle);

    vueOnboarding.classList.add("mvs-hidden");
    vueCapsule.classList.remove("mvs-hidden", "mvs-pill-idle");
    btnOndeRouge.className = "mvs-red-wave-btn state-error";
    timerEl.style.display = "none";
    btnPause.style.display = "none";
    btnAnnuler.style.display = "inline-flex";
    statutCourtEl.style.display = "inline";
    statutCourtEl.classList.add("is-error");
    statutCourtEl.textContent = msgErreur;
    statutCourtEl.setAttribute("title", msgErreur);
    annoncerA11y(msgErreur, true);
    positionnerPresDuCurseur();
  }

  /**
   * Annule immédiatement l'enregistrement en cours, purge la sauvegarde audio et replie la pilule.
   */
  function annulerSessionEtReplier() {
    annulerTimerRepli();
    arreterChrono();
    nettoyerConteneurLiveDOM();
    rangeSelectionRetouche = null;
    estModeRetoucheActif = false;
    api.runtime.sendMessage({ action: "cancelAudioSession" }).catch(() => {});
    api.runtime.sendMessage({ action: "clearLastAudio" }).catch(() => {});
    replierVersBoutonVeille();
  }

  /**
   * Replie la pilule vers l'état de veille permanent et restaure le focus sur le corps du mail (F-04).
   */
  function replierVersBoutonVeille() {
    annulerTimerRepli();
    arreterChrono();
    rangeSelectionRetouche = null;
    estModeRetoucheActif = false;
    if (timerCopiePref) {
      clearTimeout(timerCopiePref);
      timerCopiePref = null;
    }
    reinitialiserAttenuatonFrappe();
    etatCourant = "IDLE_FLOATING";

    if (idBoucleAnimation) {
      cancelAnimationFrame(idBoucleAnimation);
      idBoucleAnimation = null;
    }

    const facteursRepos = [0.28, 0.5, 0.72, 0.5, 0.28];
    for (let i = 0; i < 5; i++) {
      if (barresBlanchesEls[i]) {
        barresBlanchesEls[i].style.transform = `scaleY(${facteursRepos[i]})`;
      }
    }

    if (vueOnboarding) {
      vueOnboarding.classList.add("mvs-hidden");
    }
    if (vueCapsule) {
      if (caretGemEnabled) {
        vueCapsule.classList.remove("mvs-hidden");
        vueCapsule.classList.add("mvs-pill-idle");
      } else {
        vueCapsule.classList.add("mvs-hidden");
      }
    }
    if (conteneurFlottant) {
      if (caretGemEnabled) {
        conteneurFlottant.classList.remove("mvs-hidden");
      } else {
        conteneurFlottant.classList.add("mvs-hidden");
      }
    }
    if (btnOndeRouge) {
      btnOndeRouge.className = "mvs-red-wave-btn state-idle";
      btnOndeRouge.setAttribute("title", t("composeActionTitle"));
      btnOndeRouge.setAttribute("aria-label", t("composeActionLabel"));
    }
    if (timerEl) timerEl.style.display = "none";
    if (statutCourtEl) {
      statutCourtEl.style.display = "none";
      statutCourtEl.classList.remove("is-error");
      statutCourtEl.removeAttribute("title");
    }
    if (btnPause) {
      btnPause.style.display = "none";
      btnPause.setAttribute("aria-pressed", "false");
    }
    if (btnAnnuler) btnAnnuler.style.display = "none";

    restaurerPositionCurseur();
    if (caretGemEnabled) {
      positionnerPresDuCurseur();
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 7. ÉCOUTEURS D'ÉVÉNEMENTS (SUIVI PERMANENT DU CURSEUR, CLAVIER & MESSAGES)
  // ═══════════════════════════════════════════════════════════════════════════

  // ── Ghost Mode : Atténuation automatique de la Goutte Vocale pendant la frappe ──
  let timerFinFrappe = null;

  function gererAttenuatonFrappe() {
    if (!conteneurFlottant || etatCourant !== "IDLE_FLOATING" || !caretGemEnabled) return;
    if (racineShadow && racineShadow.activeElement === btnOndeRouge) return;
    conteneurFlottant.classList.add("is-typing");
    // Pendant la frappe active uniquement : retirer la Goutte de l'arbre d'accessibilité et du focus (M-04)
    if (btnOndeRouge) {
      btnOndeRouge.setAttribute("aria-hidden", "true");
      btnOndeRouge.tabIndex = -1;
    }
    if (timerFinFrappe) {
      clearTimeout(timerFinFrappe);
    }
    timerFinFrappe = setTimeout(() => {
      timerFinFrappe = null;
      reinitialiserAttenuatonFrappe();
    }, 1000);
  }

  function reinitialiserAttenuatonFrappe() {
    if (timerFinFrappe) {
      clearTimeout(timerFinFrappe);
      timerFinFrappe = null;
    }
    if (conteneurFlottant) {
      conteneurFlottant.classList.remove("is-typing");
    }
    if (btnOndeRouge) {
      btnOndeRouge.removeAttribute("aria-hidden");
      btnOndeRouge.tabIndex = 0;
    }
  }

  // Verrou anti-réentrance et étranglement 60 FPS pour éviter toute surchauffe CPU
  let estEnTrainDePositionner = false;
  let rafPositionnement = null;

  function planifierPositionnementCurseur() {
    if (etatCourant === "IDLE_FLOATING" && !caretGemEnabled) return;
    if (rafPositionnement) return;
    rafPositionnement = requestAnimationFrame(() => {
      rafPositionnement = null;
      if (estEnTrainDePositionner) return;
      estEnTrainDePositionner = true;
      try {
        sauvegarderPositionCurseur();
        positionnerPresDuCurseur();
      } finally {
        estEnTrainDePositionner = false;
      }
    });
  }

  // Suivi en continu de la position du curseur dans l'éditeur (même au repos !)
  document.addEventListener("selectionchange", () => {
    if (estEnTrainDePositionner) return;
    planifierPositionnementCurseur();
  });

  document.addEventListener("input", () => {
    timestampDerniereFrappeTexte = Date.now();
    planifierPositionnementCurseur();
    gererAttenuatonFrappe();
  });

  document.addEventListener("keyup", (e) => {
    planifierPositionnementCurseur();
    if (e && (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown")) {
      reinitialiserAttenuatonFrappe();
    }
  });

  document.addEventListener("mouseup", () => {
    planifierPositionnementCurseur();
    reinitialiserAttenuatonFrappe();
  });

  window.addEventListener("resize", () => {
    planifierPositionnementCurseur();
  });

  window.addEventListener(
    "scroll",
    () => {
      planifierPositionnementCurseur();
    },
    true
  );

  /**
   * Détecte si l'événement clavier cible un bouton interne de notre Shadow DOM (F-04).
   * @param {KeyboardEvent} e
   * @returns {boolean}
   */
  function estBoutonInterneShadow(e) {
    if (!e || typeof e.composedPath !== "function") return false;
    const chemin = e.composedPath();
    return chemin.some(
      (el) =>
        el === btnOndeRouge ||
        el === btnPause ||
        el === btnAnnuler ||
        el === btnActionOnboardingEl ||
        el === btnAcquitterNoticeMacEl ||
        (el && el.tagName === "BUTTON" && el.classList && el.classList.contains("mvs-mini-btn"))
    );
  }

  // Raccourcis clavier unifiés respectant shortcutKey (M-08)
  const estPlateformeMac = /Mac|iPod|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "");

  window.addEventListener(
    "keydown",
    (e) => {
      // Ne jamais intercepter les raccourcis d'envoi Thunderbird (Ctrl+Entrée, Cmd+Entrée, Alt+Entrée)
      if ((e.key === "Enter" || e.code === "Enter") && (e.ctrlKey || e.metaKey || e.altKey)) {
        return;
      }

      const toucheAttendue = (shortcutKey || "S").toUpperCase();
      const codeAttendu = `Key${toucheAttendue}`;
      const matchLettre =
        e.code === codeAttendu ||
        (typeof e.key === "string" && e.key.toUpperCase() === toucheAttendue);
      // Sur macOS, utiliser exclusivement Control+Shift (MacCtrl+Shift) pour ne pas entrer en conflit
      // avec Option+Shift+S (Σ) ni Command+Shift+S ; sur Windows/Linux, conserver Alt+Shift.
      const matchModificateurs = estPlateformeMac
        ? (e.ctrlKey && !e.altKey && !e.metaKey)
        : (e.altKey && !e.ctrlKey && !e.metaKey);

      const estToucheDeclenchement = e.shiftKey && matchModificateurs && matchLettre;

      if (estToucheDeclenchement) {
        e.preventDefault();
        e.stopPropagation();
        basculerActivationWidget();
        return;
      }

      if (etatCourant === "IDLE_FLOATING") {
        if (e.key === "Escape" && noticeRaccourciMacVisible) {
          e.preventDefault();
          e.stopPropagation();
          acquitterNoticeRaccourciMac();
          return;
        }
        if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key && e.key.length === 1) {
          gererAttenuatonFrappe();
        }
        return;
      }

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        annulerSessionEtReplier();
        return;
      }

      // Laisser les boutons internes du Shadow DOM traiter nativement Enter et Space (F-04)
      if (estBoutonInterneShadow(e)) {
        return;
      }

      if (etatCourant === "RECORDING" || etatCourant === "PAUSED") {
        // Mode clavier hybride : si l'utilisateur est en train de taper du texte (< 1.5s),
        // on ne capture pas Space ou Enter pour ne pas bloquer sa saisie manuelle dans l'e-mail.
        const saisieEnCours = Date.now() - timestampDerniereFrappeTexte < 1500;

        if (e.code === "Space" && !e.ctrlKey && !e.metaKey && !e.altKey) {
          if (!saisieEnCours) {
            e.preventDefault();
            e.stopPropagation();
            basculerPauseReprise();
          }
        } else if ((e.key === "Enter" || e.code === "Enter") && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
          if (!saisieEnCours) {
            e.preventDefault();
            e.stopPropagation();
            arreterEtInsererTexte();
          }
        }
      }
    },
    false
  );

  /**
   * Bascule l'état du widget (Démarre l'enregistrement si en veille, Arrête et Insère si en cours).
   */
  function basculerActivationWidget() {
    const maintenant = Date.now();
    if (maintenant - horodatageDerniereBascule < DELAI_ANTIREBOND_BASCULE_MS) {
      return;
    }
    horodatageDerniereBascule = maintenant;
    if (
      etatCourant === "IDLE_FLOATING" ||
      etatCourant === "ERROR" ||
      etatCourant === "ONBOARDING" ||
      etatCourant === "MIC_PREF_GUIDE"
    ) {
      demarrerSessionFlottante();
    } else if (etatCourant === "RECORDING" || etatCourant === "PAUSED") {
      arreterEtInsererTexte();
    }
  }

  // Réception des messages depuis background.js (toggleVoicePill, updateVoiceBars, updateLiveTranscript)
  if (api && api.runtime && api.runtime.onMessage) {
    api.runtime.onMessage.addListener((message, expediteur, sendResponse) => {
      // Filtrer les messages externes : accepter strictement l'extension elle-même
      if (!expediteur || expediteur.id !== api.runtime.id) {
        return false;
      }

      if (!message || typeof message.action !== "string") {
        return false;
      }

      if (message.action === "toggleVoicePill") {
        basculerActivationWidget();
        sendResponse({ success: true, state: etatCourant });
        return false;
      }

      if (message.action === "updateVoiceBars") {
        if (Array.isArray(message.bars) && message.bars.length === 5) {
          ciblesBarres = message.bars;
        }
        sendResponse({ success: true });
        return false;
      }

      if (message.action === "updateLiveTranscript") {
        if (etatCourant === "RECORDING" || etatCourant === "PAUSED") {
          actualiserTranscriptionEnDirectDOM(message.committedText, message.interimText);
        }
        sendResponse({ success: true });
        return false;
      }

      return false;
    });
  }

  /**
   * Affiche la notice ponctuelle de changement de raccourci macOS sans voler le focus.
   */
  function afficherNoticeRaccourciMac() {
    if (!estPlateformeMac || !vueNoticeRaccourciMac) return;
    noticeRaccourciMacVisible = true;
    vueNoticeRaccourciMac.classList.remove("mvs-hidden");
  }

  /**
   * Masque la notice ponctuelle de changement de raccourci macOS.
   */
  function masquerNoticeRaccourciMac() {
    noticeRaccourciMacVisible = false;
    if (vueNoticeRaccourciMac) {
      vueNoticeRaccourciMac.classList.add("mvs-hidden");
    }
  }

  /**
   * Acquitte définitivement la notice ponctuelle de changement de raccourci macOS.
   */
  function acquitterNoticeRaccourciMac() {
    masquerNoticeRaccourciMac();
    if (api && api.storage && api.storage.local) {
      api.storage.local.set({ macShortcutNoticePending: false }).catch(() => {});
    }
  }

  /**
   * Charge les préférences (caretGemEnabled, shortcutKey, macShortcutNoticePending) depuis browser.storage.local.
   */
  async function chargerPreferencesErgonomie() {
    try {
      if (api && api.storage && api.storage.local) {
        const res = await api.storage.local.get([
          "caretGemEnabled",
          "shortcutKey",
          "macShortcutNoticePending"
        ]);
        caretGemEnabled = Boolean(res && res.caretGemEnabled);
        if (res && typeof res.shortcutKey === "string" && /^[a-zA-Z]$/.test(res.shortcutKey.trim())) {
          shortcutKey = res.shortcutKey.trim().toUpperCase();
        }
        if (estPlateformeMac && Boolean(res && res.macShortcutNoticePending)) {
          afficherNoticeRaccourciMac();
        }
      }
    } catch {
      caretGemEnabled = false;
    }
    appliquerVisibiliteGoutte();
  }

  /**
   * Applique la visibilité de la Goutte Vocale en fonction de caretGemEnabled et de l'état courant.
   */
  function appliquerVisibiliteGoutte() {
    if (!conteneurFlottant || !vueCapsule) return;
    if (etatCourant === "IDLE_FLOATING") {
      if (caretGemEnabled) {
        conteneurFlottant.classList.remove("mvs-hidden");
        vueCapsule.classList.remove("mvs-hidden");
        vueCapsule.classList.add("mvs-pill-idle");
        positionnerPresDuCurseur();
      } else {
        conteneurFlottant.classList.add("mvs-hidden");
        vueCapsule.classList.add("mvs-hidden");
      }
    }
  }

  // Écoute en direct des changements dans browser.storage.local (M-08)
  if (api && api.storage && api.storage.onChanged) {
    api.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes) return;
      if ("caretGemEnabled" in changes) {
        caretGemEnabled = Boolean(changes.caretGemEnabled.newValue);
        appliquerVisibiliteGoutte();
      }
      if ("shortcutKey" in changes) {
        const nv = changes.shortcutKey.newValue;
        shortcutKey = typeof nv === "string" && /^[a-zA-Z]$/.test(nv.trim()) ? nv.trim().toUpperCase() : "S";
      }
      if ("macShortcutNoticePending" in changes) {
        if (estPlateformeMac && Boolean(changes.macShortcutNoticePending.newValue)) {
          afficherNoticeRaccourciMac();
        } else {
          masquerNoticeRaccourciMac();
        }
      }
    });
  }

  // Arrêter/reprendre la boucle d'animation selon la visibilité de la fenêtre (M-25)
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (idBoucleAnimation) {
        cancelAnimationFrame(idBoucleAnimation);
        idBoucleAnimation = null;
      }
    } else if (
      !idBoucleAnimation &&
      (etatCourant === "RECORDING" || etatCourant === "PAUSED" || etatCourant === "THINKING" || etatCourant === "DONE")
    ) {
      idBoucleAnimation = requestAnimationFrame(animerBarresBouton);
    }
  });

  // Initialisation du widget flottant dès l'ouverture du mail
  async function initialiserWidget() {
    construireInterfaceShadowDom();
    await chargerPreferencesErgonomie();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initialiserWidget);
  } else {
    initialiserWidget();
  }

  // Libération intégrale des ressources, timers et mémoire audio à la fermeture de la fenêtre (M-12)
  window.addEventListener("pagehide", () => {
    arreterChrono();
    annulerTimerRepli();
    if (timerFinFrappe) {
      clearTimeout(timerFinFrappe);
      timerFinFrappe = null;
    }
    if (timerA11yPolite) {
      clearTimeout(timerA11yPolite);
      timerA11yPolite = null;
    }
    if (timerA11yAlerte) {
      clearTimeout(timerA11yAlerte);
      timerA11yAlerte = null;
    }
    if (timerCopiePref) {
      clearTimeout(timerCopiePref);
      timerCopiePref = null;
    }
    if (rafPositionnement) {
      cancelAnimationFrame(rafPositionnement);
      rafPositionnement = null;
    }
    if (idBoucleAnimation) {
      cancelAnimationFrame(idBoucleAnimation);
      idBoucleAnimation = null;
    }
    nettoyerConteneurLiveDOM();
    if (
      etatCourant === "STARTING" ||
      etatCourant === "RECORDING" ||
      etatCourant === "PAUSED" ||
      etatCourant === "THINKING"
    ) {
      api.runtime.sendMessage({ action: "cancelAudioSession" }).catch(() => {});
    }
    api.runtime.sendMessage({ action: "clearLastAudio" }).catch(() => {});
    dernierRangeCurseur = null;
    rangeSelectionRetouche = null;
    estModeRetoucheActif = false;
    elementCibleActif = null;
  });
})();
