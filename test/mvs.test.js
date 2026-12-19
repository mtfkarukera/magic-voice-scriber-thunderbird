/**
 * Magic Voice Scriber — Suite de Tests Unitaires et d'Intégrité
 * ═════════════════════════════════════════════════════════════
 *
 * Vérifie :
 *   1. L'orchestrateur MVSProviders (Gemini Transcribe 1 REST/Live SMART, OpenAI/Mistral, Local Ollama/Whisper)
 *   2. Les 3 modes de voix (natural, pro, bullets) et le nettoyage des réponses
 *   3. La parité stricte des 6 locales (en, fr, es, pt, de, vi) et la couverture de tous les attributs data-i18n*
 *   4. La conformité de sécurité (Zéro innerHTML, eval, alert, DEBUG = true)
 */

"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

require("../mvs-providers.js");
const MVSProviders = globalThis.MVSProviders;

const RACINE = path.resolve(__dirname, "..");

describe("1. MVSProviders — Utilitaires & Modes de Voix", () => {
  it("expose les 3 modes de voix (natural, pro, bullets) et génère des prompts distincts", () => {
    const pNatural = MVSProviders.construirePromptSysteme("natural");
    const pPro = MVSProviders.construirePromptSysteme("pro");
    const pBullets = MVSProviders.construirePromptSysteme("bullets");

    assert.ok(pNatural.includes("exact vocabulary"));
    assert.ok(pPro.includes("professional email"));
    assert.ok(pBullets.includes("bulleted list"));
  });

  it("nettoie les blocs markdown et guillemets parasites dans nettoyerReponseLLM", () => {
    assert.equal(MVSProviders.nettoyerReponseLLM("```text\nBonjour à tous.\n```"), "Bonjour à tous.");
    assert.equal(MVSProviders.nettoyerReponseLLM('"Rendez-vous demain à 14h."'), "Rendez-vous demain à 14h.");
    assert.equal(MVSProviders.nettoyerReponseLLM("« Texte propre »"), "Texte propre");
  });

  it("normalise correctement les endpoints STT et Chat OpenAI", () => {
    assert.equal(
      MVSProviders.construireEndpointSTT("https://api.openai.com"),
      "https://api.openai.com/v1/audio/transcriptions"
    );
    assert.equal(
      MVSProviders.construireEndpointSTT("http://localhost:8000/v1/"),
      "http://localhost:8000/v1/audio/transcriptions"
    );
    assert.equal(
      MVSProviders.construireEndpointChat("https://api.mistral.ai"),
      "https://api.mistral.ai/v1/chat/completions"
    );
    assert.equal(
      MVSProviders.construireEndpointChat("http://localhost:11434/v1"),
      "http://localhost:11434/v1/chat/completions"
    );
  });

  it("calcule des patterns d'origine WebExtension valides sans numéro de port", () => {
    assert.equal(
      MVSProviders.obtenirPatternOrigine("gemini"),
      "https://generativelanguage.googleapis.com/*"
    );
    assert.equal(
      MVSProviders.obtenirPatternOrigine("openai", { openaiPreset: "mistral" }),
      "https://api.mistral.ai/*"
    );
    assert.equal(
      MVSProviders.obtenirPatternOrigine("local", { localSttUrl: "http://localhost:8000" }),
      "http://localhost/*"
    );
    assert.equal(
      MVSProviders.obtenirPatternOrigine("local", { localSttUrl: "http://127.0.0.1:8000" }),
      "http://127.0.0.1/*"
    );
  });

  it("construit la configuration WebSocket Gemini Transcribe Live 1 (v1beta) en mode SMART sans systemInstruction", () => {
    const urlWs = MVSProviders.obtenirUrlWebSocketGeminiLive("CLE_TEST");
    assert.ok(urlWs.startsWith("wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta."));
    assert.ok(urlWs.includes("key=CLE_TEST"));

    const setup = MVSProviders.construireSetupGeminiLive();
    assert.equal(setup.setup.model, "models/gemini-transcribe-live-1");
    assert.equal(setup.setup.inputAudioTranscription.mode, "SMART");
    assert.equal(setup.setup.inputAudioTranscription.customVocabulary, undefined);
    assert.equal(setup.setup.realtimeInputConfig.automaticActivityDetection.disabled, true);
    assert.equal(setup.setup.systemInstruction, undefined);

    // Injection conditionnelle du vocabulaire personnalisé (nettoyé et dédupliqué)
    const setupVocab = MVSProviders.construireSetupGeminiLive({
      customVocabulary: ["MTFK", "mtfk", "Qualiopi"]
    });
    assert.deepEqual(setupVocab.setup.inputAudioTranscription.customVocabulary, ["MTFK", "Qualiopi"]);
  });

  it("concatène proprement les segments de dictée en direct dans assemblerSegmentsLive", () => {
    assert.equal(MVSProviders.assemblerSegmentsLive("", "Bonjour"), "Bonjour");
    assert.equal(MVSProviders.assemblerSegmentsLive("Bonjour", ""), "Bonjour");
    assert.equal(
      MVSProviders.assemblerSegmentsLive("Bonjour", "tout le monde"),
      "Bonjour tout le monde"
    );
    assert.equal(
      MVSProviders.assemblerSegmentsLive("Bonjour", ", comment allez-vous ?"),
      "Bonjour, comment allez-vous ?"
    );
    assert.equal(
      MVSProviders.assemblerSegmentsLive("Test", ". Suite de phrase"),
      "Test. Suite de phrase"
    );
  });

  it("gère les retours cumulatifs et incrémentaux sans duplication dans fusionnerSegmentFinal", () => {
    // 1. Initialisation
    assert.equal(MVSProviders.fusionnerSegmentFinal("", "Bonjour Fred"), "Bonjour Fred");
    assert.equal(MVSProviders.fusionnerSegmentFinal("Bonjour Fred", ""), "Bonjour Fred");

    // 2. Mode cumulatif de l'API (le nouveau segment englobe le texte précédent)
    assert.equal(
      MVSProviders.fusionnerSegmentFinal("Bonjour", "Bonjour Fred, voici les documents."),
      "Bonjour Fred, voici les documents."
    );

    // 3. Écho tardif ou redite (le segment est déjà présent à la fin de la base)
    assert.equal(
      MVSProviders.fusionnerSegmentFinal("Bonjour Fred, voici les documents.", "documents."),
      "Bonjour Fred, voici les documents."
    );

    // 4. Incrémental pur avec espace ou ponctuation
    assert.equal(
      MVSProviders.fusionnerSegmentFinal("Bonjour Fred", "voici les documents."),
      "Bonjour Fred voici les documents."
    );
    assert.equal(
      MVSProviders.fusionnerSegmentFinal("Bonjour Fred", ", voici les documents."),
      "Bonjour Fred, voici les documents."
    );
  });

  it("normalise correctement les identifiants de modèles Mistral Voxtral 3", () => {
    assert.equal(
      MVSProviders.normaliserModeleMistral("voxtral-small-transcribe-3-0"),
      "voxtral-small-transcribe-3-0"
    );
    assert.equal(
      MVSProviders.normaliserModeleMistral("voxtral-mini-transcribe-3-0"),
      "voxtral-mini-transcribe-3-0"
    );
    // Rétro-compatibilité et conversion transparente des alias
    assert.equal(
      MVSProviders.normaliserModeleMistral("voxtral-small-transcribe-latest"),
      "voxtral-small-transcribe-3-0"
    );
    assert.equal(
      MVSProviders.normaliserModeleMistral("voxtral-small-transcribe-3"),
      "voxtral-small-transcribe-3-0"
    );
    assert.equal(
      MVSProviders.normaliserModeleMistral("voxtral-mini-transcribe-latest"),
      "voxtral-mini-transcribe-3-0"
    );
    assert.equal(
      MVSProviders.normaliserModeleMistral("voxtral-mini-latest"),
      "voxtral-mini-transcribe-3-0"
    );
    assert.equal(
      MVSProviders.normaliserModeleMistral("voxtral-mini-transcribe-3"),
      "voxtral-mini-transcribe-3-0"
    );
    assert.equal(MVSProviders.normaliserModeleMistral(""), "voxtral-small-transcribe-3-0");
    assert.equal(MVSProviders.normaliserModeleMistral(undefined), "voxtral-small-transcribe-3-0");
    assert.equal(MVSProviders.normaliserModeleMistral("modele-inconnu"), "voxtral-small-transcribe-3-0");
  });

  it("normalise correctement les identifiants Gemini Transcribe 1 et migre les anciens 3.5", () => {
    assert.equal(MVSProviders.normaliserModeleGemini("gemini-transcribe-1"), "gemini-transcribe-1");
    assert.equal(MVSProviders.normaliserModeleGemini("gemini-transcribe-live-1"), "gemini-transcribe-live-1");
    assert.equal(MVSProviders.normaliserModeleGemini("models/gemini-transcribe-1"), "gemini-transcribe-1");
    assert.equal(MVSProviders.normaliserModeleGemini("gemini-3.5-transcribe"), "gemini-transcribe-1");
    assert.equal(MVSProviders.normaliserModeleGemini("gemini-3.5-transcribe-live"), "gemini-transcribe-live-1");
    assert.equal(MVSProviders.normaliserModeleGemini("", "gemini-transcribe-1"), "gemini-transcribe-1");
    assert.equal(MVSProviders.normaliserModeleGemini("inconnu", "gemini-transcribe-live-1"), "gemini-transcribe-live-1");
  });

  it("normalise, déduplique (casse préservée) et plafonne à 1 000 le vocabulaire Gemini", () => {
    assert.deepEqual(MVSProviders.normaliserVocabulaireGemini(""), []);
    assert.deepEqual(MVSProviders.normaliserVocabulaireGemini(null), []);
    assert.deepEqual(
      MVSProviders.normaliserVocabulaireGemini(" MTFK , mtfk ; Qualiopi\nOdoo\r\nqualiopi \n "),
      ["MTFK", "Qualiopi", "Odoo"]
    );
    assert.deepEqual(
      MVSProviders.normaliserVocabulaireGemini(["Kubernetes", "kubernetes", "  BigQuery  ", ""]),
      ["Kubernetes", "BigQuery"]
    );

    const tropDeTermes = Array.from({ length: 1050 }, (_, i) => `Terme_${i + 1}`);
    const borne = MVSProviders.normaliserVocabulaireGemini(tropDeTermes);
    assert.equal(borne.length, 1000);
    assert.equal(borne[0], "Terme_1");
    assert.equal(borne[999], "Terme_1000");
  });
});

describe("2. MVSProviders — Pipelines Gemini, OpenAI/Mistral & Local (Mock Fetch)", () => {
  it("exécute le pipeline Gemini Transcribe 1 en une passe avec mode SMART (sans prompt texte ni temperature)", async () => {
    const fetchOriginal = globalThis.fetch;
    let urlAppelee = "";
    let optionsAppelees = null;
    let corpsEnvoye = null;

    globalThis.fetch = async (url, options) => {
      urlAppelee = url;
      optionsAppelees = options;
      corpsEnvoye = JSON.parse(options.body);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [
              {
                content: {
                  parts: [{ text: "Bonjour, voici le rapport final." }]
                }
              }
            ]
          };
        }
      };
    };

    try {
      const res = await MVSProviders.transcrire(
        {
          provider: "gemini",
          geminiApiKey: "AIzaTestKey",
          geminiModel: "gemini-transcribe-1"
        },
        "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
        "audio/webm",
        "natural"
      );

      assert.equal(res.success, true);
      assert.equal(res.text, "Bonjour, voici le rapport final.");
      assert.ok(urlAppelee.includes("models/gemini-transcribe-1:generateContent"));
      assert.ok(!urlAppelee.includes("key="), "La clé API ne doit pas fuiter dans l'URL");
      assert.equal(optionsAppelees.headers["x-goog-api-key"], "AIzaTestKey", "x-goog-api-key doit être dans les headers");
      assert.equal(corpsEnvoye.generationConfig.audioTranscriptionConfig.mode, "SMART");
      assert.equal(corpsEnvoye.generationConfig.audioTranscriptionConfig.customVocabulary, undefined);
      assert.equal(corpsEnvoye.generationConfig.temperature, undefined);
      assert.equal(corpsEnvoye.contents[0].parts.length, 1);
      assert.ok(corpsEnvoye.contents[0].parts[0].inlineData);

      // Rétro-compatibilité : un profil stocké avec gemini-3.5-transcribe est migré vers gemini-transcribe-1
      // et un vocabulaire personnalisé non vide est injecté dans audioTranscriptionConfig.customVocabulary
      await MVSProviders.transcrire(
        {
          provider: "gemini",
          geminiApiKey: "AIzaTestKey",
          geminiModel: "gemini-3.5-transcribe",
          geminiCustomVocabulary: ["Karukera", "karukera", "Odoo"]
        },
        "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
        "audio/webm",
        "natural"
      );
      assert.ok(urlAppelee.includes("models/gemini-transcribe-1:generateContent"));
      assert.deepEqual(
        corpsEnvoye.generationConfig.audioTranscriptionConfig.customVocabulary,
        ["Karukera", "Odoo"]
      );
    } finally {
      globalThis.fetch = fetchOriginal;
    }
  });

  it("purge api.groq.com/* des patterns d'origines et protège contre les fuites de clés cross-domain", () => {
    const patternsMistral = MVSProviders.obtenirPatternsOrigines("openai", { openaiPreset: "mistral" });
    assert.deepEqual(patternsMistral, ["https://api.mistral.ai/*"]);
    assert.equal(patternsMistral.includes("https://api.groq.com/*"), false);
    assert.notEqual(MVSProviders.obtenirPatternOrigine("openai", { openaiPreset: "groq" }), "https://api.groq.com/*");

    const srcProviders = fs.readFileSync(path.join(RACINE, "mvs-providers.js"), "utf8");
    assert.equal(srcProviders.includes("api.groq.com"), false, "api.groq.com doit être purgé de mvs-providers.js");

    // Si origines différentes (ex: Groq STT + Mistral LLM en preset custom), les 2 clés sont requises
    const configIncomplete = {
      provider: "openai",
      openaiPreset: "custom",
      llmBaseUrl: "https://api.mistral.ai",
      llmApiKey: "mistral-secret-key",
      sttBaseUrl: "https://api.groq.com",
      sttApiKey: ""
    };
    assert.equal(MVSProviders.estConfigure(configIncomplete), false);

    const configComplete = {
      ...configIncomplete,
      sttApiKey: "groq-secret-key"
    };
    assert.equal(MVSProviders.estConfigure(configComplete), true);
  });

  it("valide strictement les URLs (anti-SSRF, anti-bypass loopback, blocage user:pass@ et metadata)", () => {
    const v = MVSProviders.validerUrlEndpoint;
    assert.equal(v("https://api.mistral.ai").valide, true);
    assert.equal(v("http://localhost:8000").valide, true);
    assert.equal(v("http://127.0.0.1:8000").valide, true);
    assert.equal(v("http://[::1]:8000").valide, true);

    assert.equal(v("https://localhost.evil.com").estLoopback, false);
    assert.equal(v("http://localhost.evil.com").valide, false);
    assert.equal(v("http://example.com").valide, false);
    assert.equal(v("https://user:pass@api.mistral.ai").valide, false);
    assert.equal(v("http://169.254.169.254/latest/meta-data").valide, false);
    assert.equal(v("https://169.254.169.254").valide, false);
    assert.equal(v("http://0.0.0.0:8000").valide, false);
    assert.equal(v("https://metadata.google.internal").valide, false);
    assert.equal(v("javascript:void(0)").valide, false);
    assert.equal(MVSProviders.estConfigure({ provider: "local", localSttUrl: "http://169.254.169.254" }), false);
  });

  it("exécute le mode Local en STT 1-passe par défaut (LLM optionnel uniquement si localLlmUrl défini)", async () => {
    assert.equal(
      MVSProviders.estConfigure({ provider: "local", localSttUrl: "http://localhost:8000", localLlmUrl: "" }),
      true
    );
    assert.equal(
      MVSProviders.estConfigure({ provider: "local", localSttUrl: "" }),
      false
    );

    const fetchOriginal = globalThis.fetch;
    const appels = [];
    globalThis.fetch = async (url) => {
      appels.push(url);
      if (url.includes("/audio/transcriptions")) {
        return { ok: true, status: 200, async json() { return { text: "Dictée locale brute." }; } };
      }
      return {
        ok: true,
        status: 200,
        async json() { return { choices: [{ message: { content: "Dictée locale nettoyée." } }] }; }
      };
    };

    try {
      const res1Passe = await MVSProviders.transcrire(
        { provider: "local", localSttUrl: "http://localhost:8000", localLlmUrl: "" },
        "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
        "audio/webm",
        "natural"
      );
      assert.equal(res1Passe.success, true);
      assert.equal(res1Passe.text, "Dictée locale brute.");
      assert.equal(appels.length, 1);
      assert.ok(appels[0].includes("http://localhost:8000/v1/audio/transcriptions"));

      // Si localLlmUrl est explicitement renseigné, le second appel LLM optionnel est exécuté
      appels.length = 0;
      const res2Passes = await MVSProviders.transcrire(
        { provider: "local", localSttUrl: "http://localhost:8000", localLlmUrl: "http://localhost:11434" },
        "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
        "audio/webm",
        "natural"
      );
      assert.equal(res2Passes.success, true);
      assert.equal(res2Passes.text, "Dictée locale nettoyée.");
      assert.equal(appels.length, 2);
      assert.ok(appels[1].includes("http://localhost:11434/v1/chat/completions"));
    } finally {
      globalThis.fetch = fetchOriginal;
    }
  });

  it("isole strictement la clé API Mistral (refuse apiKey, sttApiKey et llmApiKey)", async () => {
    const configFuite = {
      provider: "mistral",
      mistralApiKey: "",
      apiKey: "cle-autre",
      sttApiKey: "gsk_autre",
      llmApiKey: "sk-autre"
    };
    assert.equal(MVSProviders.estConfigure(configFuite), false);
    await assert.rejects(
      () => MVSProviders.transcrire(configFuite, "UklGRiQAAABXQVZF", "audio/webm", "natural"),
      /UNAUTHORIZED/
    );
    const resTest = await MVSProviders.testerConnexion(configFuite);
    assert.equal(resTest.success, false);
    assert.equal(resTest.message, "UNAUTHORIZED");
  });

  it("préserve les guillemets internes, la détection de langue Mistral, les redites légitimes et base64 invalide", async () => {
    assert.equal(
      MVSProviders.nettoyerReponseLLM("« Citation « interne » conservée »"),
      "« Citation « interne » conservée »"
    );
    assert.equal(MVSProviders.fusionnerSegmentFinal("Bonjour oui", "oui"), "Bonjour oui oui");
    assert.equal(MVSProviders.fusionnerSegmentFinal("Parfait", "fait"), "Parfait fait");
    assert.equal(MVSProviders.base64VersUint8Array("@@@invalide!!!").length, 0);

    const fetchOriginal = globalThis.fetch;
    let languageEnvoye = null;
    globalThis.fetch = async (url, options) => {
      if (url.includes("api.mistral.ai")) {
        languageEnvoye = options.body.get("language");
        return { ok: true, status: 200, async json() { return { text: "" }; } };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{ content: { parts: [{ audioTranscription: { text: "« Bonjour » et « merci »" } }] } }]
          };
        }
      };
    };
    try {
      const resMistralSilence = await MVSProviders.transcrire(
        { provider: "mistral", mistralApiKey: "CLE_MISTRAL" },
        "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
        "audio/wav",
        "natural"
      );
      assert.equal(languageEnvoye, null, "Mistral ne doit pas figer language: fr par défaut");
      assert.deepEqual(resMistralSilence, { success: true, text: "" });

      const resGemini = await MVSProviders.transcrire(
        { provider: "gemini", geminiApiKey: "AIzaTestKey", geminiModel: "gemini-transcribe-1" },
        "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
        "audio/wav",
        "natural"
      );
      assert.equal(resGemini.text, "« Bonjour » et « merci »");
    } finally {
      globalThis.fetch = fetchOriginal;
    }
  });

  it("parse correctement le format ASR dédié de gemini-transcribe-1 (part.audioTranscription.text)", async () => {
    const fetchOriginal = globalThis.fetch;

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          candidates: [
            {
              content: {
                parts: [
                  {
                    audioTranscription: {
                      text: "Bonjour, ceci est un test de dictée vocale."
                    }
                  }
                ],
                role: "model"
              },
              finishReason: "STOP",
              index: 0
            }
          ]
        };
      }
    });

    try {
      const res = await MVSProviders.transcrire(
        {
          provider: "gemini",
          geminiApiKey: "AIzaTestKey",
          geminiModel: "gemini-transcribe-1"
        },
        "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
        "audio/wav",
        "natural"
      );

      assert.equal(res.success, true);
      assert.equal(res.text, "Bonjour, ceci est un test de dictée vocale.");
    } finally {
      globalThis.fetch = fetchOriginal;
    }
  });

  it("gère gracieusement le silence sans jeter de fausse erreur SERVICE_UNAVAILABLE (finishReason STOP sans content)", async () => {
    const fetchOriginal = globalThis.fetch;

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          candidates: [
            {
              finishReason: "STOP",
              index: 0
            }
          ]
        };
      }
    });

    try {
      const res = await MVSProviders.transcrire(
        {
          provider: "gemini",
          geminiApiKey: "AIzaTestKey",
          geminiModel: "gemini-transcribe-1"
        },
        "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
        "audio/wav",
        "natural"
      );

      assert.equal(res.success, true);
      assert.equal(res.text, "");
    } finally {
      globalThis.fetch = fetchOriginal;
    }
  });

  it("teste avec succès la connexion Gemini (testerConnexion) avec en-tête sécurisé sans fuite d'URL", async () => {
    const fetchOriginal = globalThis.fetch;
    let urlTestee = "";
    let headersTestes = null;

    globalThis.fetch = async (url, opts) => {
      urlTestee = url;
      headersTestes = opts && opts.headers;
      return { ok: true, status: 200 };
    };

    try {
      const res = await MVSProviders.testerConnexion({
        provider: "gemini",
        geminiApiKey: "AIzaTestKeyValid"
      });

      assert.equal(res.success, true);
      assert.equal(res.message, "OK");
      assert.equal(urlTestee, "https://generativelanguage.googleapis.com/v1beta/models");
      assert.ok(!urlTestee.includes("key="), "La clé API ne doit pas fuiter dans l'URL");
      assert.equal(headersTestes["x-goog-api-key"], "AIzaTestKeyValid");
    } finally {
      globalThis.fetch = fetchOriginal;
    }
  });

  it("exécute le pipeline en 2 étapes (STT Whisper + LLM Mistral/OpenAI)", async () => {
    const fetchOriginal = globalThis.fetch;
    const appels = [];

    globalThis.fetch = async (url) => {
      appels.push(url);
      if (url.includes("/audio/transcriptions")) {
        return {
          ok: true,
          status: 200,
          async json() {
            return { text: "euh je veux envoyer trois non quatre pommes" };
          }
        };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            choices: [
              {
                message: { content: "Je veux envoyer quatre pommes." }
              }
            ]
          };
        }
      };
    };

    try {
      const res = await MVSProviders.transcrire(
        {
          provider: "openai",
          openaiPreset: "mistral",
          sttBaseUrl: "https://api.groq.com/openai",
          sttApiKey: "gsk_test",
          sttModel: "whisper-large-v3-turbo",
          llmBaseUrl: "https://api.mistral.ai",
          llmApiKey: "mistral_test",
          llmModel: "mistral-small-latest"
        },
        "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
        "audio/webm",
        "pro"
      );

      assert.equal(res.success, true);
      assert.equal(res.text, "Je veux envoyer quatre pommes.");
      assert.equal(appels.length, 2);
      assert.ok(appels[0].includes("/audio/transcriptions"));
      assert.ok(appels[1].includes("/chat/completions"));
    } finally {
      globalThis.fetch = fetchOriginal;
    }
  });

  it("exécute le pipeline Mistral Voxtral 3 (session realtime et transcription REST avec sélection de modèle)", async () => {
    const fetchOriginal = globalThis.fetch;
    let dernierModelEnvoye = "";

    globalThis.fetch = async (url, options) => {
      if (url.includes("/client/sessions")) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              client_secret: "rt_test_token_123",
              purpose: "realtime"
            };
          }
        };
      }
      if (url.includes("/v1/audio/transcriptions")) {
        if (options && options.body && typeof options.body.get === "function") {
          dernierModelEnvoye = options.body.get("model");
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              text: "Bonjour, ceci est une dictée Mistral Voxtral."
            };
          }
        };
      }
      return { ok: false, status: 404 };
    };

    try {
      const token = await MVSProviders.FOURNISSEURS.mistral.obtenirSessionRealtime("CLE_MISTRAL");
      assert.equal(token, "rt_test_token_123");

      const wsUrl = MVSProviders.FOURNISSEURS.mistral.obtenirUrlWebSocketRealtime("rt_test_token_123");
      assert.ok(wsUrl.includes("wss://api.mistral.ai/v1/audio/transcriptions/realtime"));
      assert.ok(wsUrl.includes("client_secret=rt_test_token_123"));

      // 1. Transcription REST par défaut (Voxtral Small SOTA)
      const resDefaut = await MVSProviders.transcrire(
        {
          provider: "mistral",
          mistralApiKey: "CLE_MISTRAL"
        },
        "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
        "audio/wav",
        "natural"
      );
      assert.equal(resDefaut.success, true);
      assert.equal(resDefaut.text, "Bonjour, ceci est une dictée Mistral Voxtral.");
      assert.equal(dernierModelEnvoye, "voxtral-small-transcribe-3-0");

      // 2. Transcription REST avec option rapide Mini
      await MVSProviders.transcrire(
        {
          provider: "mistral",
          mistralApiKey: "CLE_MISTRAL",
          mistralModel: "voxtral-mini-transcribe-3-0"
        },
        "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
        "audio/wav",
        "natural"
      );
      assert.equal(dernierModelEnvoye, "voxtral-mini-transcribe-3-0");

      // 3. Rétro-compatibilité avec ancien modèle voxtral-mini-latest
      await MVSProviders.transcrire(
        {
          provider: "mistral",
          mistralApiKey: "CLE_MISTRAL",
          mistralModel: "voxtral-mini-latest"
        },
        "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
        "audio/wav",
        "natural"
      );
      assert.equal(dernierModelEnvoye, "voxtral-mini-transcribe-3-0");
    } finally {
      globalThis.fetch = fetchOriginal;
    }
  });

  it("valide la méthode testerConnexion pour Mistral (/v1/models), Gemini et Local (localSttUrl)", async () => {
    const fetchOriginal = globalThis.fetch;
    const urlsAppelees = [];

    globalThis.fetch = async (url) => {
      urlsAppelees.push(url);
      if (url.includes("api.mistral.ai")) {
        return { ok: true, status: 200, async json() { return { data: [] }; } };
      }
      if (url.includes("googleapis.com")) {
        return { ok: true, status: 200, async json() { return { models: [] }; } };
      }
      if (url.includes("localhost:8000")) {
        return { ok: true, status: 200, async json() { return { data: [] }; } };
      }
      if (url.includes("localhost:9999")) {
        throw new Error("ECONNREFUSED");
      }
      if (url.includes("127.0.0.1:8001")) {
        return { ok: false, status: 503 };
      }
      return { ok: false, status: 404 };
    };

    try {
      const resMistral = await MVSProviders.testerConnexion({
        provider: "mistral",
        mistralApiKey: "mistral-test-key"
      });
      assert.equal(resMistral.success, true);
      assert.ok(urlsAppelees.some((u) => u === "https://api.mistral.ai/v1/models"));
      assert.equal(urlsAppelees.some((u) => u.includes("/client/sessions")), false);

      const resGemini = await MVSProviders.testerConnexion({
        provider: "gemini",
        geminiApiKey: "AIzaTestKey"
      });
      assert.equal(resGemini.success, true);

      const resLocal = await MVSProviders.testerConnexion({
        provider: "local",
        localSttUrl: "http://localhost:8000"
      });
      assert.equal(resLocal.success, true);
      assert.ok(urlsAppelees.some((u) => u === "http://localhost:8000/v1/models"));

      // Jamais de faux positif success: true sur exception réseau ou HTTP non-ok
      const resLocalErr = await MVSProviders.testerConnexion({
        provider: "local",
        localSttUrl: "http://localhost:9999"
      });
      assert.equal(resLocalErr.success, false);

      const resLocal503 = await MVSProviders.testerConnexion({
        provider: "local",
        localSttUrl: "http://127.0.0.1:8001"
      });
      assert.equal(resLocal503.success, false);
      assert.equal(resLocal503.message, "HTTP 503");
    } finally {
      globalThis.fetch = fetchOriginal;
    }
  });
});

describe("3. Internationalisation (Parité des 6 langues & Zéro texte en dur)", () => {
  const LOCALES = ["en", "fr", "es", "pt", "de", "vi"];

  it("possède exactement les mêmes clés dans les 6 locales et aucune chaîne vide", () => {
    const dicEn = JSON.parse(
      fs.readFileSync(path.join(RACINE, "_locales/en/messages.json"), "utf8")
    );
    const clesRef = Object.keys(dicEn).sort();
    assert.ok(clesRef.length >= 60, "Le dictionnaire de référence doit être complet");

    for (const code of LOCALES) {
      const chemin = path.join(RACINE, `_locales/${code}/messages.json`);
      assert.ok(fs.existsSync(chemin), `Fichier manquant pour la locale ${code}`);
      const dic = JSON.parse(fs.readFileSync(chemin, "utf8"));
      const cles = Object.keys(dic).sort();

      assert.deepEqual(cles, clesRef, `Parité des clés rompue dans la locale '${code}'`);

      for (const cle of cles) {
        assert.ok(
          dic[cle] && typeof dic[cle].message === "string" && dic[cle].message.trim().length > 0,
          `Message vide pour la clé '${cle}' dans la locale '${code}'`
        );
      }
    }
  });

  it("couvre tous les attributs data-i18n* utilisés dans options.html", () => {
    const dicEn = JSON.parse(
      fs.readFileSync(path.join(RACINE, "_locales/en/messages.json"), "utf8")
    );
    const fichiersHtml = [
      path.join(RACINE, "options/options.html"),
      path.join(RACINE, "setup/setup.html")
    ];

    const regexAttr = /data-i18n(?:-[a-z-]+)?="([^"]+)"/g;
    for (const fichier of fichiersHtml) {
      const contenu = fs.readFileSync(fichier, "utf8");
      let match;
      while ((match = regexAttr.exec(contenu)) !== null) {
        const cle = match[1];
        assert.ok(
          Object.prototype.hasOwnProperty.call(dicEn, cle),
          `Clé i18n '${cle}' référencée dans ${path.basename(fichier)} mais absente de messages.json`
        );
      }
    }
  });
});

describe("4. Sécurité DOM, CSP & Garde-fou DEBUG (Règles 11, 12, 14)", () => {
  const fichiersJs = [
    "background.js",
    "mvs-providers.js",
    "compose/compose-injected.js",
    "options/options.js",
    "setup/setup.js"
  ];

  it("n'utilise jamais innerHTML, outerHTML, insertAdjacentHTML, eval, alert, confirm ou prompt", () => {
    const patternsInterdits = [
      /\.\s*innerHTML\b/,
      /\.\s*outerHTML\b/,
      /\.\s*insertAdjacentHTML\b/,
      /\beval\s*\(/,
      /\bnew\s+Function\s*\(/,
      /\b(?:window\.)?(?:alert|confirm|prompt)\s*\(/
    ];

    for (const rel of fichiersJs) {
      const src = fs.readFileSync(path.join(RACINE, rel), "utf8");
      for (const regex of patternsInterdits) {
        assert.equal(
          regex.test(src),
          false,
          `Pattern interdit ${regex} détecté dans ${rel}`
        );
      }
    }
  });

  it("maintient DEBUG = false dans tous les scripts", () => {
    const regexDebugTrue = /(?:const|let|var)?\s*DEBUG\s*=\s*true/;
    for (const rel of fichiersJs) {
      const src = fs.readFileSync(path.join(RACINE, rel), "utf8");
      assert.equal(
        regexDebugTrue.test(src),
        false,
        `DEBUG = true détecté dans ${rel}`
      );
    }
  });

  it("respecte le principe du moindre privilège pour les host_permissions et optional_host_permissions (M-13)", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(RACINE, "manifest.json"), "utf8"));
    const hosts = manifest.host_permissions || [];
    const optionalHosts = manifest.optional_host_permissions || [];
    const dataPerms = manifest.browser_specific_settings?.gecko?.data_collection_permissions?.required || [];

    assert.equal(hosts.includes("https://api.openai.com/*"), false, "api.openai.com ne doit pas figurer dans manifest.json");
    assert.equal(hosts.includes("https://api.groq.com/*"), false, "api.groq.com ne doit pas figurer dans manifest.json");
    assert.equal(hosts.includes("https://generativelanguage.googleapis.com/*"), true, "Gemini doit figurer dans host_permissions");
    assert.equal(hosts.includes("https://api.mistral.ai/*"), true, "Mistral doit figurer dans host_permissions");
    assert.equal(hosts.includes("http://localhost/*"), false, "localhost doit être dans optional_host_permissions");
    assert.equal(hosts.includes("http://127.0.0.1/*"), false, "127.0.0.1 doit être dans optional_host_permissions");

    assert.equal(optionalHosts.includes("*://*/*"), false, "*://*/* doit être retiré de optional_host_permissions");
    assert.equal(optionalHosts.includes("http://localhost/*"), true, "localhost doit figurer dans optional_host_permissions");
    assert.equal(optionalHosts.includes("http://127.0.0.1/*"), true, "127.0.0.1 doit figurer dans optional_host_permissions");

    assert.deepEqual(dataPerms, ["personalCommunications"]);
    assert.equal(manifest.commands?.["toggle-voice-scriber"]?.suggested_key?.default, "Alt+Shift+S");
    assert.equal(manifest.commands?.["toggle-voice-scriber"]?.suggested_key?.mac, "MacCtrl+Shift+S");
    assert.equal(manifest.version, "1.5.0", "La version du manifest doit être 1.5.0");
  });

  it("gère caretGemEnabled et les garde-fous d'audit dans background.js et compose-injected.js", () => {
    const bgSrc = fs.readFileSync(path.join(RACINE, "background.js"), "utf8");
    assert.ok(bgSrc.includes("caretGemEnabled: false"), "caretGemEnabled: false doit figurer dans CONFIG_DEFAUT");
    assert.ok(bgSrc.includes('localLlmUrl: ""'), "localLlmUrl doit être vide par défaut (F-01)");
    assert.equal(bgSrc.includes('openaiPreset: "mistral"'), false, "openaiPreset: mistral résiduel doit être purgé (M-14)");
    assert.ok(bgSrc.includes("compteurSessionId"), "sessionId requis dans demarrerSessionAudio (F-08)");
    assert.ok(bgSrc.includes("wsDegraded"), "wsDegraded requis pour la bascule REST après coupure WS (F-08)");
    assert.ok(bgSrc.includes("estPageInterne"), "estPageInterne requis pour cloisonner l'IPC (F-07)");
    assert.ok(bgSrc.includes('"BUSY"'), "BUSY doit figurer dans CODES_ERREURS_CONNUS (m-09)");
    assert.ok(bgSrc.includes("clearLastAudio"), "clearLastAudio requis pour purger la RAM audio (M-12)");

    const composeSrc = fs.readFileSync(path.join(RACINE, "compose/compose-injected.js"), "utf8");
    assert.ok(composeSrc.includes("let caretGemEnabled = false;"), "caretGemEnabled doit être déclaré dans compose-injected.js");
    assert.ok(composeSrc.includes("chargerPreferencesErgonomie"), "chargerPreferencesErgonomie doit être présent dans compose-injected.js");
    assert.ok(composeSrc.includes("appliquerVisibiliteGoutte"), "appliquerVisibiliteGoutte doit être présent dans compose-injected.js");
    assert.ok(composeSrc.includes(".mvs-floating-root.mvs-hidden"), "mvs-floating-root.mvs-hidden doit être présent dans les styles Shadow DOM");
    assert.equal(composeSrc.includes('setAttribute("tabindex", "-1")'), false, "Aucun bouton interactif ne doit avoir tabindex=-1 (F-04)");
    assert.equal(composeSrc.includes("document.body.focus()"), false, "Le renvoi forcé focusin -> body.focus() doit être supprimé (F-04)");
    assert.ok(composeSrc.includes("prefers-reduced-transparency"), "Fallback prefers-reduced-transparency requis (M-05)");
    assert.ok(composeSrc.includes("statusNoSpeech"), "Notice silence statusNoSpeech requise (M-19)");
  });
});

describe("5. Invariant Strict #1 & Stepper 5 Étapes (Setup & Gouvernance)", () => {
  it("sanctuarise l'Invariant Strict #1 dans AGENTS.md", () => {
    const agentsMd = fs.readFileSync(path.join(RACINE, "AGENTS.md"), "utf8");
    assert.ok(agentsMd.includes("INVARIANT STRICT #1"), "Invariant Strict #1 absent de AGENTS.md");
    assert.ok(agentsMd.includes("Gemini SMART = zéro prompt"), "Déclaration formelle Gemini SMART absente");
    assert.ok(agentsMd.includes("Interdiction de réintroduire le sélecteur de 3 modes"), "Interdiction du sélecteur de modes absente");
  });

  it("structure setup.html avec un Stepper strict à 5 étapes et un bac à sable interactif", () => {
    const setupHtml = fs.readFileSync(path.join(RACINE, "setup/setup.html"), "utf8");
    for (let i = 1; i <= 5; i++) {
      assert.ok(setupHtml.includes(`id="step-btn-${i}"`), `Indicateur d'étape ${i} manquant dans setup.html`);
      assert.ok(setupHtml.includes(`id="step-panel-${i}"`), `Panneau d'étape ${i} manquant dans setup.html`);
    }

    // Invariant Strict #1 : Dictée 1 passe native sans modes de style artificiels
    assert.ok(setupHtml.includes('data-i18n="smartBadgeTitle"'), "Badge Dictée 1-passe manquant");
    assert.ok(setupHtml.includes('id="setup-caret-gem-enabled"'), "Switch Goutte Vocale au repos manquant");
    assert.ok(!setupHtml.includes('id="setup-llm-modes-panel"'), "Les modes LLM résiduels ne doivent plus être présents");

    // Bac à sable interactif en étape 4
    assert.ok(setupHtml.includes('id="btn-demo-record"'), "Bouton d'enregistrement démo manquant");
    assert.ok(setupHtml.includes('id="demo-prompt-text"'), "Texte de la phrase test manquant");
    assert.ok(setupHtml.includes('id="demo-result-content"'), "Zone de résultat nettoyé manquante");

    // Clôture en étape 5
    assert.ok(setupHtml.includes('id="btn-finish-setup"'), "Bouton final de sauvegarde manquant");
  });

  it("applique la gestion 5 étapes et l'absence de modes LLM dans setup.js", () => {
    const setupJs = fs.readFileSync(path.join(RACINE, "setup/setup.js"), "utf8");
    assert.ok(setupJs.includes("totalEtapes = 5"), "setup.js doit configurer totalEtapes = 5");
    assert.ok(!setupJs.includes("setup-llm-modes-panel"), "setup.js ne doit plus manipuler panelLlmModes");
    assert.ok(setupJs.includes("switchCaretGem"), "setup.js doit piloter switchCaretGem");
  });
});

describe("6. Piste 1 + Piste 2 — Fiabilisation Live, Garde RMS & sourceText (Gemini)", () => {
  it("valide les plafonds UTF-8 REST (64 KiB) et Live (30 KiB) sans troncature silencieuse", () => {
    assert.deepEqual(MVSProviders.normaliserSourceTextGemini(""), { texte: "", tropLong: false });
    assert.deepEqual(
      MVSProviders.normaliserSourceTextGemini("  Premier.\n\nSecond.  "),
      { texte: "Premier.\n\nSecond.", tropLong: false }
    );
    assert.deepEqual(
      MVSProviders.normaliserSourceTextGemini("é".repeat(15361), MVSProviders.MAX_OCTETS_SOURCE_TEXT_LIVE),
      { texte: "", tropLong: true }
    );
    assert.deepEqual(
      MVSProviders.normaliserSourceTextGemini("a".repeat(65537), MVSProviders.MAX_OCTETS_SOURCE_TEXT_REST),
      { texte: "", tropLong: true }
    );
  });

  it("injecte conditionnellement sourceText dans construireSetupGeminiLive", () => {
    const sans = MVSProviders.construireSetupGeminiLive();
    assert.equal("sourceText" in sans.setup.inputAudioTranscription, false);

    const avec = MVSProviders.construireSetupGeminiLive({ sourceText: "Bonjour à reformater." });
    assert.equal(avec.setup.inputAudioTranscription.sourceText, "Bonjour à reformater.");

    const tropLong = MVSProviders.construireSetupGeminiLive({ sourceText: "a".repeat(31000) });
    assert.equal("sourceText" in tropLong.setup.inputAudioTranscription, false);
  });

  it("détecte le refus conversationnel anglais uniquement hors mode retouche", () => {
    const refus = "I'm sorry, but I don't have any previous text to work with. Please provide the text you would like me to edit or continue.";
    assert.equal(MVSProviders.estRefusConversationnelSansSource(refus, false), true);
    assert.equal(MVSProviders.estRefusConversationnelSansSource(refus, true), false);
    assert.equal(MVSProviders.estRefusConversationnelSansSource("Bonjour Fred.", false), false);
  });

  it("injecte audioTranscriptionConfig.sourceText en REST, lève SELECTION_TOO_LONG et filtre le refus sans source", async () => {
    const fetchOrig = globalThis.fetch;
    let payloadCapture = null;
    try {
      globalThis.fetch = async (_url, init) => {
        payloadCapture = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ audioTranscription: { text: "Paragraphe 1.\n\nParagraphe 2." } }] } }]
          })
        };
      };

      const res = await MVSProviders.transcrire(
        { provider: "gemini", geminiApiKey: "AIzaTestKey", geminiModel: "gemini-transcribe-1" },
        "UklGRiQAAABXQVZF",
        "audio/webm",
        "natural",
        { sourceText: "Texte à structurer en deux paragraphes." }
      );
      assert.equal(res.text, "Paragraphe 1.\n\nParagraphe 2.");
      assert.equal(
        payloadCapture.generationConfig.audioTranscriptionConfig.sourceText,
        "Texte à structurer en deux paragraphes."
      );

      await assert.rejects(
        () =>
          MVSProviders.transcrire(
            { provider: "gemini", geminiApiKey: "AIzaTestKey", geminiModel: "gemini-transcribe-1" },
            "UklGRiQAAABXQVZF",
            "audio/webm",
            "natural",
            { sourceText: "x".repeat(65537) }
          ),
        { message: "SELECTION_TOO_LONG" }
      );

      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    audioTranscription: {
                      text: "I'm sorry, but I don't have any previous text to work with."
                    }
                  }
                ]
              }
            }
          ]
        })
      });
      const resRefus = await MVSProviders.transcrire(
        { provider: "gemini", geminiApiKey: "AIzaTestKey", geminiModel: "gemini-transcribe-1" },
        "UklGRiQAAABXQVZF",
        "audio/webm",
        "natural"
      );
      assert.deepEqual(resRefus, { success: true, text: "" });
    } finally {
      globalThis.fetch = fetchOrig;
    }
  });

  it("supprime l'ingestion sc.modelTurn et active la garde RMS + pre-wrap côté Thunderbird", () => {
    const bgSrc = fs.readFileSync(path.join(RACINE, "background.js"), "utf8");
    const bgSansCommentaires = bgSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    const composeSrc = fs.readFileSync(path.join(RACINE, "compose/compose-injected.js"), "utf8");

    assert.equal(bgSansCommentaires.includes("sc.modelTurn"), false, "sc.modelTurn ne doit plus être ingéré dans background.js");
    assert.ok(bgSrc.includes("SEUIL_RMS_PAROLE"), "La garde RMS locale doit être active dans background.js");
    assert.ok(bgSrc.includes("sessionAudio.texteValideLive = segmentPropre;"), "SMART doit remplacer le buffer cumulatif");
    assert.ok(composeSrc.includes('whiteSpace = "pre-wrap"'), "Les sauts de paragraphes live doivent être préservés");
    assert.ok(composeSrc.includes("statusEditingSelection"), "Le libellé statusEditingSelection doit être consommé");
    assert.ok(composeSrc.includes("errorSelectionTooLong"), "Le libellé errorSelectionTooLong doit être mappé");
    assert.ok(
      composeSrc.includes("e.ctrlKey && !e.altKey && !e.metaKey"),
      "Sur macOS, seul Control+Shift (MacCtrl+Shift) doit déclencher la dictée (libération de Option+Shift+S)"
    );
  });

  it("gère la notice ponctuelle macOS de mise à jour, l'anti-rebond 500 ms et la parité 190 clés", () => {
    const bgSrc = fs.readFileSync(path.join(RACINE, "background.js"), "utf8");
    const composeSrc = fs.readFileSync(path.join(RACINE, "compose/compose-injected.js"), "utf8");

    // 1. Extraction et exécution isolée de estVersionStrictementInferieure
    const matchFn = bgSrc.match(/function estVersionStrictementInferieure\([\s\S]*?\n\}/);
    assert.ok(matchFn, "La fonction estVersionStrictementInferieure doit exister dans background.js");
    const estVersionStrictementInferieure = vm.runInNewContext(`(${matchFn[0]})`);
    assert.equal(estVersionStrictementInferieure("1.4.3", "1.5.0"), true);
    assert.equal(estVersionStrictementInferieure("1.5.0", "1.5.0"), false);
    assert.equal(estVersionStrictementInferieure("1.5.1", "1.5.0"), false);
    assert.equal(estVersionStrictementInferieure("1.10.0", "1.5.0"), false);
    assert.equal(estVersionStrictementInferieure("", "1.5.0"), false);

    // 2. Gardes onInstalled macOS dans background.js
    assert.ok(bgSrc.includes('details.reason === "update"'), "onInstalled doit gérer details.reason === 'update'");
    assert.ok(bgSrc.includes("getPlatformInfo"), "onInstalled doit vérifier la plateforme macOS");
    assert.ok(bgSrc.includes("commands.getAll"), "onInstalled doit respecter un raccourci personnalisé existant");
    assert.ok(bgSrc.includes("macShortcutNoticePending"), "onInstalled doit poser macShortcutNoticePending");
    assert.ok(bgSrc.includes("macShortcutNoticeShownOnce"), "onInstalled doit poser macShortcutNoticeShownOnce");

    // 3. Anti-rebond 500 ms, notice Shadow DOM et liberté Command+Shift+S dans compose-injected.js
    assert.ok(composeSrc.includes("DELAI_ANTIREBOND_BASCULE_MS = 500"), "L'anti-rebond de 500 ms doit être défini");
    assert.ok(composeSrc.includes("macShortcutNoticePending"), "compose-injected.js doit lire/acquitter macShortcutNoticePending");
    assert.ok(composeSrc.includes('t("macShortcutUpdateNotice")'), "La notice doit utiliser la clé i18n macShortcutUpdateNotice");
    assert.ok(composeSrc.includes('t("btnDismissNotice")'), "Le bouton doit utiliser la clé i18n btnDismissNotice");
    const matchModif = composeSrc.match(/const matchModificateurs\s*=[\s\S]*?;/);
    assert.ok(matchModif, "matchModificateurs doit être présent");
    assert.ok(
      matchModif[0].includes("e.ctrlKey && !e.altKey && !e.metaKey"),
      "matchModificateurs ne doit pas intercepter Command+Shift+S (e.metaKey)"
    );

    // 4. Parité stricte des 6 locales (190 clés)
    const langues = ["en", "fr", "es", "pt", "de", "vi"];
    const refKeys = Object.keys(
      JSON.parse(fs.readFileSync(path.join(RACINE, "_locales/en/messages.json"), "utf8"))
    ).sort();
    assert.equal(refKeys.length, 190, `Attendu 190 clés i18n, trouvé ${refKeys.length}`);
    assert.ok(refKeys.includes("macShortcutUpdateNotice"));
    assert.ok(refKeys.includes("btnDismissNotice"));

    for (const lang of langues) {
      const data = JSON.parse(
        fs.readFileSync(path.join(RACINE, `_locales/${lang}/messages.json`), "utf8")
      );
      const cles = Object.keys(data).sort();
      assert.deepEqual(cles, refKeys, `Parité i18n rompue pour la locale ${lang}`);
      assert.ok(data.macShortcutUpdateNotice.message.length > 0);
      assert.ok(data.btnDismissNotice.message.length > 0);
    }
  });
});

