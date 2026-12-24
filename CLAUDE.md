# CLAUDE.md — Régie LED (Bennani Events)

Guide pour Claude Code dans ce dépôt. **Règle n° 1 : ce fichier s'améliore à chaque session.** Dès qu'un point bloque,
qu'une hypothèse se révèle fausse, qu'une vérification manque ou qu'une meilleure façon de faire apparaît, ajoute une ligne
dans « Leçons apprises » (date, ce qui s'est passé, la règle à suivre désormais) — dans la même session, sans attendre
qu'on le demande. Corrige ou supprime une leçon devenue fausse. Garde le fichier court : le détail fonctionnel est dans
le README.

## Le projet

Logiciel de régie pour murs LED, « comme Resolume mais simplifié » : grille de clips (vidéos, images, textes, horloge,
compte à rebours, caméra, fenêtre capturée, PowerPoint en direct, effets), conducteur, scènes, mapping en formes libres,
sorties multiples, Scène 3D. Utilisateur : Mehdi (Bennani Events, Maroc), opérateur événementiel, pas développeur.
Interface, commentaires et messages **en français**, ton simple et concret (il lit sur son téléphone, souvent en régie).

- `serve.js` : serveur local sans dépendance (port 4400 en navigateur, 4410 dans l'app), API `/api/*`, `data/` et `media/`.
- `index.html` + `js/app.js` (régie, ~4000 lignes, vanilla, DOM en chaînes HTML) ; `output.html` + `js/output.js` (sortie).
- `js/engine.js` (WebGL2 : composition, calques, transitions, mapping, effets), `js/sources.js` (vidéos, textes, effets…),
  `js/model.js` (modèle du show + `normalizeShow`, testé), `js/mapping.js` (onglet Mapping), `js/stage3d.js` (Scène 3D).
- `electron/` : application de bureau (main.js : réglages, GPU, menus, mises à jour, journal), `tools/` : pilotes
  PowerPoint/Office (AppleScript Mac, PowerShell Windows).
- Régie et sortie communiquent par `BroadcastChannel('regie-led')` ; tout nouveau champ du show doit être normalisé dans
  `normalizeShow` (sinon perdu ou cassé au rechargement), et la sortie ne doit dépendre que de ce qu'elle reçoit.

## Commandes

```bash
npm test                      # tests du modèle et du serveur local (tests/*.test.js, node --test)
npm run gates                 # quality gates rapides : syntaxe, lint ESLint, tests + couverture, sécurité Electron
npm run package:dir -- --mac --arm64 && npm run e2e   # app empaquetée + tests de bout en bout (Playwright, dossiers temporaires)
node serve.js [port]          # version navigateur, http://localhost:4400 (Chrome)
npm run electron              # application de bureau sur le code du dossier
```

Quality gates (détail, seuils, conduite en cas d'échec : `docs/quality-gates.md`) : workflow « Quality gates » sur chaque
PR et push sur `main`, sur Linux, Mac et Windows. `main` est protégée : **plus de push direct**, tout passe par une PR
dont le contrôle `quality-gate` est vert.

## Vérifier un changement (obligatoire avant de dire « c'est fait »)

1. `npm run gates` (syntaxe + lint + tests) ; si la régie ou Electron est touché, aussi `npm run e2e` sur l'app empaquetée.
2. **Jamais sur les vraies données de Mehdi** : `data/` de ce dossier et `~/Documents/Régie LED/` sont réels. Tester sur une
   **copie** dans le scratchpad (rsync du dossier sans `node_modules`, `media` copié, `data/show.json` adapté), servie sur un
   port libre (4404…) via une entrée de `.claude/launch.json` **de ce dossier** (exclu de git par `.git/info/exclude` sur ce
   Mac ; une session ouverte dans bennani-events-app lit celui de ce projet-là), ouverte dans le navigateur intégré.
   Recopier les fichiers modifiés dans la copie après chaque correction, puis recharger (`localStorage.removeItem('regieLed.state')`
   si le show de la copie a été réécrit à la main).
3. Exercer le vrai parcours (clic, glisser, saisie), lire la console, et **regarder** le rendu (capture / zoom) : un rendu
   WebGL peut être faux sans aucune erreur.
4. Mehdi peut cliquer dans le même onglet de test : vérifier l'état avant de conclure, et remettre la copie propre après.
5. L'app installée sur le Mac (Régie LED ouverte) bloque un `npm run electron` (une seule instance) : ne pas la fermer.

## Publier une bêta (seulement quand Mehdi le demande)

Version dans `package.json` **et** `package-lock.json` (racine + `packages[""]`), commit (auteur `mbennani.events@gmail.com`,
message « Bêta x.y.z-beta.N : … » + liste des nouveautés) **sur une branche**, PR, attendre `quality-gate` vert
(`~/.local/bin/gh pr checks --watch`), fusionner (`gh pr merge --squash`), puis `git tag vX.Y.Z-beta.N` **sur le commit de
main** et push du tag (réessayer s'il échoue « missing necessary objects »). Le workflow « Publier une version » refuse un
tag hors de `main` ou différent de `package.json`, repasse toutes les gates, contrôle les 12 fichiers et `latest*.yml`.
Le suivre (`~/.local/bin/gh run watch`), puis donner les liens directs. Version stable (sans « beta ») : refusée tant que
l'app n'est pas signée Apple + Windows.
`gh` est dans `~/.local/bin/gh` (hors PATH).

## Diagnostiquer un PC

Mehdi envoie des **journaux** (`data/journaux/*.jsonl`, panneau Santé → « Fichier à envoyer » : zip avec journaux, `problemes/`, show) et des vidéos par
WhatsApp. Lire d'abord la ligne `ordinateur` (GPU, `gpuStatus.video_decode`, écrans + Hz, réglages), puis les `mesure`
(fps / late / drop par sortie, cpu, batterie) et les `video`/`sante`. Pour une vidéo : extraire des images avec AVFoundation
(script Swift, ffmpeg absent du Mac) et faire une planche contact.

## Leçons apprises

- **2026-11-14 — Décodage vidéo Windows.** Forcer le décodage processeur (choisi pour le gel du Lenovo à carte NVIDIA)
  ruinait un PC à puce Intel seule (HP : 24 i/s, images perdues). Règle : un réglage de compatibilité ne doit jamais
  devenir le défaut pour toutes les machines ; décider selon le matériel détecté (`hwDecodeAuto`) et laisser le menu forcer.
- **2026-11-14 — Fausses alertes Santé.** La cible d'images/s était déduite des mesures, sans regarder la fréquence de
  l'écran (30 Hz) ; le PC était aussi sur batterie. Règle : interpréter une mesure avec son contexte matériel (Hz, batterie).
- **2026-11-14 — Écrans en forme dans la 3D.** Une nouvelle vue doit respecter toutes les propriétés existantes des zones
  (forme, coins libres, rotation) : le losange s'affichait dans son carré. Avant de livrer une vue, la tester avec une zone
  de chaque forme.
- **2026-11-15 — Écrans qui se chevauchent dans le même plan** (z-fighting → « carreaux »). Règle : en 3D, tout objet
  coplanaire avec un autre reçoit un léger décalage déterministe.
- **2026-11-15 — Une donnée saisie n'est pas la donnée actuelle.** La 3D lisait la largeur saisie (`z.pw`, 4 m) alors que la
  zone avait été rétrécie depuis (894 px). Règle : toujours dériver des valeurs actuelles (pixels × pitch) et signaler
  l'écart avec la saisie au lieu de la croire.
- **2026-11-15 — Ne pas rogner en silence.** Le Mapping rognait une zone trop grande pour la composition ; Mehdi ne
  comprenait plus ses tailles. Règle : agrandir le conteneur (composition) ou prévenir clairement, jamais réduire sans le dire.
- **2026-11-15 — Expliquer le modèle avant les boutons.** Mehdi bloquait sur « qu'est-ce que la composition ». Règle : quand
  il hésite, donner d'abord la règle simple (composition = le mur vu de face ; sortie HDMI = ce que le câble transporte),
  avec ses chiffres à lui, puis seulement l'outil.
- **2026-11-15 — Commandes shell avec `$$`.** Un script contenant `$$` (sélecteurs JS) a été refusé par le contrôle de
  sécurité du shell. Règle : écrire les patchs Python/JS dans un fichier du scratchpad et l'exécuter, plutôt qu'en heredoc.
- **2026-11-15 — Test lancé sur les vraies données.** Pour vérifier le masque des cadres, la régie a été servie depuis ce
  dossier (port 4400) et un clip de test a été enregistré dans le vrai `data/show.json` (retiré ensuite). Règle : lire ce
  fichier **avant** d'ouvrir la régie, et ne jamais démarrer l'entrée `regie-led` (4400) pour tester : toujours une copie.
- **2026-11-15 — Ajouter « en masse » sans demander.** Le pack d'effets lumière versait 29 clips d'un coup dans la
  médiathèque ; Mehdi a trouvé ça envahissant. Règle : tout ajout de plusieurs éléments passe par une fenêtre de choix,
  rien de coché au départ. Au passage : une classe CSS de ligne (`.pick`) posée aussi sur la fenêtre la mettait en ligne ;
  styler une ligne par son conteneur (`.pick-list .pick`).
- **2026-11-15 — Tests de bout en bout sans toucher aux vraies données.** L'app lit `REGIE_LED_PROFILE` (profil, donc verrou
  d'instance unique) et `REGIE_LED_DIR` (shows/médias). Règle : tout test qui lance Electron passe ces deux variables vers un
  dossier temporaire ; ainsi il tourne même avec l'app installée ouverte. Le show n'est écrit qu'après une modification
  (pas au premier lancement) : pour tester l'enregistrement, faire une vraie action (« ＋ Calque »).
- **2026-11-16 — Journal muet pendant 3 h.** Les journaux Lenovo/HP s'arrêtaient après 3–6 min, mais une photo du panneau
  Santé montrait la régie active à 17h30 : les envois au serveur local se perdaient (cause non reproduite sur Mac). J'avais
  d'abord conclu à la veille. Règle : un trou dans un journal n'est pas une preuve d'arrêt ; lire les lignes `trou`, `systeme`, `journal`, `sante-detail` (panneau Santé complet, toutes les 30 s) et `message`.
  Mehdi ne veut plus envoyer de photos : tout ce qu'il voit à l'écran doit être dans le journal. Journal écrit par IPC dans l'app.
- **2026-11-21 — HP : la sortie n'était pas sur la télé.** Le journal disait « 1600×900, pas en plein écran » : la sortie
  s'ouvrait en fenêtre sur l'écran du PC, par-dessus la régie. Règle : avant d'accuser la puissance, vérifier dans le journal
  où la sortie s'est ouverte (ligne `systeme` « sortie … ouverte »), la réserve des vidéos qui « attendent » (≈0 s = disque ou
  OneDrive, plusieurs s = décodage) et la taille des images (une 8000×4000 a figé la sortie à 1 image/s).
- **2026-11-21 — « Ça marche dans OBS ».** Sur le HP, le décodage processeur était pire (30 i/s, processeur à 83 %) que la
  puce Intel, et les attentes des vidéos restaient. OBS lit chaque vidéo une fois ; la régie la lisait 2 à 3 fois (sortie +
  aperçus). Règle : sur un PC juste, alléger d'abord la régie (aperçus), jamais la sortie ; tester à 1536 px de large (portable
  Windows à 125 %) : la barre du haut y débordait et cachait « Ouvrir la sortie ».
- **2026-12-04 — Affiches la tête en bas dans Préparation.** La réduction des grandes images (bêta 20) passait par
  `createImageBitmap`, et WebGL ignore `UNPACK_FLIP_Y` pour une ImageBitmap : seuls les aperçus (images réduites) étaient
  retournés, la sortie non. Règle : une ImageBitmap envoyée à WebGL se retourne à sa création (`imageOrientation: 'flipY'`) ;
  tester tout changement d'envoi de texture en lisant un pixel (`readPixels`) avec une image haut/bas de couleurs différentes,
  dans la sortie **et** dans un aperçu.
- **2026-12-04 — GitHub sans Mac pendant un show.** La gate G4 Mac est restée 3 fois sans machine (« not acquired by Runner »,
  annulée à 15 min), donc pas de publication du tout. Règle : ne pas relancer en boucle ; lire l'annotation du job, et si c'est
  la capacité GitHub, publier en deux fois (`gh workflow run release.yml --ref <tag> -f systemes=windows`, puis `systemes=mac`).
- **2026-12-04 — Même vidéo dans 5 zones = 5 décodages.** Mehdi met une copie du clip dans chaque zone (il ne veut pas d'une
  vidéo étalée sur le calque). Le moteur indexait les sources par clip : HP à 30 i/s. Désormais les sources sont indexées par
  « id de source » (`rt.cur.sid`) et une vidéo aux mêmes réglages lancée au même instant est partagée (`launch`, `shareKey`).
  Règle : tout code qui cherche la source d'un calque passe par `rt.cur.sid`, jamais `sources.get(clipId)`. Au passage, les
  « saccades » étaient mesurées avec `performance.now()` dans la boucle (fausses alertes à 60 i/s) : utiliser l'heure du rAF.
- **2026-12-04 — Convertisseur livré dans l'app (bêta 22).** ffmpeg-static ne contient que le binaire de la machine qui
  construit : l'app Mac Intel construite sur Apple Silicon aurait eu un ffmpeg arm64. Règle : `electron/beforePack.cjs` prépare
  le binaire de la cible, `afterPack.cjs` vérifie son architecture (`lipo`) ; rien ne se convertit tant qu'une sortie est
  ouverte, l'original n'est jamais touché. En e2e, envoyer l'état à la sortie par `BroadcastChannel` depuis la régie plutôt que
  de simuler un double-clic (les outils de test cliquent parfois à côté ; le double-clic de la médiathèque marche bien).
- **2026-12-04 — Le rangement effaçait la conversion en cours.** Sur le Mac GitHub (lent), `tidy()` lancé 3 s après le
  démarrage supprimait le fichier temporaire d'une conversion déjà commencée. Invisible sur un Mac rapide. Règle : tout
  nettoyage de dossier épargne le travail en cours ; quand un test ne passe qu'en CI, faire afficher l'état complet dans
  l'erreur avant de chercher (« absente » a donné la cause en un run). Remarque CodeQL déjà connue sur `main` : ne pas
  réécrire la ligne signalée, sinon elle revient comme nouvelle alerte et bloque la fusion.
- **2026-12-16 — Version d'essai avant bêta.** Mehdi veut essayer avant de publier. Règle : `npm run package:dir`, copier l'app et une
  copie de `~/Documents/Régie LED` dans le scratchpad, lancer avec `REGIE_LED_PROFILE` / `REGIE_LED_DIR` ; il a ainsi ses vrais clips sans risque.
- **2026-12-16 — Nouveau champ du show oublié dans `defaultShow`.** `normalizeShow(null)` rend `defaultShow()` sans le compléter : un show
  neuf n'avait pas `quick` et la régie ne s'ouvrait plus. Règle : tout nouveau champ va dans `normalizeShow` **et** `defaultShow`.
- **2026-12-16 — Jauge de marge : essayer avec une vraie charge.** Les tests unitaires passaient, mais l'essai réel (0 à 16 vidéos 4K60) a
  montré que la batterie écrasait tout et qu'ouvrir la sortie donnait une fausse alerte. Règle : calibrer un indicateur en montant la
  charge jusqu'à la panne. Seuils de décodage estimés sur M3 Max : à revoir avec un journal du HP (`marge`, `gpuMs`, `vids`).
- **2026-12-16 — Bouton « ⚑ Problème ».** Un journal sans l'instant du bug ni image oblige à deviner. Règle : commencer l'analyse par les lignes
  `probleme` et le dossier `problemes/<id>/` (photos d'avant, vidéo d'après). Ne jamais filmer en permanence (charge = saccades), et ne jamais
  mettre ce zip sur GitHub (dépôt public). La vidéo est à 15 i/s : elle montre une image fausse ou figée, pas les saccades fines (voir `mesure`).
- **2026-12-16 — Télécommande Wi-Fi.** Règles : ne jamais ouvrir `serve.js` au réseau (seul `remote.js`, liste fermée d'ordres, code) ; un ordre à
  distance est précis et daté (« éteins », refusé après 3 s), jamais « bascule » ; toute connexion permanente de la régie passe par `127.0.0.1`
  et non `localhost` (Chrome : 6 connexions par adresse, il en faut pour les vidéos). Nouvel ordre : `cleanOrder` + `remoteRun` + un test.
- **2026-12-16 — Tests verts mais 11 défauts.** Une relecture indépendante du diff avant la bêta 23 a trouvé des changements du mur par surprise
  (sortie vidée avant de savoir si l'action était possible, clip effacé alors qu'il était à l'antenne, ordres accumulés pendant une fenêtre de
  question). Règles : relecture indépendante avant toute bêta ; décider AVANT de modifier `live` ; ne jamais supprimer un clip encore à la sortie ;
  tester ce que la sortie reçoit (`BroadcastChannel`, message `state`), pas seulement les classes CSS de la régie.
- **2026-12-16 — Serveur fantôme.** Port 4410 pris → `startServer` appelé deux fois : le premier, refusé, gardait ses minuteries et effaçait la
  copie de vidéo en cours (« illisible, absente », seulement quand une autre Régie LED était ouverte). Règle : `startServer` ne programme rien
  et n'écrit rien avant `listen` réussi. Un test « capricieux » a une cause : lire `~/Library/Logs/Régie LED/regie-led.log` avant de relancer.
- **2026-12-16 — ⚑ muet sur un PC qui rame.** Vert sur le Mac, rouge sur le Windows de GitHub : à 1–2 images/s, `canvas.toBlob` attend un moment
  calme qui ne vient jamais, et la vidéo attendait derrière les photos : aucune preuve, justement quand il en faut. Règle : essayer tout outil de
  diagnostic sur une sortie volontairement ralentie (test « une sortie qui rame »). Ne pas relancer un test rouge en CI sans l'avoir reproduit.
- **2026-12-16 — Alertes CodeQL sur `app.js`.** Ajouter une ligne dans un rendu fait revenir d'anciennes alertes comme nouvelles. Règle : lire le
  trajet complet (`gh api …/code-scanning/analyses/<id>` en `application/sarif+json`) et valider la donnée à l'entrée (ici la caméra glissée),
  ne jamais masquer l'alerte ni contourner la protection.
- **2026-12-17 — Banc d'essai 30 vidéos 4K (`docs/banc-essai.md`).** La régie décodait les vidéos du mur une 2e fois pour ses aperçus : le mur
  n'en recevait plus que 40 %. Règle : tester une scène lourde en comptant les images vraiment décodées par vidéo
  (`getVideoPlaybackQuality`), comparées à une page nue ; les images/s de la sortie restent belles pendant que les vidéos rament.
- **2026-12-17 — Relire une image WebGL bloque.** `readPixels`, tampon + fence, `VideoFrame.copyTo` : 30 ms d'attente chacun dans la sortie. Règle :
  toute copie du mur part dans un fil séparé (`mirror-worker.js`, 0,1 ms), et tout ajout dans la sortie se mesure avant / après.
- **2026-12-17 — Santé.** Pertes d'images à vitesse 2× ≠ manque de puissance ; 80 images/s sur un écran 120 Hz = fluide ; un PC bloqué à 30 depuis
  l'ouverture paraissait « fluide » (référence tirée de ses propres mesures). Règle : seuils dans `js/health.js`, chaque fausse alerte ou panne
  manquée devient un cas de `tests/health.test.js` (un vrai journal y est rejoué), et le texte n'accuse jamais un autre logiciel sans preuve.
- **2026-12-17 — Un message cachait les clips.** L'alerte rouge avalait les clics sur la grille pendant 7 s. Règle : un message ne capte jamais
  la souris ; un « clic impossible » dans un essai est d'abord un bug de la régie à chercher, pas un essai capricieux.
- **2026-12-17 — Quatre sorties = quatre fois toutes les vidéos.** Une sortie « zone » ou « retour » décodait tout le mur pour n'en montrer qu'un
  clip. Règle : `eng.only` + `skipped()` ; toute source ouverte hors de `launch` passe par `sourceOf` (sinon elle ne démarre pas au bon endroit).
  Le moteur de la régie dessine plusieurs sorties par image dans l'onglet Outputs : penser à ce cas pour tout ce qui compte les images.
  Avant une bêta, lancer aussi `node scripts/banc-sorties.mjs`.
- **2026-12-17 — 428 vraies vidéos de Mehdi : une 720p attendait 10 s.** Les essais avec des 4K fabriquées ne le voyaient pas : 9 vidéos par scène
  sur deux sorties remplissaient les 6 connexions de Chromium (`ignore-connections-limit` dans `main.js` règle l'app ; Chrome seul garde la limite).
  Règle : essayer aussi avec beaucoup de fichiers ordinaires ; devant un démarrage lent, mesurer d'abord l'attente avant l'envoi (CDP, `timing.sendStart`).
  Un compteur ajouté pour diagnostiquer peut se tromper (réponses déjà fermées comptées ouvertes) : le vérifier avant de conclure.
- **2026-12-17 — Windows de GitHub = pas de carte graphique** (« Microsoft Basic Render Driver »). Essais lourds rouges : la bêta 23 y calait aussi
  (9 vidéos 360p : 0 à 4 i/s par vidéo ; nouvelle version : 25). Règle : avant d'accuser le code ou la machine, mesurer l'ancienne et la nouvelle version
  sur la même machine, dans les deux ordres (`scripts/banc-leger.mjs`, `REGIE_LED_EXE`) ; fermer tout (`taskkill`) entre deux mesures. En CI les essais
  utilisent des images plus petites (`leger`) : ils prouvent la logique, jamais la fluidité sur un vrai PC.
- **2026-12-17 — Écran retour noir avec un diaporama ou un effet.** Ces sources lient leur propre tampon ; mises à jour après `bindFramebuffer(null)`, tout
  le reste partait dans ce tampon. Règle : toute source mise à jour pendant un dessin à l'écran passe par `refresh()` ; et quand une sortie saute le
  travail commun (`only`), vérifier ce qu'elle y perdait (pause, départ). Essayer l'écran retour avec chaque type de clip.
- **2026-12-17 — Un clip plein écran figeait tout sans carte graphique.** Quatre sorties + un compte à rebours : plus rien ne répondait, régie comprise (bêta 23
  aussi). J'ai d'abord accusé la lenteur de la machine, puis le chrono : faux deux fois. La cause : tout clip passait par le gros programme d'effets et par une
  image intermédiaire. Désormais `simple()` (petit programme) et dessin direct s'il est seul sur son calque. Règle : essayer une cause à la fois (avec / sans)
  avant de conclure ; tout nouvel effet de calque s'ajoute à `simple()`, sinon il est ignoré (essai « clip simple dessiné directement »).
- **2026-12-18 — Régie figée en branchant une télé (Mac).** `display-metrics-changed` relançait le plein écran de la sortie, qui change lui-même
  la zone utile de l'écran (barre des menus) : chaque recalage en déclenchait deux autres, 4 400 lignes « recalée » en 2 min, régie à 92 %.
  Règle : un réglage d'écran ne réagit qu'aux métriques qui le concernent (`bounds`, `scaleFactor`), avec une seule minuterie par écran, et
  ne refait rien si c'est déjà bon. Toute action déclenchée par un évènement du système doit vérifier qu'elle ne redéclenche pas cet évènement.
- **2026-12-18 — Essais sur un vrai 2e écran.** Avec la télé : macOS n'envoie que `workArea` quand la sortie passe en plein écran, et
  `simpleFullscreen` à la création ne marche pas sur un 2e écran (sortie ouverte en fenêtre 1728×1044). Règle : quand un écran externe est
  branché, lancer `node scripts/essai-tele.mjs` (Playwright : ouverture, 6 bascules plein écran, changement d'écran, temps de réponse, évènements).
  La jauge de marge supposait 800 Mpx/s même sur un M3 Max et ne disait pas ce qui pesait : `decodeHw` (puces mesurées seulement) et
  « Point le plus chargé » ; une marge basse avec peu de contenu vient souvent du processeur de TOUT l'ordinateur (autres logiciels) et de la batterie.
- **2026-12-18 — Filtrer un évènement retire aussi ce qu'il faisait par hasard.** La relecture de la bêta 25 a vu qu'ignorer `workArea` supprimait
  le retour de la sortie sur une télé rebranchée (il passait par ces évènements). Règle : quand on filtre un évènement, lister ce qu'il déclenchait
  et le rebrancher explicitement (`display-added`), avec un essai qui prouve le cas (pas seulement l'absence de boucle).
- **2026-12-18 — HP encore en décodage processeur.** Le choix manuel fait le 21/11 (`hwDecode: false`, « par l'utilisateur ») est resté un mois :
  6 vidéos = processeur à 100 %, sortie à 37–45 i/s. Règle : lire d'abord `decodage` / `decodageChoisi` dans la ligne `ordinateur`, et compter les
  vidéos lues mais invisibles (calques du fond entièrement couverts par les zones). « Surtout à cause d'autres logiciels » s'affiche dès 25 points
  d'écart, même quand la régie prend 65 à 73 % : ne pas s'y fier.
- **2026-12-18 — « Le PC ne doit pas planter, je travaille comme je veux ».** Je demandais à Mehdi d'enlever des vidéos de ses colonnes. Règle :
  c'est la régie qui s'allège seule, jamais à lui de changer sa façon de faire. `hiddenVideos()` (sortie) arrête une vidéo entièrement cachée
  (`js/cover.js`) en gardant son image ; au moindre doute (transparence, effet, son audible, « enchaîner ») elle continue. Arrêter une vidéo juste
  après `play()` donne une `AbortError` : ce n'est pas un son bloqué par le navigateur.
- **2026-12-18 — Voyant jaune « juste parce qu'on n'est pas branché ».** Mehdi : un voyant qui n'est pas vert fait peur. Règle : le voyant ne passe
  au jaune que s'il y a quelque chose à faire maintenant ; une simple information s'affiche en gris. Batterie : seulement sous 20 % (`lowBattery`).
- **2026-12-24 — HP : vidéos figées, « 60 i/s » partout.** Puce Intel + Windows + décodage par la carte graphique : plusieurs fenêtres qui dessinent
  60 fois par seconde occupent toute la file de la puce, le décodeur n'a plus son tour (vidéos à 0 i/s, données pourtant chargées). Ni Electron (43 à 46),
  ni le pilote, ni le vumètre, ni le miroir. `js/cadence.js` dessine les sorties à 30 sur ces PC seulement, dès deux vidéos (ou deux sorties). Règles : regarder les
  images de chaque VIDÉO, jamais seulement celles de la fenêtre ; répéter chaque mesure (le gel est irrégulier, un essai réussi ne prouve rien) ;
  comparer à une page nue avec le même nombre de FENÊTRES ; vérifier le décodeur réel (CDP `Media`, `kVideoDecoderName`) : OpenGL « réglait » le gel en
  passant au processeur. Une fenêtre sans vidéo (retour,
  régie) qui reste à 60 fige aussi le mur : les sorties s'annoncent leurs vidéos (`joue`, message `lecture`) et TOUTES passent à 30, régie comprise. Mesuré
  avec les vrais clips (lectures avec un arrêt > 0,4 s) : retour 53/57 → 2/54 ; lancement à froid 25/47 → 0/44. Limite non réglée : colonnes de 5 à 6
  vidéos sur DEUX sorties qui montrent tout le mur (58/87 ; certaines vidéos à 8–18 i/s). `npm run gates` sous Windows demande Python.
- **2026-12-24 — Test qui lisait le mur trop tôt.** Deux colonnes ont le même état de lecture (« ccJJJJ ») : attendre cet état ne prouve pas que la colonne
  a changé. Règle : attendre d'abord ce qui distingue le nouveau du vieux (l'image), puis vérifier tout le reste. Essais de quelques secondes = trop
  optimistes : le pire gel n'est apparu qu'en mesurant 45 s par colonne pendant 10 min.
- **2026-12-24 — Changer un rythme = revoir tout ce qui le juge.** La relecture a trouvé quatre fausses mesures après le passage à 30 : ouverture d'une 2e
  sortie (« Marge épuisée »), retour à 60, saccades non comptées, fréquence inconnue. Règle : pour un nouveau rythme, essayer aussi les changements
  (ouverture, passage, retour) dans la Santé **et** la marge, pas seulement le régime établi.
- **2026-12-24 — Lenovo (RTX 4050) : l'app installée était en « carte graphique », choisi à la main.** Ce mode fige toutes les vidéos (0,1 à 9 i/s, arrêts de
  30 s) ; par le processeur, aucun arrêt. Nos propres messages Santé et Marge conseillaient ce menu à tous les PC. Règles : un conseil affiché dépend
  du matériel (`hwDecodeBest`) ; un ancien choix contraire à l'automatique est oublié une fois (`electron/decodage.js`) ; lire le réglage de l'app INSTALLÉE,
  un essai avec un profil neuf ne le voit pas.
- **2026-12-24 — Essai qui agit avant la fin du démarrage.** `#grid` est visible avant `setPrep` : le mode direct posé par l'essai était écrasé et la sortie
  filmait du noir. Règle : en e2e, attendre la fin de `boot()` (`regieLed.prep` écrit), ou poser les réglages par `addInitScript`.
- **2026-12-24 — Un essai « capricieux » cachait un vrai défaut.** « Accès rapide » échouait 1 à 2 fois sur 3 sur le Lenovo avec la télé, puis passait avec une version
  qui n'y changeait rien : c'était de la chance. Cause : la copie locale de la sortie n'est écrite que 300 ms après un lancement ; régie rechargée avant, le
  mur était oublié (`pagehide` l'écrit maintenant). Règle : un essai qui repasse sans raison n'est pas réparé ; lire la ligne exacte et forcer le cas.
- **2026-12-24 — Vidéo figée sur l'écran retour.** Trouvé par la relecture : une sortie passée en « Retour » gardait la marque « cachée » posée par l'ancien mode.
  Règle : un état posé par un mode d'affichage (`covered`) se remet à zéro dans TOUS les chemins qui dessinent la source (`frame` et `presentRetour`), et on
  essaie le changement de mode sortie ouverte, pas seulement l'ouverture dans chaque mode.
- **2026-12-24 — Rouge pour rien sur le Lenovo.** Vidéos à 58 i/s, mais 3 à 5 rouges en 10 min : deux mauvaises secondes suffisaient, et la marge gardait les
  saccades dix secondes de plus, donc le message sortait une fois le problème passé. Règles : rouge seulement si ça dure (5 s sur 10) ou si le mur s'arrête
  presque ; un message d'alerte exige que le problème existe ENCORE et s'efface quand tout va bien ; `etat.json` (⚑) ne note que ce qui est visible à
  l'écran. Écran débranché : la sortie se replie derrière la régie à 1 i/s, le dire (`lostScreens`) au lieu d'annoncer un ralentissement.
