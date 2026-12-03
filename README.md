# ClipScript — copie de travail

Cette copie reprend les fichiers présents dans `clipscript.zip` reçu le 2 décembre 2026.

## Contenu
- `index.html` : application web avec les onglets Créer, Adapter, Vidéo, Historique, Crédits et Réglages.
- `api/generate.js` : génération de scripts avec Gemini.
- `api/adapt.js` : adaptation des textes pour TikTok, Reels, YouTube Shorts et X.
- `api/mint.js` et `api/redeem.js` : création et activation des codes de crédits.
- `manifest.json`, `sw.js`, `icon-192.png`, `icon-512.png` : installation PWA.

## Lancer / déployer
L'interface peut être ouverte localement, mais les fonctions IA et l'activation des codes appellent `/api/...` et nécessitent un hébergement compatible avec les fonctions serverless, par exemple Vercel.

Sur Vercel, définir au minimum :
- `GEMINI_API_KEY`
- `CODE_SECRET`
- `ADMIN_KEY`

Optionnel pour empêcher la réutilisation des codes :
- `UPSTASH_REDIS_REST_URL`
- `UPSTASH_REDIS_REST_TOKEN`

`WHATSAPP`, `CONTACT_EMAIL` et les liens de paiement sont à renseigner dans la section de configuration en haut du script de `index.html`. Ne place jamais les clés secrètes dans `index.html`.

## Limites connues de cette version source
- Le solde des crédits est conservé dans `localStorage` côté navigateur : ce n'est pas un portefeuille sécurisé ni un compte utilisateur synchronisé.
- La protection anti-réutilisation des codes n'est effective que si Upstash Redis est configuré.
- La voix off proposée dans l'interface utilise la synthèse vocale du navigateur et n'est pas incorporée au fichier vidéo.
- L'export vidéo repose sur `MediaRecorder`; le format obtenu dépend du navigateur et de l'appareil. La compatibilité MP4 n'est pas garantie.
- Les fichiers ont été inspectés, mais cette copie n'a pas encore été déployée ni testée en conditions réelles sur Vercel ou sur un téléphone.
