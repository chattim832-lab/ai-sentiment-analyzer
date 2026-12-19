// 1. Chargement des outils
require('dotenv').config();
const express = require('express');

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || 'gemini-4-hydrogen';

const MAX_CARACTERES = 5000;     // longueur maximale du texte
const DELAI_MAX_MS = 30000;      // 30 secondes maximum pour Gemini

// 2. Vérification de la clé au démarrage
if (!API_KEY) {
  console.error('❌ GEMINI_API_KEY manquante dans le fichier .env');
  process.exit(1);
}

// 3. Configuration du serveur
app.use(express.json({ limit: '100kb' }));
app.use(express.static('public'));

// 4. Notre route : POST /api/analyze
app.post('/api/analyze', async (req, res) => {
  const { text } = req.body || {};

  // --- Validation des données reçues ---
  if (typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'Le texte est vide.' });
  }
  if (text.length > MAX_CARACTERES) {
    return res.status(413).json({
      error: `Texte trop long (${text.length} caractères). Maximum autorisé : ${MAX_CARACTERES}.`
    });
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;

  const body = {
    systemInstruction: {
      parts: [{
        text: "Tu es un analyseur de sentiments. Analyse le texte fourni par l'utilisateur " +
              "et détermine s'il est positif, négatif ou neutre. " +
              "Donne une explication courte (une ou deux phrases, en français) " +
              "et liste les mots ou expressions qui justifient ce sentiment. " +
              "Si le texte est purement informatif, réponds neutre avec une liste de mots vide."
      }]
    },
    contents: [
      { role: 'user', parts: [{ text: text }] }
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          sentiment:   { type: 'STRING', enum: ['positif', 'négatif', 'neutre'] },
          explication: { type: 'STRING' },
          mots_cles:   { type: 'ARRAY', items: { type: 'STRING' } }
        },
        required: ['sentiment', 'explication', 'mots_cles']
      },
      thinkingConfig: {
        thinkingLevel: 'low'      // réflexion légère = réponse plus rapide
      }
    }
  };

  // --- Limite de temps : on annule la requête après 30 s ---
  const controleur = new AbortController();
  const minuteur = setTimeout(() => controleur.abort(), DELAI_MAX_MS);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': API_KEY
      },
      body: JSON.stringify(body),
      signal: controleur.signal
    });

    const data = await response.json();

    // --- Erreurs renvoyées par Gemini ---
    if (!response.ok) {
      console.error(`Erreur Gemini (${response.status}) :`, data.error?.message || data);

      if (response.status === 429) {
        return res.status(429).json({ error: 'Trop de requêtes vers le service Gemini. Réessayez dans une minute.' });
      }
      if (response.status >= 500) {
        return res.status(503).json({ error: 'Le service Gemini est momentanément indisponible. Réessayez plus tard.' });
      }
      return res.status(502).json({ error: 'Le service Gemini a renvoyé une erreur.' });
    }

    // --- Lecture et vérification de la réponse ---
    const answer = data.candidates?.[0]?.content?.parts?.[0]?.text;

    let result;
    try {
      result = JSON.parse(answer);
    } catch {
      console.error('Réponse non JSON :', answer);
      return res.status(502).json({ error: 'Réponse inattendue du service Gemini.' });
    }

    if (!['positif', 'négatif', 'neutre'].includes(result.sentiment)) {
      console.error('Sentiment inconnu :', result);
      return res.status(502).json({ error: 'Réponse inattendue du service Gemini.' });
    }

    res.json(result);

  } catch (err) {
    if (err.name === 'AbortError') {
      console.error('Délai dépassé');
      return res.status(504).json({ error: 'Le service Gemini a mis trop de temps à répondre. Réessayez.' });
    }
    console.error('Erreur réseau :', err.message);
    res.status(503).json({ error: 'Impossible de contacter le service Gemini.' });
  } finally {
    clearTimeout(minuteur);
  }
});

// 5. Gestion d'un JSON mal formé envoyé par le client
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Format JSON invalide.' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Requête trop volumineuse.' });
  }
  console.error(err);
  res.status(500).json({ error: 'Erreur interne du serveur.' });
});

// 6. Démarrage
app.listen(PORT, () => {
  console.log(`✅ Serveur démarré : http://localhost:${PORT} (modèle : ${MODEL})`);
});