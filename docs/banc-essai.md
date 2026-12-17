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
