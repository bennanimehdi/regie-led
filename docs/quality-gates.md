# Quality gates — Régie LED

Règle : **rien n'entre dans `main` et aucune version n'est publiée sans que toutes les gates soient vertes.**
Sur GitHub, `main` n'accepte que des PR dont le contrôle **`quality-gate`** est vert (il regroupe toutes les gates ci-dessous).

| Gate | Quand | Outil | Seuil (bloquant) |
|---|---|---|---|
| G1 Syntaxe et lint | chaque PR / push sur main | `node --check`, ESLint | 0 erreur de syntaxe, 0 erreur ESLint, ≤ 5 avertissements (plafond qui ne peut que baisser) |
| G2 Tests et couverture | idem, sur Linux, Mac **et** Windows | `node --test` (modèle + serveur local) | 100 % des tests verts ; couverture de `js/model.js` + `serve.js` ≥ 55 % des lignes, 50 % des branches, 45 % des fonctions |
| G3 Sécurité | idem | `dependency-review`, `npm audit`, CodeQL, `scripts/check-electron-security.js` | 0 vulnérabilité high/critical, 0 licence GPL/AGPL ajoutée, 0 alerte CodeQL high/critical, aucune fenêtre sans isolation, Electron parmi les 3 majeures maintenues |
| G4 Application | idem, Mac (arm64) et Windows (x64) | electron-builder `--dir`, Playwright + Electron | l'app s'empaquette ; taille ≤ `ci/budgets.json` (Mac 290 Mo, Windows 395 Mo) ; 100 % des tests de bout en bout `@critical` verts (1 relance au plus), ≤ 25 min |
| G5 Avant publication | tag `v*` | `release.yml` | tag dans `main` et = version de `package.json` ; G1–G4 repassées ; 12 fichiers ; `latest*.yml` = version du tag ; **version stable : signée Apple (notarisée) et Windows** |
| G6 Après publication | tag `v*` | `release.yml` | chaque fichier se télécharge sans compte |

## Ce que vérifient les tests de bout en bout (`e2e/app.spec.js`)

Sur l'application **empaquetée** (celle qu'on installe), avec un profil et un dossier « Régie LED » temporaires
(`REGIE_LED_PROFILE`, `REGIE_LED_DIR`) — les vrais shows ne sont jamais touchés :

1. la régie démarre sans erreur JavaScript ;
2. « ＋ Calque » est enregistré dans `Régie LED/data/show.json` et toujours là après rechargement ;
3. « Ouvrir la sortie » ouvre `output.html` sans erreur ;
4. le serveur local ne sert pas les fichiers du disque (`package.json`, `electron/`, `data/`).

Un nouveau parcours important (conducteur, mapping, import de média…) = un nouveau test `@critical`.

## Quand une gate est rouge

1. Ouvrir la PR → onglet **Checks** → le job en rouge : le message `::error` dit quoi faire.
2. Reproduire en local :
   ```bash
   npm run gates                          # G1 + G2 + sécurité Electron
   npm run package:dir && npm run e2e     # G4 (Mac : ajouter -- --mac --arm64 si besoin)
   ```
3. Tests de bout en bout : les vidéos, captures et traces sont dans l'artefact `e2e-Mac` / `e2e-Windows`
   (`npx playwright show-trace trace.zip` rejoue le test pas à pas).
4. Corriger dans la même PR. **Ne jamais désactiver une gate ni baisser un seuil pour passer** : un seuil se change
   seulement dans une PR dédiée qui explique pourquoi.

Cas particuliers :
- **Vulnérabilité sans correctif disponible** : issue GitHub « Dérogation » avec la CVE, le risque et une date d'expiration
  (30 jours max), puis réévaluation à cette date.
- **Test instable (« flaky »)** : signalé par Playwright quand il ne passe qu'à la relance. Le corriger dans les 14 jours
  (attente d'un élément plutôt qu'un délai fixe, données isolées). Un test `@critical` ne reste jamais désactivé.
- **Taille dépassée** : vérifier qu'un fichier lourd n'a pas été ajouté par erreur à `build.files` ; sinon relever
  `ci/budgets.json` dans la PR avec la raison.

## Entretien

- **Chaque lundi** : Dependabot ouvre les PR de mises à jour (npm + actions) ; elles passent les mêmes gates.
- **Chaque mois** : relever les seuils de couverture au niveau atteint (moins 2 points) ; baisser le plafond
  d'avertissements ESLint quand des avertissements ont été corrigés.
- **Chaque trimestre** : revoir les gates — une gate qui n'a rien attrapé depuis longtemps peut être allégée,
  un bug arrivé jusqu'aux utilisateurs doit donner un nouveau test.
- **Signature** : à la fin du développement, ajouter les certificats (Apple Developer ID + notarisation, signature Windows)
  dans les secrets du dépôt ; d'ici là, seules les bêtas peuvent être publiées.
