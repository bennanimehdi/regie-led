# Banc d'essai d'endurance

À lancer avant une bêta qui touche au moteur, aux sources vidéo ou à la sortie (pas en CI : il faut une vraie carte graphique).

```bash
npm run package:dir -- --mac --arm64
node scripts/banc.mjs 120 1        # 120 secondes, tirage n° 1 (même tirage = mêmes actions)
```

30 vidéos 4K lourdes (H.264, HEVC, VP9, 30 et 60 images/s), 10 zones (rectangle, carré, losange, cercle, triangles, hexagone, forme libre,
tournée, coins libres), 4 scènes de 11 calques. Le banc change de scène, de colonne, de clips, envoie des rafales et le noir, puis lit un
pixel dans chaque zone. Brancher le chargeur : sur batterie, le décodage baisse nettement.

Lire le bilan : `mauvaises` doit valoir 0 ; `ips` doit rester à la fréquence de l'écran ; `gros` (images de plus de 50 ms) à 0.
« figée 2,5 s » et « attend des données » sont normaux ici : dix 4K60 différentes dépassent ce que la puce sait décoder.

Repère du 2026-12-17 (M3 Max, écran 120 Hz, batterie) : 80–90 images/s avant les corrections, 118–120 après ; limite de décodage ≈ 300 à 330
images 4K par seconde, soit cinq ou six 4K60 différentes.

## Plusieurs sorties

`node scripts/banc-sorties.mjs` ouvre quatre sorties (principale, une zone, autre salle avec calques masqués, écran retour), vérifie l'image
de chacune à chaque changement, le son, le noir, la fermeture, la réouverture, le rechargement de la régie et le gel d'une sortie.
Repère du 2026-12-17 (M3 Max, secteur, cinq 4K différentes) : 10 vidéos lues pour quatre sorties (18 avant), 58 images/s par vidéo sur la principale (15 avant).

## Comparer deux versions sur une machine faible

`node scripts/banc-leger.mjs [nom]` : 27 petites vidéos, 9 par colonne, avec 1, 2 puis 4 sorties. Mesures écrites au fur et à mesure, arrêt au bout de
`DUREE` secondes (420 par défaut). `REGIE_LED_EXE` choisit l'application à mesurer.

Windows de GitHub, sans carte graphique (2026-12-17, deux machines, deux ordres), 1 sortie et 9 vidéos 360p :

| | bêta 23 | nouvelle version |
|---|---|---|
| 9 vidéos prêtes | le plus souvent pas en 20 s | 4 à 12 s |
| images/s par vidéo (25 demandées) | 0 à 4 | 25 |
| images/s de la sortie | 9 à 49 | 19 à 37 |

Mesures faites avant le dessin direct des clips simples : avec 2 sorties ou plus, les deux versions calaient. Depuis, sur la même sorte de machine,
quatre petites fenêtres de sortie avec deux vidéos et un compte à rebours plein écran : 63 images/s chacune (avant : plus aucune réponse). Ces chiffres ne disent rien d'un PC avec une vraie puce graphique.

## Avec un vrai écran externe (télé, processeur LED)

Quand un 2e écran est branché, après `npm run package:dir -- --mac --arm64` :

- `node scripts/essai-tele.mjs` : la sortie s'ouvre en plein écran sur l'écran externe, 6 bascules, changement d'écran, temps de réponse.
- `node scripts/essai-tele-sorties.mjs` : principale, zone, autre salle et retour, chacune envoyée sur l'écran externe et basculée ; deux sorties
  en même temps sur l'écran externe ; dix changements de taille d'affilée. Compte les plein écran refaits (boucle du 18/12) : tout doit être ✓.
- `TELE=1 node scripts/banc-sorties.mjs` : le banc lourd, avec la principale en plein écran sur l'écran externe.

Repère du 2026-12-18 (M3 Max, télé HAIER 1920×1080 à 60 Hz, sur batterie, une ancienne régie figée en arrière-plan) : aucune boucle, régie qui
répond en 0 à 5 ms ; principale sur la télé à 60 images/s (pire 18 ms = une image à 60 Hz), vidéos 4K60 à 54–58/s ; avec 4 sorties et 9 vidéos 4K
différentes, la marge tombe à 0–26 % et « Autre salle » perd des images : au-delà de ce que la puce décode sur batterie, comme prévu.
