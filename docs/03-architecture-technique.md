# Architecture technique et choix effectués

Ce document explique, pour toute personne souhaitant comprendre ou contribuer au
code, **ce qui a été fait** et **pourquoi**, depuis le projet original de jytou
(https://gitlab.com/jytou/geconomicus_helper) jusqu'à l'état actuel.

## Vue d'ensemble du projet

Le projet évolue en 3 grandes étapes :

1. **Étape 1 — Modernisation technique minimale** : faire tourner le code existant
   (Java 8, Swing) sur une version récente de Java, sans changer une seule ligne de
   logique métier. *(terminée)*
2. **Étape 2 — Interface moderne, web** : remplacer l'interface Swing par une
   interface HTML5/CSS3/JS moderne et responsive, servie par un petit serveur local.
   *(en cours)*
3. **Étape 3 — Jeu "sans matériel"** : permettre de jouer uniquement avec des
   smartphones (scan d'un QR code affiché par l'ordinateur de l'animateur, pas de
   cartes ni jetons physiques), fonctionnement 100% local (Wi-Fi ou Bluetooth),
   installation simplifiée via Docker. *(à venir)*

## Étape 1 : migration Java 8 → Java 21

### Constat de départ

Le projet original de jytou était un projet Eclipse classique (pas d'outil de build
comme Maven), ciblant Java 8, utilisant Swing pour l'interface, JPA 2.1
(EclipseLink) + H2 pour la persistance, et JAXB pour l'export/import XML.

### Pourquoi Java 21 ?

Java 21 est la version **LTS** (Long Term Support) la plus récente au moment de la
migration : elle bénéficie d'un support long terme par la communauté/Oracle, contrairement
aux versions intermédiaires (non-LTS) qui cessent rapidement d'être maintenues. C'est
le choix le plus pérenne pour un projet destiné à durer.

### Le vrai point de blocage : JAXB

Passer de Java 8 à Java 21 n'est pas qu'un changement de numéro de version : **le
module JAXB (`javax.xml.bind`, utilisé pour l'export/import XML des parties) a été
retiré du JDK depuis Java 11**. C'était le seul point de blocage réel identifié dans
tout le code (environ 6000 lignes) : tout le reste (Swing, le moteur métier)
compile sans modification sous Java 21.

### Ce qui a été fait

- **Migration vers Jakarta EE** : `javax.persistence` → `jakarta.persistence` (JPA
  2.1 → Jakarta Persistence 3.1, EclipseLink 2.7.1 → 4.0.4) et `javax.xml.bind` →
  `jakarta.xml.bind` (Jakarta XML Binding 4.0.2). Il s'agit du même standard, sous sa
  nouvelle gouvernance (Eclipse Foundation) : le renommage de package est mécanique,
  aucune logique n'a changé. C'est le choix le plus pérenne, `javax.*` étant en fin
  de vie dans l'écosystème.
- **H2** mis à jour de 1.4.197 à 2.2.224 (base de données embarquée, changement de
  version sans impact sur le code applicatif).
- **Introduction de Maven** : le projet ne disposait d'aucun outil de build. Un
  `pom.xml` a été mis en place pour gérer les dépendances et automatiser la
  compilation/l'empaquetage — un prérequis pour toute intégration future dans un
  pipeline Docker (étape 3).
- Quelques API dépréciées corrigées au passage (`new Integer(0)` →
  `Integer.valueOf(0)`, `new URL(String)` → `URI.create(String)`).

## Étape 2 : vers une interface web moderne

### Le choix structurant : ne pas repartir de zéro à l'étape 3

Plutôt que de moderniser l'apparence de Swing (étape 2) pour ensuite tout jeter et
réécrire en Node.js pour le web (étape 3), le choix a été fait de considérer
**l'étape 2 comme le début technique de l'étape 3** : le code HTML/CSS/JS et l'API
écrits maintenant seront directement réutilisés, pas remplacés.

### Découpage en 3 modules Maven

| Module | Rôle | Dépend de |
|---|---|---|
| `geco-engine` | Moteur métier pur : entités `Game`/`Player`/`Event`, calculs monnaie dette/monnaie libre, persistance JPA/H2. Aucune dépendance UI. | — |
| `geco-app` | Interface Swing historique + CLI (étape 1). | `geco-engine` |
| `geco-server` | Serveur web local (Javalin) : API REST + WebSocket, sert le front HTML/CSS/JS (étape 2 → 3). | `geco-engine` |

Ce découpage garantit que **la logique métier (calculs TRM, monnaie dette, gestion
des tours et des morts/renaissances) ne dépend d'aucun choix d'interface** : elle
est écrite une seule fois dans `geco-engine`, et partagée à l'identique par
l'interface bureau et l'interface web. Aucun risque de "double calcul" ou de
divergence entre les deux interfaces.

### Pourquoi Javalin plutôt que Node.js pour le serveur ?

Un serveur web dédié était nécessaire pour servir l'interface HTML/CSS/JS et exposer
une API. Le choix s'est porté sur **Javalin** (bibliothèque Java légère, construite
sur Jetty) plutôt que sur une réécriture en Node.js, pour plusieurs raisons :

- **Aucune réécriture de la logique métier** : `geco-engine` (Java) est réutilisé tel
  quel. Réécrire les calculs économiques dans un autre langage aurait introduit un
  risque réel de divergence/bug dans une logique qui doit rester rigoureusement
  exacte.
- **Simplicité de déploiement** : un seul jar exécutable, pas de runtime Node.js
  séparé à installer côté animateur.
- **Java moderne (21) gère très bien le temps réel multi-clients** nécessaire pour
  l'étape 3 (threads virtuels, WebSocket natif via Javalin/Jetty).
- Node.js n'est pas exclu pour la suite : il pourra être introduit ponctuellement
  pour un composant précis où son écosystème apporte un vrai bénéfice (par exemple
  la génération de QR codes à l'étape 3), sans nécessiter de réécrire le moteur.

### Architecture du serveur

```
Navigateur (HTML/CSS/JS)
        │  HTTP (REST) + WebSocket
        ▼
  geco-server (Javalin)
        │  appels directs (même JVM)
        ▼
   geco-engine (JPA/H2)
```

- **API REST** (`/api/games`, `/api/games/{id}/players`, `/api/games/{id}/events`,
  etc.) pour les actions ponctuelles (créer une partie, ajouter un joueur,
  enregistrer un événement).
- **WebSocket** (`/ws`) pour diffuser en temps réel les changements à tous les
  clients connectés. C'est ce mécanisme qui, à l'étape 3, permettra de synchroniser
  plusieurs smartphones sans changement d'architecture : il suffira que chaque
  téléphone se connecte au même canal.
- **DTO (Data Transfer Objects)** plutôt que sérialisation directe des entités JPA :
  les entités `Game`/`Player`/`Event` ont des références croisées (`Game` contient
  ses `Player`, chaque `Player` référence son `Game`) qui produiraient une boucle
  infinie en JSON. Les DTO (`Dtos.java`) ne gardent que les champs utiles à
  l'affichage, dans un seul sens.

### Choix du front : HTML/CSS/JS natif, sans framework ni build tool

Le premier front (module `geco-server/src/main/resources/public`) est écrit en
JavaScript natif (pas de React/Vue), sans étape de build (pas de Webpack/Vite). Ce
choix reprend l'esprit de simplicité du projet original de jytou : lancer
l'application ne nécessite qu'un jar et un navigateur, aucune chaîne d'outils
supplémentaire à installer ou maintenir. Si l'interface web se complexifie fortement
par la suite, l'introduction d'un framework pourra être reconsidérée.

**Aperçu du nouveau front (Phase A — refonte visuelle selon la maquette fournie) :**

![Écran Nouvelle partie](images/web/new_game_screen.png)

![Tableau de bord - Monnaie dette](images/web/dashboard_screen.png)

![Thème dynamique - Monnaie libre](images/web/dashboard_libre.png)

Le thème (bleu/vert, logo, badges) bascule automatiquement selon le système
monétaire de la partie ouverte (`document.body.classList.toggle("money-libre", ...)`
dans `app.js`), sans dupliquer les styles.

### Phase A : ce qui est fait, ce qui est volontairement différé

**Fait et fonctionnel :**
- Refonte visuelle complète (sidebar sombre, cartes de contenu claires, thème
  dynamique dette/libre) fidèle à la maquette fournie.
- Écran "Nouvelle partie" : sélection du type de monnaie, formulaire complet,
  résumé calculé en direct.
- Tableau de bord de partie avec **cartes statistiques calculées à partir de
  vraies données** : nombre de joueurs actifs, masse monétaire, crédits en
  cours (déjà exposés par le moteur), et un nouveau calcul d'**âge moyen** (en
  tours écoulés depuis la dernière naissance/renaissance de chaque joueur,
  calculé en rejouant l'historique des événements côté serveur — voir
  `Dtos.GameDetailDto`).
- Liste des joueurs et des événements, création d'événements (inchangé depuis la
  correction précédente).

**Volontairement laissé en placeholder à l'époque, désormais fait en Phase B (voir
ci-dessous) :** les graphiques de masse monétaire et de répartition des richesses.

**Reste en placeholder :**
- Le minuteur de tour, la séquence de fin de tour (décès/naissances), l'onglet
  Banque et l'écran de statistiques de fin de partie : prévus aux Phases C/D.

### Phase B : graphiques réels (masse monétaire, répartition des richesses)

Portage fidèle de la logique déjà utilisée par `StatsFrame.java` côté Swing (classes
`HistoryStats` et `computeValues`/`addFromEvent`, environ 600 lignes), plutôt qu'une
réécriture : le nouveau `StatsService.java` (module `geco-server`) réutilise
directement `Game.recomputeAll()` — une méthode du moteur déjà prévue pour cet usage
("*Very useful to make historical graphs*", cf. sa Javadoc) — pour rejouer
l'historique complet des événements et reconstituer :

- **la masse monétaire à la fin de chaque tour** (courbe), en capturant
  `Game.getMoneyMass()` à chaque événement `TURN` rencontré ;
- **la richesse accumulée par chaque joueur** (répartition Top 20% / 20-80% /
  Bottom 20%), en portant l'algorithme `addFromEvent` : chaque événement crédite (ou
  débite) un montant au joueur concerné selon son type (crédit, remboursement, mort,
  rupture technologique qui double le facteur de valeur des cartes, etc.).

Nouvelle route `GET /api/games/{id}/stats`, consommée par le front via **Chart.js**
(chargé en CDN, cohérent avec le choix "pas de build tool" du projet) : un graphique
en ligne pour la masse monétaire, un anneau pour la répartition des richesses, avec
une légende détaillée. Les couleurs suivent le thème dynamique dette/libre déjà en
place depuis la Phase A.

**Différence assumée avec la version Swing :** le calcul de répartition des
richesses se limite ici aux joueurs (sans inclure la banque), pour correspondre au
graphique de la maquette qui est centré sur les joueurs ; la version Swing propose
en plus une option pour inclure la banque dans ses propres statistiques agrégées.

**Point de vigilance non vérifiable dans mon environnement de préparation** :
Chart.js n'a pas pu être testé visuellement ici — mon outil de capture d'écran
utilise un moteur JavaScript ancien (QtWebKit, via `wkhtmltoimage`) qui échoue même à
*interpréter* le bundle Chart.js minifié (`SyntaxError` sur une simple déclaration
`let`), bien avant tout problème de rendu. Ce n'est pas un problème dans un vrai
navigateur (Chrome, Firefox, Safari, Edge supportent tous Chart.js sans problème),
mais je n'ai donc pas pu produire de capture d'écran réelle des graphiques pour
cette phase, contrairement aux écrans de la Phase A. Le code Java a été validé par
compilation ; le code JS par vérification de syntaxe (`node -c`) et relecture
attentive de l'API Chart.js v4 (documentée officiellement). **Merci de confirmer
visuellement une fois `mvn clean package` puis `java -jar geco-server/target/geco-server.jar`
lancés chez vous.**

### Phase C : minuteur de tour synchronisé + séquence de fin de tour

**Minuteur synchronisé entre plusieurs clients.** Plutôt que de faire tourner un
décompte indépendant dans chaque navigateur (qui dériverait inévitablement d'un
client à l'autre au bout de quelques minutes), le serveur retient deux informations
sur chaque partie : `turnDurationSeconds` (durée d'un tour, réglée à la création) et
`turnStartedAt` (horodatage de début du tour en cours). Chaque client calcule alors
localement le temps restant par simple différence avec l'heure actuelle. Ces deux
champs ont été ajoutés à l'entité `Game` (`geco-engine`), avec une valeur par défaut
(300 s) pour rester compatible avec les parties créées avant cet ajout et avec l'app
Swing, qui ne les renseigne pas.

- `turnStartedAt` est réinitialisé automatiquement à chaque nouvel événement `TURN`.
- Nouvelle route `POST /api/games/{id}/turn/extend?seconds=30` (bouton "+30s") :
  recule `turnStartedAt`, ce qui allonge le temps restant pour **tous** les clients
  connectés sans état supplémentaire à synchroniser.
- Le bouton "Pause" du minuteur, en revanche, est **volontairement local à chaque
  navigateur** (il ne fait qu'arrêter la mise à jour visuelle côté client) : une
  vraie pause partagée par tous les écrans demanderait de stocker un état "en pause"
  côté serveur, hors du périmètre de cette phase.

**Séquence de fin de tour**, fidèle à la maquette (résumé → décès → nouveaux-nés →
préparation) : le bouton "Nouveau tour" n'enregistre plus directement l'événement,
il ouvre un assistant à 4 étapes qui :
1. résume le tour qui se termine (événements enregistrés, crédits accordés,
   intérêts prélevés, remboursements, masse monétaire) à partir des événements déjà
   chargés côté client ;
2. laisse l'animateur sélectionner le(s) joueur(s) qui meurent ce tour ;
3. rappelle qui vient de "renaître" ;
4. affiche une checklist de préparation, puis déclenche réellement le nouveau tour
   (événements `DEATH` pour les joueurs sélectionnés, puis `TURN`).

**Différence assumée avec les règles officielles du jeu** : la notice officielle
prévoit que l'ordre des décès est **tiré au sort et fixé secrètement dès le début de
la partie** ("*Seul l'animateur connaît à l'avance le nom du ou des défunts de
chaque tour*"). Cette version ne fait pas encore ce tirage au sort à la création :
l'animateur choisit manuellement qui meurt à chaque tour, comme le fait déjà
l'application Swing existante aujourd'hui. Ajouter un vrai tirage au sort
pré-assigné (avec révélation progressive plutôt que sélection libre) est une
amélioration possible d'une phase ultérieure, mais représente un changement de
mécanique de jeu qu'il valait mieux ne pas décider unilatéralement.

### Phase D : écran de fin de partie et rapport statistique

Nouvelle route `GET /api/games/{id}/report`, accessible depuis l'entrée
"Statistiques" du menu (désormais activée). Les indicateurs affichés reprennent
explicitement ceux demandés par la notice officielle du jeu (section
["Compte rendu"](https://geconomicus.glibre.org/rules.html#compte-rendu)) :

- le nombre total de valeurs produites par joueur (agrégé en "Production totale"),
- la moyenne globale des valeurs produites,
- l'écart type de production,
- complétés par la médiane et un **indice de Gini** (mesure standard d'inégalité,
  0 = égalité parfaite, 100 = inégalité maximale), formule validée numériquement sur
  des cas de référence avant intégration (égalité parfaite → 0, cas d'inégalité
  extrême à 4 joueurs → 0,75, cf. tests manuels effectués pendant le développement).

Un histogramme (graphique en barres, Chart.js) répartit les joueurs par tranches de
richesse finale ; ces tranches sont calculées dynamiquement à partir de l'étendue
réelle des valeurs de la partie plutôt que des seuils fixes, pour rester pertinentes
quelle que soit l'échelle de jeu. La courbe de masse monétaire réutilise le calcul
déjà fait en Phase B.

**Point d'attention important, documenté explicitement dans l'interface** : la
richesse d'un joueur n'est comptabilisée qu'au moment de son événement "Mort /
Renaissance" ou "Fin de partie" - c'est le principe même du tableur original ("*tous
les joueurs sont appelés un par un devant l'animateur*" en fin de partie). Si des
joueurs sont encore actifs au moment de consulter le rapport, un bandeau
d'avertissement l'indique clairement plutôt que d'afficher un total silencieusement
incomplet.

**Export réel** : le bouton "Exporter le rapport" télécharge un fichier JSON
contenant toutes les données du rapport - fonctionnel dès maintenant, pas une simple
maquette. Un export plus élaboré (PDF, ou format compatible avec les tableurs
LibreOffice mentionnés dans la notice officielle) pourra être envisagé plus tard si
le besoin s'en fait sentir.

**Non fait dans cette phase** : la comparaison visuelle entre deux parties (par
exemple monnaie dette vs monnaie libre jouées par les mêmes joueurs), visible sur la
maquette sous forme d'une courbe à deux couleurs. Cela suppose de savoir associer
deux parties entre elles, ce qui n'existe pas encore dans le modèle de données -
prévu comme amélioration possible d'une phase ultérieure plutôt que d'être ajouté
au forceps ici.

### Correctif : graphiques qui ne s'affichaient pas (zones blanches)

Remonté après un premier test réel. Cause identifiée : les `<canvas>` des
graphiques (Phases B et D) étaient configurés avec `maintainAspectRatio: false`
(pour occuper toute la largeur disponible) mais placés directement dans des cartes
sans conteneur parent à **hauteur CSS explicite**. C'est un piège classique et bien
documenté de Chart.js : sans hauteur définie sur le conteneur, le canvas reste à
hauteur nulle et le graphique n'apparaît jamais, sans la moindre erreur JavaScript
visible dans la console — d'où le symptôme "zone blanche silencieuse".

**Corrigé** : chaque `<canvas>` est désormais enveloppé dans une `<div
class="chart-container">` avec une hauteur fixe en CSS (220px, ou 140×140px pour
l'anneau de répartition des richesses), conformément au pattern documenté par
Chart.js pour les conteneurs responsives.

En complément, une garde défensive a été ajoutée côté JS (`typeof Chart ===
"undefined"`) : si jamais la bibliothèque ne se charge pas (connexion internet
absente, blocage réseau de `cdnjs.cloudflare.com`...), un message explicite
s'affiche à la place d'une zone vide incompréhensible.

### Assistant tutoriel (infobulles guidées), conçu pour être détachable

Nouveau fichier `js/tutorial.js`, ajouté à la demande explicite d'un module
**totalement autonome et retirable en une seule modification** : la suppression
d'une unique ligne (`<script src="/js/tutorial.js">`) dans `index.html` désactive
complètement la fonctionnalité, sans toucher à aucun autre fichier.

Choix d'implémentation qui permettent cette séparation stricte :
- Le fichier cible les éléments à mettre en avant via les **ID déjà existants**
  dans `index.html` (`#btnNewGame`, `#turnTimer`, `#navStats`...) : aucun attribut
  `data-*` supplémentaire n'a été ajouté au HTML pour ce module.
- Ses propres styles CSS sont **injectés par le fichier lui-même** au chargement
  (`injectStyles()`), sans rien ajouter à `style.css`.
- `app.js` n'a **aucune dépendance** vers `tutorial.js` (le sens inverse existe :
  `tutorial.js` observe passivement le DOM produit par `app.js` via un
  `MutationObserver`, sans jamais appeler de fonction de `app.js`).

Fonctionnement : deux parcours définis (`home` : création de partie, `game` :
tableau de bord en cours de partie), affichage automatique uniquement au premier
passage sur chaque écran (mémorisé en `localStorage`), bouton "Ignorer" qui
désactive définitivement les futurs déclenchements automatiques, et un bouton
flottant "?" toujours visible pour rejouer le tutoriel à la demande. Une étape dont
la cible n'existe plus dans le DOM (interface modifiée par la suite) est ignorée
silencieusement plutôt que de bloquer le parcours.

### Correctif : les tests automatiques utilisaient la base de données réelle

Remonté après un premier build complet chez l'utilisateur, en deux temps.

**Premier symptôme** : `mvn clean package` échouait avec `Database may be already
in use: "~/geco.h2.mv.db"` dès qu'une instance de l'application tournait déjà.
Cause : `CreateGameTestCase.java` appelait
`Persistence.createEntityManagerFactory("geco")`, l'unité de **production**,
pointant vers `~/geco.h2` — la vraie base de l'utilisateur. Corrigé en ajoutant
`geco-engine/src/test/resources/META-INF/persistence.xml`, une unité dédiée aux
tests (`"geco-test"`, nom volontairement différent pour éviter toute ambiguïté)
pointant vers une base **H2 en mémoire**, indépendante de `~/geco.h2`.

**Deuxième symptôme, une fois le premier corrigé** : nouvelle erreur,
`The converter class [jyt.geconomicus.helper.EventTypeConverter] ... was not
found`. Cause : `Event.evt` utilise `@Convert(converter = EventTypeConverter.class)`,
et en production ce convertisseur est enregistré via
`META-INF/orm.xml` (`<converter class="...EventTypeConverter"/>`). Ce fichier
`orm.xml` "implicite" n'est recherché par EclipseLink qu'à côté du
`persistence.xml` qui l'a chargé — celui de test (dans `src/test/resources/`)
n'a pas le même voisin que celui de production (`src/main/resources/`), donc le
convertisseur restait invisible pour l'unité de test. Corrigé en listant
directement `EventTypeConverter` dans les classes gérées par l'unité
`"geco-test"`, plutôt que de dupliquer `orm.xml`.

**Validation effectuée** : XML validé (structure + présence de la classe
convertisseur), test recompilé avec de vrais jars JUnit 5 (dépôts système).
Comme précédemment, je n'ai pas pu exécuter le test de bout en bout avec la pile
exacte de production (Jakarta Persistence + EclipseLink 4.0.4 + H2 2.2.224) :
ces versions ne sont disponibles ni via les dépôts système (EclipseLink 2.7.9
seulement, namespace `javax.*` incompatible) ni via Maven Central (bloqué), et
une tentative de récupération des jars via les releases GitHub d'EclipseLink a
échoué (quota d'API atteint). Le raisonnement est solide et suit exactement ce
que le message d'erreur suggère lui-même ("*ensure the converter class ...
exists with the persistence unit definition*"), mais **la confirmation finale
reste à faire par l'utilisateur** via un nouveau `mvn clean package`.

### Statistiques d'activité par joueur (rapport de fin de partie)

Nouvelle route `GET /api/games/{id}/activity`, affichée dans un tableau sous les
indicateurs statistiques du rapport de fin de partie : nombre de transactions,
montant total emprunté, et volume total de monnaie ayant transité par chaque
joueur (crédits + intérêts + remboursements), plus le volume global de la
partie. Ne compte que les événements réellement "transactionnels"
(`NEW_CREDIT`, `INTEREST_ONLY`, `REIMB_CREDIT`, `CANNOT_PAY`, `BANKRUPT`,
`PRISON`) — volontairement pas `JOIN`/`TURN`/`DEATH`/`MM_CHANGE`, qui relèvent
du cycle de vie de la partie plutôt que d'un échange.

### Réflexion : module Galilée (convergence vers la moyenne, monnaie libre) — implémenté

Recherche menée sur le "module Galilée" (exercice d'approfondissement de la TRM,
https://rml.creationmonetaire.info/modules/) et lecture du PDF complet de la TRM
transmis par l'utilisateur (archivé dans `docs-offline/`, voir plus bas) : le
principe consiste à observer que les comptes des joueurs, exprimés **en valeur
relative** (par rapport à la moyenne de la masse monétaire par personne, `M(t)/N(t)`
— formule exacte trouvée dans le PDF : le Dividende Universel vaut
`DU(t) = c × M(t)/N(t)`) plutôt qu'en valeur absolue, **convergent tous vers la
moyenne** au fil du temps.

**Nouvelle route `GET /api/games/{id}/wealth-over-time`**, affichée dans le rapport
de fin de partie : un graphique multi-courbes (une par joueur), avec bascule
valeur absolue / valeur relative (ligne pointillée de référence à 1.0 en mode
relatif), et légende cliquable pour isoler/comparer les joueurs individuellement.

**Erreur de conception trouvée et corrigée en testant réellement** (simulation en
mémoire, sans base de données) : la première version accumulait un gain en continu
à chaque événement financier (crédit, remboursement, intérêt). En comparant avec
la logique déjà existante de `computeWealthByPlayer` (utilisée pour le rapport de
fin de partie), il est apparu que **seuls les événements Mort/Fin de partie
représentent un vrai bilan de richesse** dans le modèle actuel — les échanges
directs entre joueurs (achat/vente de cartes valeur) ne sont pas enregistrés comme
événements individuels aujourd'hui, ils se déroulent physiquement, hors logiciel.
Corrigé : la courbe retient la **dernière valeur réellement connue** (le bilan
constaté à chaque mort), plutôt que d'inventer une évolution continue qui ne
reposerait sur aucune donnée réelle. Un joueur qui meurt puis renaît en cours de
partie a donc plusieurs segments en "dents de scie" sur sa courbe - un par vie -
avec un point de bilan distinct à chaque mort, même si plusieurs morts adviennent
à des tours différents pour des joueurs différents (bug d'alignement corrigé au
passage : chaque point porte son propre tour en abscisse plutôt que de s'appuyer
sur un axe partagé, qui désalignait les courbes dès que les séries avaient des
longueurs différentes).

**Cette limite disparaîtra avec l'étape 3** : le système de cartes numériques
enregistrera chaque échange individuellement, rendant alors possible une courbe de
richesse réellement continue et précise, plutôt qu'un simple "dernier bilan
connu, maintenu constant jusqu'au suivant".

**Validation effectuée** : compilation Java des 3 modules, et surtout **exécution
réelle** (pas seulement compilation) d'un scénario de test en mémoire simulant
plusieurs vies pour plusieurs joueurs, confirmant que le motif en dents de scie et
le point de bilan à chaque mort sont corrects. Les graphiques eux-mêmes n'ont pas
pu être vérifiés visuellement (même limite connue de mon outil de capture, qui ne
peut pas interpréter le bundle Chart.js) - les données sous-jacentes ont donc été
vérifiées textuellement à la place.

## Archive locale de la TRM (PDF)

Le PDF complet de la Théorie Relative de la Monnaie, transmis par l'utilisateur,
est archivé dans `geco-server/src/main/resources/public/docs-offline/`, servi par
l'application et détecté automatiquement par la page Documentation (lien "Ouvrir
le PDF (archive locale)" affiché uniquement si le fichier est présent).

### Documentation multilingue, servie en HTML (corrige un lien cassé)

Remonté par l'utilisateur : le lien "Documentation" de l'écran "Connexion
joueurs" renvoyait vers la page de documentation générale du jeu (monnaie
dette/libre), sans rapport avec la connexion réseau — un contenu inadapté à ce
contexte, pas juste un lien technique cassé (déjà corrigé une première fois
vers un fichier `.md` inaccessible, cette fois vers le bon contenu).

**Nouvelle arborescence**, dans `geco-server/.../public/docs/` (distincte du
dossier `docs/` à la racine du dépôt, qui reste la documentation de travail
pour le développeur, jamais servie) :
```
docs/<langue>/markdown/*.md   <- source, éditable
docs/<langue>/html/*.html     <- généré, servi par l'application
docs/build-docs.py            <- script de conversion (bibliothèque Python "markdown")
```
Deux pages pour l'instant : `regles-du-jeu` (liée depuis la page Documentation
intégrée) et `connexion-joueurs` (liée depuis l'écran "Connexion joueurs"),
en français et anglais. Le contenu est écrit spécifiquement pour les
utilisateurs finaux (pas une réutilisation brute des notes de développement) :
`connexion-joueurs.md` par exemple reprend les instructions pratiques de
`docs/05-etape3-connectivite.md` (racine du dépôt) en retirant tout ce qui
concerne le développement du logiciel lui-même.

**Langue résolue dynamiquement** : le lien vers chaque page est construit côté
client via `window.GecoI18n.getActiveLang()`, pointant vers
`/docs/<langue active>/html/<page>.html`, ouvert dans un nouvel onglet
(`target="_blank"`). Un mécanisme de callback (`GecoI18n.onChange`) a été
ajouté au module i18n pour que ce lien reste correct après un changement de
langue en cours d'utilisation (le texte visible du lien est recréé par
`data-i18n-html`, ce qui effacerait un `href` fixé dynamiquement sans ce
recalcul).

### Annuler / supprimer / éditer un événement

Trois fonctionnalités du manuel original (touche `[z]` pour annuler, suppression
et édition d'un événement) manquaient à l'appel côté web - ajoutées.

**Bonne surprise en creusant le moteur** : le mécanisme nécessaire existait déjà.
`Game.recomputeAll()` (utilisé jusqu'ici uniquement pour les calculs de
statistiques) fait exactement ce que faisait le menu "Recalcul des événements"
de l'app Swing originale : réinitialise tout à zéro (dettes, masse monétaire,
numéro de tour...) puis rejoue chaque événement restant dans l'ordre. Trois
nouvelles méthodes dans `GameService` (`deleteEvent`, `editEvent`,
`undoLastEvent`) s'appuient dessus : retirer/modifier un événement, puis
recalculer intégralement l'état de la partie - nécessaire, puisqu'un événement
au milieu de l'historique peut avoir des conséquences en cascade (supprimer un
crédit change la dette de tous les remboursements suivants).

**Deux vraies erreurs trouvées et corrigées en compilant** (pas seulement des
suppositions non testées cette fois) :
1. `Event.java` n'avait **aucun accesseur public** pour son champ `game` -
   nécessaire pour vérifier qu'un événement à modifier appartient bien à la
   partie demandée. Ajouté (`getGame()`), sans effet de bord sur le reste.
2. Mon premier jet utilisait `em.merge(game)` après recalcul - une erreur,
   trouvée par le compilateur (méthode absente du stub de test), qui a mené à
   une correction plus large : le reste du fichier `GameService.java`
   n'utilise **jamais** `em.merge()`, une entité déjà récupérée par
   `em.find()` dans la même transaction se persiste automatiquement dès qu'on
   modifie ses champs (comportement JPA standard). Retiré pour rester cohérent
   avec le reste du code, plutôt que d'introduire un pattern différent.

**Validation effectuée** : compilation des 3 modules (y compris non-régression
Swing), et surtout un **test d'exécution réelle** (pas seulement une
compilation) simulant un scénario concret - un joueur avec un crédit puis un
remboursement d'intérêt, suppression du crédit, vérification que la dette
recalculée tombe bien à 0 en cascade.

**Nouvelles routes** : `DELETE /api/games/{id}/events/{eventId}`,
`PUT /api/games/{id}/events/{eventId}`, `POST /api/games/{id}/undo`. Diffusées
via WebSocket (`game_recomputed`) avec le détail complet de la partie (pas
juste l'événement modifié), puisque plusieurs joueurs peuvent être affectés en
cascade par un recalcul.

**Interface** : bouton "↩ Annuler" dans le panneau Événements, et deux icônes
(✎ modifier, ✕ supprimer) sur chaque ligne d'événement. L'édition se limite au
principal, à l'intérêt et à la date - les seuls champs saisissables à la
création dans l'interface web actuelle.

### Restructuration du tableau de bord (retours utilisateur, PDF étape 2)

Refonte assez large suite à un retour détaillé (deux versions du PDF, la seconde
corrigeant un point sur la banque) :

- **Chrono qui ne démarre plus à la création de la partie.** Nouveau bouton
  "▶ Démarrer la partie" (`POST /api/games/{id}/start`), distinct d'un
  "Nouveau tour" classique : ne fait pas avancer `turnNumber` ni n'enregistre
  d'événement, il se contente de fixer `turnStartedAt`. Tant qu'il n'a pas été
  cliqué, `turnStartedAtEpochMs` vaut 0 côté API et le chrono reste masqué.
- **Nom de l'animateur**, remplaçant le stepper "nombre de joueurs" (jamais
  réellement utilisé - vérifié en amont : le champ n'était même pas envoyé au
  serveur). Bonne surprise : `animatorPseudo` existait déjà dans le moteur
  (hérité du code original), juste jamais branché côté web.
- **Suppression et renommage de joueur**, avec vérification de nom dupliqué
  pour le renommage. La suppression retire aussi les événements associés au
  joueur (le modèle de données n'a pas de relation directe Player→Event dans
  ce sens, il faut donc les retirer explicitement un par un avant de retirer
  le joueur, sous peine de laisser des événements orphelins en base).
- **Séparation actions par joueur / actions générales** : l'ancien bouton
  générique "+ Événement" (qui mélangeait tous les types dans un seul
  formulaire) est retiré, remplacé par (a) une 3ᵉ icône sur chaque ligne de
  joueur ouvrant un formulaire restreint aux types pertinents pour un joueur
  (mort, crédit, remboursement, défaut/faillite/prison), et (b) six boutons
  d'actions générales directement sur la page (masse monétaire, un joueur
  quitte, rupture technologique, investissement banque, bilan final banque,
  fin de partie).
- **Investissement/bilan banque** : classés comme actions générales sans
  joueur associé (le modèle de données n'a pas de concept de "joueur banquier"
  - point vérifié explicitement avec l'utilisateur, qui a confirmé cette
  interprétation dans la version corrigée de son retour).
- **Toast "Fin de tour"** affiché 3 secondes quand le compte à rebours atteint 0.

**Deux vrais bugs trouvés et corrigés en travaillant** (pas de simples
suppositions) :
1. `openDialog()` ne gère pas les erreurs asynchrones : elle fermait la boîte
   de dialogue immédiatement, sans attendre que l'appel réseau (souvent
   asynchrone) se termine. Ça n'avait causé aucun problème visible jusqu'ici
   (aucune saisie ne pouvait échouer), mais empêchait d'afficher un message
   d'erreur en cas de nom dupliqué au renommage. Corrigé : `onsubmit` attend
   maintenant la fin de `onSubmit()` et ne ferme qu'en cas de succès.
2. **Reliquat de code oublié entre deux messages** : le tour précédent
   s'étant arrêté avant d'avoir retiré l'ancien bloc `el("btnNewEvent")`, ce
   bloc était resté dans `app.js` alors que le bouton HTML correspondant avait
   déjà été supprimé - exactement le type de régression déjà rencontré
   précédemment dans le projet (référence à un élément DOM absent, qui aurait
   fait planter tout le script au chargement). Trouvé et corrigé via l'audit
   systématique des ID avant livraison - désormais un réflexe appliqué à
   chaque changement de cette ampleur.

**Validation effectuée** : compilation des 3 modules (aucune régression),
audit exhaustif de tous les ID (`el("...")`, `data-icon`) contre le HTML
réel, capture d'écran générée avec le vrai CSS du projet confirmant le rendu
visuel de la nouvelle structure.

### Algorithme de suggestion des morts (portage fidèle du programme original)

L'utilisateur a demandé de retrouver l'algorithme exact du programme original
plutôt que d'en réinventer un. Le code source complet a été récupéré (dépôt
GitHub/GitLab de jytou, module `HelperUI.java`, fonctions `createDeathSchedule`
et `suggestDeaths`) et porté fidèlement en Java côté `geco-server`
(`GameService.suggestDeaths`), plutôt que traduit dans un langage naturel qui
aurait risqué d'en perdre la subtilité.

**Principe** : une fonction d'interpolation linéaire (`rebornFunction`) calcule,
à tout instant, combien de joueurs *devraient* avoir déjà connu une renaissance
pour que **tous** les joueurs actifs en aient fait l'expérience avant le dernier
tour prévu. Le point de départ de cette interpolation (le "tour de référence")
se **rebase automatiquement** dès que le nombre réel de morts s'écarte de la
prédiction - sans jamais forcer de rattrapage brutal, l'algorithme se contente
de repartir de la situation réelle. La sélection des joueurs suggérés se fait
ensuite aléatoirement parmi ceux qui n'ont *encore jamais* connu la mort.

**Validation effectuée** : le port a été testé avec un scénario concret (4
joueurs, 10 tours, aucune mort après 4 tours), en traçant le calcul à la main
pour vérifier que le code produit exactement le résultat attendu - y compris un
premier résultat de test qui semblait "faux" au premier abord, mais qui s'est
avéré être une erreur dans mon *scénario de test* (mauvaise hypothèse sur le
moment du rebasage), pas dans le portage lui-même, une fois la trace manuelle
refaite correctement. Un second scénario confirme la garantie fondamentale de
l'algorithme : la somme des morts suggérées sur toute la partie est bien égale
au nombre de joueurs actifs.

**Nouvelle route** : `GET /api/games/{id}/suggested-deaths` (lecture seule),
appelée à l'ouverture de l'étape "Décès" de l'assistant de fin de tour, qui
pré-coche les joueurs suggérés dans la liste - l'animateur reste entièrement
libre de modifier la sélection.

### Badges de statut, robustesse des graphiques, assistant de fin de tour en 5 étapes

**Badges de statut par joueur** : dérivés des événements survenus **depuis le
dernier tour** plutôt que d'un champ persistant - vérification faite dans le
moteur : `DEATH`/`PRISON`/`BANKRUPT` ne modifient jamais le champ `active` du
joueur (seul `QUIT` le fait). Un joueur "mort ce tour" ou "en prison" n'est donc
pas distinguable par un simple champ booléen, il faut regarder son dernier
événement relatif au tour en cours.

**Graphiques** : impossible de confirmer la cause exacte sans retour navigateur
(Console, F12) de l'utilisateur, mais renforcé la robustesse en conséquence :
toute la création des graphiques est maintenant dans un `try/catch` qui
n'affiche jamais une zone vide silencieuse - soit le graphique s'affiche, soit
un message d'erreur explicite apparaît (avec l'erreur journalisée en console
pour diagnostic ultérieur). Point à confirmer avec l'utilisateur lors du
prochain test.

**Assistant de fin de tour, désormais en 5 étapes** (contre 4 avant) :
1. **[nouveau]** Bilan des joueurs endettés - pour chacun, accès rapide à
   "rembourse l'intérêt" / "rembourse le crédit" / "ne peut pas payer" (réutilise
   le même formulaire de classification automatique que l'icône "+" d'une ligne
   de joueur, pas de logique dupliquée).
2. Résumé du tour (inchangé).
3. Décès, avec suggestion automatique (ajoutée précédemment).
4. Nouveaux-nés (inchangé).
5. **[nouveau]** Nouveaux crédits - permet d'accorder des crédits aux joueurs qui
   en veulent avant de démarrer le tour suivant (fonctionnalité qui n'existait pas
   du tout auparavant, remontée explicitement par l'utilisateur : "actuellement on
   n'a pas la possibilité de refaire des crédits entre chaque tour").
6. Préparation / démarrage du tour suivant (inchangé, juste renuméroté).

### Chart.js et QRCode.js hébergés localement (confirmation d'un vrai bug)

L'utilisateur a communiqué le message d'erreur exact affiché à l'écran, qui
correspondait précisément au message de repli déjà prévu pour ce cas : le CDN
`cdnjs.cloudflare.com` n'était pas joignable depuis son réseau. Corrigé en
récupérant les vrais fichiers (`chart.umd.js` via le paquet npm officiel
`chart.js@4.4.3`, `qrcode.js` déjà récupéré plus tôt dans le projet) et en les
embarquant dans `public/js/vendor/`, comme le reste des dépendances du projet
(cohérent avec le principe déjà appliqué au PDF de la TRM, aux avatars, etc :
fonctionne sans connexion internet).

### "Nouveau tour" et "Fin de tour" : deux actions distinctes (schéma fourni par l'utilisateur)

Un schéma clair a permis de lever une ambiguïté du retour précédent : ce sont
deux actions **séparées**, pas une seule bouton ouvrant un assistant :
- **"Fin de tour"** (renommé depuis l'ancien bouton "Nouveau tour") ouvre le
  bilan complet (remboursements des joueurs endettés, décès avec suggestion,
  nouveaux-nés, nouveaux crédits).
- **"▶ Nouveau tour"** (nouveau bouton, vert, bien visible) est une action
  simple et directe, sans aucune fenêtre : elle enregistre l'événement de tour
  et relance immédiatement le chrono.

Le passage de l'un à l'autre est piloté par un indicateur côté client
(`state.turnEnded`), le serveur ne distinguant pas ces deux sous-états ("tour en
cours" vs "bilan terminé, en attente du prochain tour") - une modélisation plus
riche côté serveur serait possible mais non nécessaire pour ce comportement,
purement une question d'affichage. Les morts sont désormais enregistrées dès
leur confirmation à l'étape "Décès" (plutôt qu'en différé à la toute fin), pour
que "Nouveau tour" n'ait plus qu'à enregistrer l'événement de tour lui-même.

### Formulaire "Ne peut pas payer" : saisie automatique précisée

Trois précisions supplémentaires de l'utilisateur ont permis de remplacer la
saisie manuelle des cartes par un vrai calcul automatique
(`computeAutoSeizure`, testé avec un scénario complet reproduisant l'exemple
donné) :
1. **Ordre de saisie strict** : jetons d'abord, puis cartes fortes (valeur 4),
   puis moyennes (valeur 2), puis faibles (valeur 1) - une carte est toujours
   saisie en entier, jamais fractionnée, donc le montant récupéré peut dépasser
   la cible visée.
2. **La banque définit un montant cible** ("valeur que la banque décide de
   saisir"), plutôt que de saisir chaque carte une par une.
3. Les champs "Principal"/"Intérêt" sont remplacés, pour ce type d'événement
   spécifiquement, par l'inventaire du joueur (monnaie restante + cartes par
   valeur) : le programme calcule ensuite lui-même ce qui est réellement saisi,
   affiché en direct avant validation.

### Deux vrais bugs trouvés suite à un retour utilisateur en conditions réelles

**Bug 1 - "Démarrer la partie" n'enregistrait aucun événement.** L'ancien
mécanisme (`GameService.startGame`) se contentait de fixer `turnStartedAt` sans
jamais enregistrer d'événement TURN ni faire avancer `turnNumber` - rien
n'apparaissait donc dans l'historique pour le début du tour 1, et le badge
affichait "Tour 0/10" pendant que le chrono comptait pourtant le temps du tour
1. Corrigé : "Démarrer la partie" utilise désormais exactement le même
mécanisme que le bouton "Nouveau tour" (`recordEvent` de type TURN), ce qui
corrige les deux problèmes d'un coup.

**Bug 2 - un crédit accordé dans l'étape "Nouveaux crédits" de l'assistant
fermait le dialogue sans être enregistré.** Cause trouvée : contrairement à
`openDialog()`, la fonction `openEndOfTurnWizard()` ne réinitialise jamais le
gestionnaire de soumission du formulaire `#dlgForm` - il restait donc accroché
à celui laissé par la **dernière** boîte de dialogue ouverte via `openDialog()`
ailleurs dans l'application (ex: "+ Joueur"). Une simple touche Entrée dans un
champ de l'assistant (ex: le montant d'un crédit) déclenchait alors une
soumission implicite du formulaire HTML natif, exécutant ce gestionnaire périmé
et fermant le dialogue - sans jamais exécuter le vrai code de l'étape en cours.
Corrigé en neutralisant explicitement `onsubmit` dès l'ouverture de l'assistant.

**Validation effectuée** : reproduit le bug avec un vrai DOM (jsdom) simulant
exactement le scénario (gestionnaire périmé accroché, soumission implicite du
formulaire déclenchée), confirmé que le comportement défectueux se produit
sans le correctif et disparaît avec.

### Bouton "Valider" invisible : bug confirmé par capture d'écran, corrigé à la racine

L'utilisateur a fourni une capture d'écran montrant la boîte de dialogue
"Nouvel événement" sans aucun bouton "Valider" visible (seulement "Fermer") :
preuve directe, pas une hypothèse. Cause : `openDialog()` corrigeait le
**texte** du bouton ("Valider") mais ne le rendait jamais visible s'il avait
été masqué par l'assistant de fin de tour juste avant (qui le cache
temporairement pour ses propres besoins), et ne réinitialisait jamais le
libellé "Annuler" si celui-ci avait été changé en "Fermer". Concrètement, tout
chemin fermant l'assistant sans repasser par sa fonction de restauration
(notamment "Ne peut pas payer" dans l'étape "Bilan des joueurs endettés", qui
enchaîne directement sur `openPlayerEventDialog`) laissait la boîte de dialogue
suivante inutilisable - aucun moyen de valider quoi que ce soit.

**Corrigé à la racine** plutôt qu'au cas par cas : `openDialog()` restaure
désormais systématiquement l'état par défaut des deux boutons à chaque
ouverture, sans dépendre de la discipline de chaque appelant à faire le
ménage avant. Ce correctif résout d'un coup tous les endroits où ce problème
aurait pu se manifester, pas seulement celui observé dans la capture.

### Inventaire à la mort d'un joueur, et intérêts sur les nouveaux crédits

Deux lacunes confirmées par l'utilisateur ("actuellement, rien ne m'est demandé
à la mort d'un joueur" / "il n'y a que le montant du crédit qui est demandé") :

- **Nouvelle étape intermédiaire** dans l'assistant, entre la sélection des
  morts et les nouveaux-nés : pour chaque joueur qui meurt, un formulaire
  demande sa monnaie restante et ses cartes faibles/moyennes/fortes avant
  d'enregistrer l'événement - remet correctement son capital en circulation à
  la renaissance, comme demandé. La séquence respecte l'ordre précisé par
  l'utilisateur (le bilan des joueurs endettés, où la banque se paie en
  premier, a déjà lieu à l'étape 0, avant cette étape d'inventaire).
- **Champ "Intérêts"** ajouté au formulaire "Nouveaux crédits" de l'assistant
  (jusqu'ici, seul le principal était demandé, l'intérêt était silencieusement
  enregistré à 0 sans que l'animateur ne puisse le choisir).

### Reprendre les joueurs d'une partie existante (option A)

Sur l'écran "Nouvelle partie", un choix "Nouveaux joueurs" / "Reprendre d'une
partie existante" - dans ce second cas, une liste déroulante des parties
existantes puis une liste à cocher des joueurs de la partie choisie (tous
cochés par défaut, décochables). Permet de comparer monnaie dette et monnaie
libre avec les mêmes joueurs, l'intérêt même du jeu.

Choix d'architecture délibéré : implémenté en pur front-end, sans nouvelle
route API - s'appuie uniquement sur `GET /api/games` (liste des parties) et
`POST /api/games/{id}/players` (déjà utilisée pour l'ajout manuel d'un joueur),
appelée une fois par joueur sélectionné après la création de la partie. Reprise
simple par nom (option A, discutée avec l'utilisateur), qui correspond à ce que
faisait déjà le programme original. Une option B plus robuste (un vrai profil
joueur, séparé de la partie, réutilisable de façon fiable sans dépendre d'une
correspondance par nom) a été envisagée et documentée comme piste pour
l'étape 3, quand les profils/avatars seront de toute façon construits.

### Distribution du nouveau DU (monnaie libre, entre deux tours)

Formule confirmée avec l'utilisateur, en s'appuyant sur les règles officielles
(geconomicus.glibre.org/libre_money.html, qui indique une moyenne de monnaie
par joueur de 7 DU) : **DU(t) = masse monétaire / (7 × joueurs actifs)**,
tronqué. Le facteur de croissance "c" de la formule générale DU(t) = c × M(t) /
N(t) vaut donc 1/7 pour les règles standard (4 couleurs, 3 en jeu + 1 en
attente) - pas un paramètre libre à deviner, une conséquence directe du "7"
déjà présent dans la formule de convergence du moteur.

Nouvelle étape de l'assistant de fin de tour, spécifique à la monnaie libre
(remplace "Bilan des joueurs endettés" et "Nouveaux crédits", propres à la
monnaie dette) : pour chaque joueur actif, l'animateur compte ses jetons
actuels (faibles/moyennes/fortes), le DU du tour est ajouté, et le nouveau
total à lui redonner est calculé et affiché en direct.

**Volontairement un pur outil de calcul, sans événement enregistré** : comme
pour le calculateur de saisie automatique en monnaie dette, cette étape aide
l'animateur à faire le bon calcul mental et à distribuer physiquement les bons
jetons, sans prétendre suivre en continu l'inventaire de chaque joueur en
base. La masse monétaire globale continue d'être suivie séparément par la
formule de convergence déjà existante dans le moteur - aucun risque de double
comptage, puisque cette étape ne modifie jamais `game.moneyMass`.

**Validé par un test réel** (scénario à l'équilibre : 4 joueurs, masse
monétaire 28, DU=1 ; joueur avec 5 de valeur en jetons → nouveau total 6).

### Formulaires sensibles au contexte de la partie (retours utilisateur)

`openPlayerEventDialog` (icône "+" d'une ligne de joueur) accepte désormais des
options (`allowedTypes`, `defaultType`, valeurs pré-remplies) plutôt que de
toujours proposer les 5 types possibles :
- **Avant que la partie n'ait démarré** : seul "Nouveau crédit" est proposé
  (principal pré-rempli à 3, intérêt à 1, éditables) - mort/renaissance et
  remboursement n'ont pas de sens avant le premier tour.
- **En plein milieu d'un tour** (hors assistant de fin de tour) : "Mort/
  Renaissance" et "Ne peut pas payer" sont retirés (ces actions n'existent qu'au
  bilan de fin de tour) ; si le joueur a déjà un crédit en cours, le formulaire
  s'ouvre directement sur "Remboursement crédit" plutôt que "Nouveau crédit".
- **Dans le bilan des joueurs endettés** (étape 0 de l'assistant) : le bouton
  "Ne peut pas payer" ouvre directement le formulaire de saisie automatique,
  sans reproposer un choix de type déjà déterminé par le contexte.

**Étape "Nouveaux crédits"** : joueur, montant, intérêt et bouton (désormais
vert) sur une seule ligne. Chaque crédit accordé peut être retiré via une
croix (corrige une fausse manipulation possible, ex. double-clic).

**"Un joueur quitte la partie"** (monnaie dette), entièrement reconstruit
selon le processus précisé par l'utilisateur : sélection du joueur, puis - s'il
a un crédit en cours - remboursement à la banque (intégral, ou "Ne peut pas
payer" en réutilisant le formulaire de saisie déjà existant), puis inventaire
de départ (monnaie restante + cartes par valeur) avant l'enregistrement final
de sa sortie de partie.

### Protection double-clic sur "Nouveau tour", et validations de remboursement

**"Nouveau tour" cliquable pendant un tour** : le bouton était déjà masqué via
CSS pendant un tour actif, mais rien n'empêchait un double-clic rapide
d'enregistrer deux fois l'événement de tour avant que l'affichage ne se
mette à jour (fenêtre de course classique). Corrigé en désactivant le bouton
immédiatement au clic, avant même l'appel réseau, en plus du masquage habituel.

**Remboursement (intérêt seul ou crédit), trois précisions apportées par
l'utilisateur** :
- Si la dette totale d'un joueur dépasse la masse monétaire actuellement en
  circulation, les champs principal/intérêt restent vides par défaut (plutôt
  que pré-remplis à 3/1, ce qui serait trompeur pour un montant de toute façon
  impossible à honorer).
- Passer à "Remboursement intérêt seul" remet automatiquement le principal à 0.
- Validation bloquante avant tout enregistrement : le principal ne peut pas
  dépasser la dette du joueur, l'intérêt ne peut pas dépasser son intérêt dû,
  et leur somme ne peut pas dépasser la masse monétaire en circulation - message
  d'erreur explicite, dialogue qui reste ouvert tant que ce n'est pas corrigé.

**Testé réellement** avec 3 scénarios (remboursement valide, principal excessif,
somme dépassant la masse monétaire) - les 3 se comportent comme spécifié.

### Assistant de fin de partie (dernier tour), et bilan de la banque

Recherche dans le code source original (`StatsFrame.java`) confirmée par
l'utilisateur : **la banque y est traitée comme un "joueur" à part entière**
dans le bilan final, avec ses propres montants accumulés. Bonne nouvelle en
vérifiant notre propre moteur : ces montants (`interestGained`,
`seizedValues`, `moneyInvestBank`, `cardsInvestBank`) sont **déjà suivis en
continu** par le moteur à chaque événement pertinent - pas besoin de rejouer
l'historique, juste de les exposer (ajoutés à `GameDetailDto`).

**Nouveau flux au dernier tour de la partie**, entièrement distinct du flux
normal (remboursements/nouveaux crédits/DU n'apparaissent plus, comme demandé
explicitement) :
1. Bilan des joueurs endettés (étape déjà existante, réutilisée telle quelle -
   chaque joueur avec un crédit en cours doit payer la banque en premier).
2. **Nouveau** : chaque joueur actif quitte la partie - inventaire (monnaie +
   cartes par valeur) demandé pour chacun, dans le même esprit que "Un joueur
   quitte la partie" mais pour tout le monde d'un coup.
3. **Nouveau** : écran de félicitations avec le bilan de la banque affiché
   (les 4 montants ci-dessus), puis enregistrement de l'événement de fin de
   partie.

Le déclenchement (détection "on est au dernier tour") se fait à l'ouverture de
l'assistant lui-même (`game.turnNumber >= game.nbTurnsPlanned`), ce qui couvre
naturellement les deux déclencheurs demandés (clic manuel sur "Fin de tour", et
countdown à 0 qui ouvre déjà l'assistant automatiquement depuis un correctif
précédent) sans code supplémentaire.

La liaison entre une partie dette et une partie libre (redirection automatique
vers les stats ou vers une nouvelle partie pré-remplie) est explicitement
**mise de côté pour l'instant**, à la demande de l'utilisateur - un concept de
données qui n'existe pas encore et mériterait sa propre réflexion.

### Documentation du code, pour prise en main par un tiers

Demande explicite de l'utilisateur : que le projet reste facile à reprendre par
n'importe qui. Deux ajouts concrets plutôt qu'une déclaration d'intention :
- **`docs/00-vue-ensemble.md`** (nouveau) : point d'entrée pour quelqu'un de
  nouveau sur le projet - structure du dépôt, comment lancer l'app, où trouver
  quoi, philosophie des choix techniques. Distinct de ce fichier-ci
  (`03-architecture-technique.md`), qui reste un journal chronologique utile
  pour comprendre le RAISONNEMENT derrière chaque décision, mais long à lire
  d'une traite et pas pensé comme point d'entrée.
- **En-tête de `app.js` réécrit** avec une vraie carte des sections du fichier
  (le plus gros et le plus complexe du projet) - et un commentaire obsolète
  corrigé au passage ("chargé via CDN" ne correspondait plus depuis le passage
  à un hébergement local des bibliothèques tierces).

### Boucle infinie de l'assistant : vraie cause trouvée et corrigée

L'utilisateur décrivait "une sorte de boucle infinie qui repose sans arrêt les
mêmes questions". Cause trouvée : "Ne peut pas payer" déclenché depuis le
bilan des joueurs endettés fermait tout l'assistant (`renderGameDetail()`,
retour complet au tableau de bord) au lieu de revenir à cette étape. Combiné
au fait que `renderGameDetail()` rappelle `startTurnTimer()`, qui réinitialise
`endToastShown` à `false` - si le compte à rebours était déjà à 0 au moment de
cette fermeture involontaire, le tout premier `update()` suivant redéclenchait
`openEndOfTurnWizard()` immédiatement, créant la boucle.

**Corrigé à la racine** : nouveau paramètre `onSuccess` sur `openPlayerEventDialog`
(symétrique à `onCancel`, déjà existant), qui permet de revenir à une étape de
l'assistant plutôt que de le fermer. Un détail technique important : le simple
fait d'appeler `onSuccess()` ne suffit pas, il faut aussi empêcher `openDialog()`
d'appeler `dlg.close()` juste après (sinon la boîte de dialogue nouvellement
repeuplée par `onSuccess` se referme aussitôt) - fait en levant une exception
après l'appel à `onSuccess()`, sur le même principe déjà utilisé pour les
erreurs de validation.

**Le bouton "Fermer" est retiré des étapes de l'assistant** (demande explicite,
reformulée trois fois) : il n'a plus lieu d'être maintenant que la cause réelle
du blocage est corrigée - l'assistant doit être suivi jusqu'au bout.

### Pause du chrono, vraiment partagée entre tous les écrans

Jusqu'ici documentée comme limitation volontaire ("pause visuelle locale,
non partagée"), corrigée à la demande de l'utilisateur : nouveau champ
`pausedRemainingSeconds` sur `Game` (au lieu d'un indicateur purement côté
client), deux nouvelles routes (`POST /turn/pause`, `POST /turn/resume`),
diffusées par WebSocket comme le reste - le canal existant est déjà générique
(rafraîchit sur réception de n'importe quel message pour la partie affichée),
aucune modification nécessaire de ce côté-là pour que les autres écrans
(tableau de bord ET assistant, puisqu'ils partagent le même minuteur en
arrière-plan) se synchronisent automatiquement.

**Testé mathématiquement** (pas seulement compilé) : scénario avec un délai de
10 minutes simulé entre le clic pause et le clic reprise, confirmé que le temps
restant affiché est identique avant et après - la pause "gèle" bien le temps.

Le bouton "+30s" a aussi été adapté : s'il est actionné pendant une pause, il
ajoute directement au temps figé plutôt que de décaler `turnStartedAt` (qui ne
pilote plus l'affichage tant que la pause est active).

**Étape 3, mise à jour du 31/08/2026** : ce même champ `pausedRemainingSeconds`
pilote maintenant AUSSI le blocage des échanges par QR code entre joueurs -
remonté par l'utilisateur : "lorsque le compte à rebours s'arrête... les
transactions depuis le smartphone... soient bloquées aussi. Lorsque le compte
à rebours repart, les transactions sont automatiquement possibles de
nouveau." Voir `GameService.isTradingAllowed(Game)` : couvre en réalité trois
cas où le "compte à rebours est arrêté" au sens large (partie pas encore
démarrée, partie terminée, minuteur explicitement en pause) - vérifié côté
serveur à la fois à la création d'une offre et à sa rédemption (jamais
seulement côté client, qui n'affiche qu'un message anticipé pour éviter un
aller-retour serveur inutile). Aucune route supplémentaire nécessaire : la
mise en pause/reprise déjà existante suffit, le champ étant déjà partagé.

### Découverte en creusant "Vente réussie" : `player-view.js` n'avait pas de WebSocket

En construisant l'écran "Vente réussie" (le vendeur doit être notifié
automatiquement dès que sa carte est achetée, remonté par l'utilisateur avec
un code de référence exact), il est apparu que `player-view.js` (l'espace
joueur smartphone) n'avait, contrairement au tableau de bord animateur
(`app.js`, voir `connectWs()`), AUCUNE connexion WebSocket - le vendeur
n'avait donc aucun moyen de savoir que son QR avait été scanné avec succès,
seulement un compte à rebours qui finissait par atteindre 0, indiscernable
d'un QR simplement jamais scanné. Ajouté `connectPlayerWs()` (même schéma que
`connectWs()` côté animateur : une connexion, reconnexion automatique toutes
les 2s si coupée) qui écoute les diffusions de type `"transaction"` déjà
émises par `POST /trade-offers/{code}/redeem` (aucun changement serveur
nécessaire, ce canal existait déjà) et déclenche l'écran de succès dès que
`payload.sellerPlayerId` correspond au joueur courant ET qu'une modal carte
est actuellement ouverte sur une offre (sinon, pas de réaction - le solde/
inventaire à jour restera visible au prochain rafraîchissement automatique,
sans interrompre autre chose que le joueur ferait sur son téléphone).

### Prix automatique par niveau, plus de saisie manuelle (31/08/2026)

Remonté par l'utilisateur : "il faut limiter les risques d'erreurs donc le
nombre de saisies humaines. Tout ce qui peut être automatisé doit l'être...
la valeur de la carte est définie dans le code." Le vendeur ne fixe plus
librement un prix (steppers manuels, désormais réservés au troc - la notion
de "valeur automatique en jetons" ne s'y applique pas). En dette/libre, la
valeur d'une carte est déterminée par son NIVEAU, avec la même formule que
les règles officielles (`geconomicus.glibre.org/libre_money.html` : "les
cartes de valeur la plus basse valent chacune 3, les valeurs moyennes 6, les
valeurs hautes 12" - tresforte extrapolée à 24, absente des règles
officielles à 3 niveaux) :

| Niveau     | Valeur | Jetons (voir `LEVEL_JETON_PRICE`, player-view.js) |
|------------|--------|----------------------------------------------------|
| faible     | 3      | 3 jetons faibles                                    |
| moyenne    | 6      | 3 jetons moyens                                     |
| forte      | 12     | 3 jetons forts                                      |
| tresforte  | 24     | 6 jetons forts (pas de 4e dénomination de jeton)    |

Conséquence directe : le QR de vente est désormais généré IMMÉDIATEMENT à
l'ouverture de la modal carte (voir `openCardModal`), avant même le
retournement - "la personne clique sur la carte, swipe pour la vendre",
aucune étape de saisie intermédiaire. Corollaire ajouté au même moment,
lui aussi remonté par l'utilisateur ("au scan, on vérifie que l'acheteur ait
le montant en jetons") : `GameService.recordTransaction` vérifie désormais
réellement le solde de l'acheteur avant d'accepter une transaction - un vrai
trou jusque-là, aucune vérification n'existait. Le solde est vérifié via
`TradeOfferService.peek()` (consultation sans consommer) AVANT `redeem()`
(qui consomme l'offre de façon atomique), pour ne jamais gâcher le QR d'un
vendeur si l'achat échoue pour cette raison.

### Passe de sécurité (02/09/2026) - en anticipation d'un hébergement accessible depuis internet

L'utilisateur envisage, sans l'avoir encore tranché, d'héberger un jour le jeu
sur un serveur accessible depuis internet plutôt qu'un réseau local d'atelier
uniquement - une question sur les prérequis d'un tel déploiement a mené à
examiner le code existant et à trouver deux failles concrètes, jamais un
problème hypothétique.

**1. Le PIN de partie ne protégeait rien côté serveur.** `GameService.verifyGamePin()`
n'était appelé que par la route `/unlock` elle-même (qui ne fait QUE vérifier
le PIN) - toutes les autres routes de données/administration d'une partie
(`GET /api/games/{id}`, qui renvoie même le PIN en clair dans sa réponse,
création/modification d'événements, gestion des joueurs...) étaient
accessibles à quiconque connaissait (ou devinait, les identifiants de partie
étant séquentiels) un identifiant de partie, PIN ou pas, correct ou non. Le
client (voir `api()` dans app.js) anticipait pourtant DÉJÀ une réponse 403 et
savait y réagir (redemande le PIN via une invite, réessaie automatiquement) -
le mécanisme était à moitié construit, seule la vérification serveur
manquait. Corrigé par une nouvelle méthode `requireGamePin(Context, int)`
dans GecoServer, appliquée à 24 routes identifiées comme relevant strictement
de l'animateur (jamais les routes joueur, protégées par leur propre jeton
d'accès individuel - `Player.accessToken`, un mécanisme différent et déjà
correct). `GET /api/games/compare` (qui accepte PLUSIEURS identifiants de
partie à la fois) traitée séparément : chaque partie demandée est filtrée
individuellement (incluse seulement si non protégée ou si le PIN fourni lui
correspond), plutôt que de tout rejeter si les parties comparées ont des PIN
différents.

Classification vérifiée par script exhaustif (24 routes protégées, 28
laissées ouvertes à raison : jetons joueur, inscription publique, offres
d'échange protégées par leur propre jeton, `/unlock` lui-même).

**2. Les diffusions WebSocket n'étaient pas cloisonnées par partie.**
`broadcast()` envoyait chaque message à TOUTES les connexions ouvertes sur le
serveur, quelle que soit la partie suivie - un filtrage purement côté client
(`if (String(msg.gameId) !== String(state.gameId)) return;`, donc
contournable) faisait le tri. Sans conséquence tant qu'une seule partie
tourne à la fois sur le réseau local d'un atelier, mais un vrai risque de
fuite de données entre parties dès qu'un serveur en héberge plusieurs
simultanément. Corrigé : `Set<WsContext> mSessions` remplacé par
`Map<WsContext, Integer> mSessionGameIds` (session -> partie suivie),
alimentée soit par un paramètre `?gameId=` à la connexion (joueur, qui reste
toujours sur la même partie pendant toute sa session), soit par un message
`{"type":"subscribe","gameId":X}` envoyé par le client à chaque changement de
partie consultée (animateur - `connectWs()` reste ouvert en continu au
travers de plusieurs navigations, contrairement au joueur). `broadcast()` ne
cible plus que les sessions associées à la bonne partie.

**Trouvaille en creusant ce second point** : la diffusion `game_recomputed`
(déclenchée après CHAQUE action animateur) véhiculait `GameDetailDto`, qui
inclut le PIN en clair - un joueur de la même partie (qui connaît forcément
l'identifiant de partie, donc peut se connecter directement à `/ws?gameId=X`
sans passer par l'interface) aurait pu y lire le PIN sans jamais le deviner,
contournant entièrement la protection tout juste ajoutée. Vérifié que le
client n'utilise cette diffusion QUE comme signal pour redemander l'état à
jour via un appel REST classique (déjà authentifié) - jamais lue directement
- avant de retirer le PIN de la charge utile diffusée (`stripPin()`, une
copie du DTO avec pin -> null, jamais des données REST classiques,
uniquement les diffusions).

**3. Aucune limitation de débit n'existait nulle part.** Un PIN à 6 chiffres
ou un code d'échange QR à 6 caractères (32^6 combinaisons), même peu probables
à deviner en un seul essai, restent vulnérables à un grand nombre de
tentatives automatisées sans un tel frein - un vrai risque à l'échelle
d'internet, absent sur un réseau local isolé. Implémentée volontairement
SANS nouvelle dépendance Maven (impossible de vérifier qu'une bibliothèque
tierce se télécharge/compile correctement sans accès réseau dans cet
environnement de développement) : une fenêtre glissante simple, en mémoire,
par adresse IP et par point sensible (`allowRequest()`) - appliquée au PIN
(10 tentatives/minute) et aux codes d'échange QR, consultation et rédemption
confondues (30/minute).

**Limite assumée et signalée à l'utilisateur** : l'ajout de `ws.onMessage()`
côté serveur (réception du message `subscribe`) utilise `Context.message()` -
une méthode de l'API Javalin qui n'a pas pu être vérifiée avec certitude
absolue (aucune dépendance en cache localement, réseau bloqué pour un test de
compilation réel). Tout le reste de cette passe a été vérifié soit par
exécution directe (`bash -n`, `node -c`), soit par simulation de la logique
en Python (comptage exhaustif des routes classifiées, filtrage `broadcast()`,
correspondance champ à champ de `stripPin()`, fenêtre glissante testée sur 4
scénarios) - ce point précis reste la seule zone d'incertitude réelle de
cette session.

**Hors périmètre de cette passe, volontairement** (remonté par l'utilisateur
comme des questions distinctes, pas encore tranchées) : les routes
d'administration GLOBALE du serveur (liste/création de parties, plugins,
réglages, catalogues, langues) restent sans authentification - une question
différente de la protection PAR PARTIE traitée ici, qui nécessiterait un vrai
concept de compte administrateur si un serveur venait à héberger des parties
de plusieurs organisations indépendantes sans lien entre elles.

### Autres correctifs (retours utilisateur)

- **Actions conditionnelles dans le bilan des joueurs endettés** : "Rembourse
  l'intérêt" masqué si déjà à 0 ; "Rembourse l'intérêt"/"Rembourse le crédit"
  masqués si la masse monétaire en circulation est insuffisante pour couvrir le
  montant concerné (ne laissant alors que "Ne peut pas payer"). Testé avec le
  scénario exact fourni (masse monétaire = 1, intérêts déjà remboursés).
- **CSS responsive** : la ligne "Nouveaux crédits" (Joueur/Montant/Intérêt/
  bouton) passe à la ligne plutôt que de forcer un défilement horizontal sur
  petit écran ; correction d'un piège classique de CSS Grid (`1fr 1fr` sans
  `minmax(0, ...)` peut empêcher les colonnes de rétrécir sous leur contenu).
- **Bouton "Fin de tour"** déplacé dans l'en-tête à côté du chrono (il était
  égaré dans le panneau Événements, loin d'être "tout à droite" comme demandé).

### Débordement horizontal des cases à cocher/boutons radio dans les dialogues

L'utilisateur a fait le diagnostic lui-même (désactivation de propriétés CSS
une à une) et proposé un correctif précis : la règle générale `dialog input,
dialog select { width: 100%; padding: 0.55rem; ... }`, pensée pour les champs
texte/nombre/liste, s'appliquait aussi aux cases à cocher et boutons radio, qui
se retrouvaient à vouloir remplir toute la largeur de leur ligne - combiné à
`flex-shrink: 0`, ça provoquait le débordement horizontal observé sur les
étapes de l'assistant contenant une case à cocher (ex. "Démarrer
automatiquement le tour suivant").

**Corrigé de façon plus ciblée** que la proposition initiale : plutôt que de
retirer `width`/`padding` du sélecteur général (ce qui aurait aussi affecté
tous les autres champs texte/nombre/liste de l'app), une règle plus spécifique
(`dialog input[type="checkbox"], dialog input[type="radio"]`) exclut
uniquement ces deux types à la source. 6 endroits de l'app étaient concernés
(pas seulement celui visible sur la capture) : la case "Pénalité d'un jeton",
les boutons radio "Nouveaux joueurs"/"Reprendre d'une partie", les cases à
cocher de sélection des morts, "Démarrer automatiquement le tour suivant", et
la liste de reprise de joueurs - tous corrigés d'un coup.

**Vérifié avec un rendu réel** reproduisant l'écran exact de la capture
d'écran fournie : plus de débordement, case à cocher à sa taille normale.

### Détection réelle de fin de partie (verrouillage des contrôles de tour)

Trou trouvé grâce à une capture d'écran : après l'assistant de fin de partie
(qui enregistre bien l'événement "E"/Fin de partie), **rien côté client ne
vérifiait si la partie était terminée** - le tableau de bord se rafraîchissait
normalement, chrono actif inclus, laissant croire qu'un nouveau tour restait
possible alors que la partie était définitivement close.

Corrigé en dérivant `gameEnded` directement de l'historique
(`game.events.some(e => e.type === "E")`) plutôt que d'ajouter un nouveau
champ côté serveur pour ça - une seule ligne suffit, l'information existe déjà.
Une fois `gameEnded` vrai : chrono arrêté, tous les boutons de gestion de tour
masqués (Démarrer/Fin de tour/Nouveau tour/Pause/+30s), les 6 actions générales
masquées, et un bandeau "🏁 Partie terminée" remplace visuellement la zone du
chrono pour que ce soit sans ambiguïté.

### Bug de fond : code court vs nom complet d'énumération

Le verrouillage de fin de partie ajouté à la session précédente ne se
déclenchait jamais - cause trouvée : `EventDto.from()` (côté serveur) renvoie
`e.getEvt().name()`, c'est-à-dire le **nom complet** de la constante
d'énumération ("END", "INTEREST_ONLY"...), alors que les *requêtes*
d'enregistrement d'événement utilisent volontairement un **code court** à une
lettre ("E", "I"...), voir `EventTypeConverter`. Deux endroits du code
lisaient les événements reçus du serveur en comparant au code court au lieu du
nom complet - le contrôle "partie terminée" (`type === "E"` au lieu de `"END"`)
et la règle "pas d'obligation si intérêts déjà remboursés pendant le tour"
(`type === "I"` au lieu de `"INTEREST_ONLY"`) ne fonctionnaient donc jamais,
silencieusement, malgré des tests unitaires qui passaient (ces tests
utilisaient directement le code court comme donnée d'entrée, sans jamais
passer par le vrai format renvoyé par le serveur - un angle mort du test).

**Recherche exhaustive faite** pour ne pas laisser d'autre occurrence du même
bug : toutes les comparaisons `.type === "..."` du fichier vérifiées une par
une contre les vrais noms de constantes de `EventType` - confirmé qu'aucune
autre occurrence ne subsiste. Validé avec un test Java réel (pas une simple
relecture) confirmant les valeurs exactes renvoyées par `EventType.name()`.

**Autre demande de l'utilisateur** : une fois l'assistant de fin de partie
terminé, retour automatique sur l'écran "Nouvelle partie" plutôt que de rester
sur le tableau de bord (même verrouillé) - la partie est close, plus rien à y
faire dans l'immédiat. Le tableau de bord verrouillé reste néanmoins la bonne
expérience pour re-consulter une partie déjà terminée plus tard (ex. depuis
"Parties récentes") - les deux comportements coexistent, chacun pour son
contexte.

### Un joueur en prison/banqueroute ne doit pas pouvoir demander un nouveau crédit

Remonté avec un exemple précis (Porthos venant d'être mis en prison, toujours
proposé dans la liste "Nouveaux crédits" de l'étape suivante de l'assistant).
Corrigé en réutilisant directement `getPlayerStatusBadge` (même détection que
le badge affiché sur sa ligne de joueur) plutôt que de dupliquer une troisième
fois la logique "événements depuis le dernier tour" - un joueur en prison, en
banqueroute, ou mort ce tour-ci est désormais exclu de la liste des joueurs
éligibles à un nouveau crédit. Testé avec le scénario exact du retour (un
joueur en prison parmi trois joueurs normaux) : bien exclu, les trois autres
restent proposés normalement.

### Assistant bloqué après un décès avec crédit en cours

Remonté avec une capture d'écran caractéristique : le titre de l'étape se
mettait à jour ("Nouveaux crédits") mais le contenu restait celui de l'étape
précédente, symptôme classique d'une exécution interrompue en cours de rendu.
Cause trouvée : `renderStepDeathInventory()` enregistrait bien les événements
de mort mais ne rafraîchissait jamais l'état local de la partie avant de
passer à l'étape suivante, contrairement au reste de l'assistant - les étapes
suivantes travaillaient donc sur des données périmées.

Corrigé à la racine (rafraîchissement ajouté, sur le même principe que les
autres transitions de l'assistant) et, en plus, un filet de sécurité ajouté à
l'étape "Nouveaux crédits" : si le calcul des joueurs éligibles échoue pour une
raison quelconque, l'étape se rabat sur un filtrage plus simple plutôt que de
rester bloquée avec un contenu à moitié à jour - pour qu'une éventuelle cause
non identifiée ne puisse plus reproduire ce blocage.

### Restructuration complète de l'ordre de l'assistant (monnaie dette)

L'utilisateur a fourni un document de spécification détaillé décrivant
précisément le déroulement attendu de l'entre-deux-tours. Changement de fond,
confirmé par ce document : il faut savoir QUI MEURT avant de regarder les
crédits, pas l'inverse - un joueur qui meurt a l'**obligation** de régler son
crédit maintenant (la banque ne peut pas "attendre" avec lui puisqu'il va
disparaître), alors qu'un joueur qui reste en jeu peut très bien continuer à
devoir de l'argent d'un tour sur l'autre, parfois toute la partie, au bon
vouloir de la banque.

**Nouvel ordre** : Décès (sélection) → Bilan des joueurs endettés (deux
listes distinctes : les mourants avec dette, obligatoires - "Continuer" est
bloqué tant qu'ils ne sont pas réglés ; les autres joueurs endettés,
facultatifs) → Inventaire des morts (si décès) → Nouveaux-nés → Nouveaux
crédits → Récap final.

**Un joueur qui meurt (ou n'importe qui au dernier tour de la partie) n'est
jamais mis en banqueroute/prison** - confirmé explicitement par le document
("le joueur ne va pas en prison puisqu'il meurt" / "on ne retrouve pas le
concept de banqueroute ou de prison après le dernier tour"). `classifyCannotPay`
accepte désormais un paramètre `exemptOfStatus` : la banque saisit toujours,
mais la classification se limite à une simple saisie dans ces deux cas.

**Nettoyage de code mort** : l'étape "Résumé du tour" (`renderStep1`), devenue
inaccessible avec ce nouvel ordre, a été retirée plutôt que laissée orpheline -
son contenu utile (crédits accordés, remboursements, intérêts prélevés) a été
repris dans le récap final enrichi, désormais complété par les morts/
renaissances et prison/banqueroute, comme demandé.

**Bug de staleness du même type que celui corrigé précédemment, trouvé en
creusant** : `turnEvents`/`sumBy`, calculés une seule fois à l'ouverture de
l'assistant, ne se mettaient jamais à jour même quand `game` était rafraîchi en
cours de route - remplacés par `computeEventsSinceLastTurn()`, qui recalcule à
chaque appel depuis les données actuelles.

**Autres précisions du document, également implémentées** : info-bulle "Fin du
dernier tour" distincte au dernier tour (au lieu du "Fin de tour" habituel),
affichée aussi bien au clic manuel qu'au compte à rebours à 0 (les deux
déclencheurs se comportaient différemment avant) ; info-bulle "Nouveau tour"
symétrique quand le tour suivant démarre automatiquement depuis la case à
cocher du récap final.

**Testé réellement** : scénario d'un joueur endetté sélectionné pour mourir -
confirmé que "Continuer" est bloqué avant règlement du crédit, puis débloqué
une fois réglé.

**Ce qui reste du document de spécification, pas encore traité dans cette
session** (volume trop important pour une seule livraison) :
- Le "rendu de monnaie" : afficher automatiquement ce que la banque rend au
  joueur si la saisie dépasse le montant visé (ex: une carte forte saisie pour
  couvrir un petit reste rend de la monnaie en retour).
- La case à cocher (décochée par défaut) sur l'écran de fin de partie pour
  rediriger vers les statistiques plutôt que vers "Nouvelle partie".
- Vérifier que la liste des joueurs et la masse monétaire globale se mettent
  bien à jour en direct pendant l'octroi de nouveaux crédits.

### Les 3 derniers points du document de spécification

**Trop-perçu lors d'une saisie** : `computeAutoSeizure` expose désormais
`overshoot` (le montant récupéré au-delà de la cible visée), affiché à
l'animateur dans le formulaire "Ne peut pas payer". Écart assumé par rapport à
la demande initiale (rendre le trop-perçu réparti en dénominations précises,
"X cartes faibles et Y cartes moyennes") : en creusant le calcul, une telle
répartition automatique s'avère quasiment toujours vide dans la pratique -
l'algorithme de saisie épuise systématiquement les jetons/cartes les plus
petits disponibles avant de devoir dépasser la cible avec une carte plus
grosse, donc il ne reste jamais de petite coupure à rendre au moment du calcul.
Plutôt que d'afficher une répartition fausse la plupart du temps, le montant
brut est affiché tel quel - l'animateur choisit physiquement comment le rendre.

**Case à cocher de redirection en fin de partie** : décochée par défaut,
ajoutée à l'écran final de l'assistant de fin de partie ("Afficher les
statistiques de la partie") - cochée, elle redirige vers `renderReport()`
plutôt que vers "Nouvelle partie".

**Mise à jour en direct pendant l'octroi de nouveaux crédits** : `game` (et
l'affichage de la masse monétaire, désormais visible dans cette étape) sont
rafraîchis à chaque crédit accordé, pas seulement à la suppression comme
c'était le cas jusqu'ici.

### Le chrono ne s'arrêtait pas au clic manuel sur "Fin de tour"

Seul le passage naturel du compte à rebours à 0 arrêtait le chrono
(indirectement, via la garde déjà présente dans `update()`) - un clic manuel
sur "Fin de tour" avant l'échéance naturelle laissait l'intervalle tourner en
arrière-plan pendant toute la durée de l'assistant. Corrigé en appelant
`stopTurnTimer()` explicitement dans ce gestionnaire, quelle que soit la façon
dont la fin de tour a été déclenchée.

### Statistiques : seuil de pauvreté, vue avec/sans banque, diagramme temps réel

En creusant l'existant avant de se lancer, bonne surprise : l'essentiel de ce
qui était demandé était déjà là (histogramme, moyenne, écart-type, indice de
Gini, courbe de masse monétaire dans le rapport de fin de partie) - le
périmètre réel restant était plus réduit qu'il n'y paraissait.

**Seuil de pauvreté** ajouté à `FinalReport` (50% de la médiane, convention
statistique courante - ex. Eurostat - assumée en l'absence d'une définition
différente précisée), avec le nombre de joueurs en-dessous. Testé avec un
scénario concret.

**Vue avec/sans banque** (monnaie dette uniquement) : portage d'un concept déjà
présent dans l'app Swing originale (StatsFrame.java) - la banque comptée comme
un "joueur" de plus dans l'histogramme, en réutilisant les montants déjà suivis
en continu par le moteur (intérêts perçus, valeurs saisies, investissements).
Sélecteur ajouté sur l'écran de rapport.

**Diagramme "Crédits en cours par joueur"**, en remplacement du donut de
répartition des richesses jugé peu clair (demande explicite, avec une
explication du donut fournie en réponse) - un diagramme en barres qui montre
la dette actuelle de chaque joueur, **mis à jour en place plutôt que détruit/
recréé** pour que Chart.js anime réellement la transition quand les dettes
diminuent (contrairement aux autres graphiques de l'écran, qui n'ont pas ce
besoin d'animation continue). Le donut d'origine est conservé pour la monnaie
libre, où la notion de crédit/dette ne s'applique pas.

**Reporté, hors périmètre de cette session** : la comparaison agrégée entre
une partie en monnaie dette et une partie en monnaie libre nécessite le
concept de liaison entre deux parties, volontairement mis de côté par
l'utilisateur plus tôt dans le projet - à reprendre ensemble le moment venu.
Le module Galilée (courbes de masse monétaire relative par joueur) reste
prévu pour l'étape 3, comme déjà noté par l'utilisateur.

### "Histogramme" du rapport : reconstruit fidèlement au vrai modèle original

L'utilisateur a fourni une capture d'écran de l'app Swing originale montrant
ce qu'il attendait réellement : une **barre par joueur (nommé)**, avec 3
lignes de référence horizontales (moyenne, écart-type, seuil de pauvreté) -
pas des tranches groupées comme précédemment construit (`WealthBucket`, un
vrai histogramme statistique au sens strict, mais pas ce qui était demandé).

Code source de `StatsFrame.AggregatedStats` (dessin `Graphics2D` bas niveau)
retrouvé et lu pour comprendre exactement la construction : confirme au
passage que le seuil de pauvreté à 60% de la médiane (`mPoors.set(i, median *
0.6)`) était déjà exactement la même formule dans l'original - la correction
faite un peu plus tôt dans la session était donc la bonne valeur.

**Écart assumé par rapport à l'original**, sur la ligne "Écart-type"
uniquement : l'original la dessine sur une échelle en pourcentage séparée
(0-150%, l'écart-type y étant stocké comme un coefficient de variation), un
mécanisme à double échelle qui aurait pu prêter à confusion une fois modernisé.
Choix fait ici : la ligne "Écart-type" est positionnée à **moyenne - écart-
type**, en valeur absolue, **sur la même échelle que les barres et les deux
autres lignes** - directement comparable, plus simple à lire, tout en gardant
le même esprit (une bande de référence sous la moyenne).

Reconstruit avec un graphique Chart.js mixte (barres + lignes superposées,
supporté nativement), testé avec un scénario reproduisant l'esprit de la
capture fournie.

### Monnaie libre : décès avant DU, et distinction mourant/non-mourant

Précisé par l'utilisateur : en monnaie libre aussi, il faut savoir **qui
meurt AVANT** de faire les inventaires - l'étape "Décès" (déjà construite pour
la monnaie dette, `renderStep2`) est donc réutilisée telle quelle en tête de
l'assistant pour les deux systèmes monétaires, plutôt que dupliquée.

**Distinction importante à l'étape suivante**, désormais implémentée : un
joueur qui **reste en jeu** garde son inventaire actuel, auquel le DU
s'ajoute (calcul indicatif, comme avant) ; un joueur qui **meurt ce tour**
voit son inventaire dressé puis renaît avec le **DU seul** (pas ses
anciennes pièces + DU) - un vrai événement de mort est donc enregistré pour
lui (même principe que l'inventaire des morts en monnaie dette), là où
l'étape restait jusqu'ici un pur outil de calcul sans aucun enregistrement.

Le récap final (`renderStep4`) masque désormais les lignes propres au crédit
en monnaie libre (aucun sens dans ce système), remplacées par le montant du
DU distribué ce tour-ci.

**Testé réellement** avec un scénario contrastant un joueur qui meurt (9 de
patrimoine avant, doit repartir avec le DU seul = 3, pas 12) et un joueur qui
reste (5 + DU 3 = 8) - comportement confirmé conforme.

## Ce qui n'a volontairement pas changé

Sur l'ensemble de ces étapes, **aucune ligne de la logique métier
(`Game`/`Player`/`Event`/calculs TRM/monnaie dette) n'a été modifiée** — seules les
annotations techniques de persistance/sérialisation ont été renommées. C'est un
choix délibéré : cette logique est le cœur du projet, elle a été conçue et
éprouvée par jytou et la communauté, et toute réécriture serait un risque inutile
pour la fiabilité des résultats produits par le jeu.

## Prochaines étapes techniques envisagées

- Étoffer l'API REST et le front (écran de statistiques en temps réel, gestion
  complète des crédits/remboursements).
- Étape 3 : routes d'inscription joueur via QR code, gestion de sessions
  multi-clients, script d'installation Docker.

### Note d'architecture (06/09/2026) : ce qui sera commun à troc/dette, ce qui sera propre à chacun

Remontée par l'utilisateur en prévision de l'extension du smartphone aux
systèmes troc et dette (pas encore commencée à cette date) - à garder à
l'esprit pour ne pas coder ces mécanismes de façon trop spécifique à la
monnaie libre, ce qui compliquerait leur réutilisation plus tard :

**Mécanismes COMMUNS aux trois systèmes monétaires (déjà construits pour la
monnaie libre, à réutiliser tels quels)** :
- La pioche de cartes et l'encaissement automatique des carrés (voir
  `CardSquareEvent`, `GameService.checkAndCashInSquares`,
  `computePlayerCardInventory`) - un mécanisme de cartes, indépendant de la
  façon dont on les paie.
- La synchronisation avec le compte à rebours de tour (voir
  `GameService.isTradingAllowed`, qui bloque les échanges hors tour actif -
  ne dépend d'aucun système monétaire).
- Le comptage/l'affichage des cartes détenues (`Player.startingCardsJson`,
  `cardInventoryResetAt`, l'écran "Mes cartes" et son regroupement par
  valeur/catégorie/quantité).

**Le comptage des jetons (`computeTradeBalance`, la lecture des points de
contrôle `WEALTH_CHECKPOINT`)** est un mécanisme de la monnaie LIBRE, mais
sera AUSSI commun à la monnaie DETTE (qui utilise elle aussi des jetons entre
joueurs, contrairement au troc).

**Ce qui sera PROPRE à chaque système, jamais partagé** :
- Monnaie dette : tout ce qui touche à la banque et aux crédits (émission,
  remboursement, intérêts) - un mécanisme entièrement absent de la monnaie
  libre et du troc.
- Troc : un système d'échange de cartes SANS jetons - une transaction "carte
  contre carte(s)" directe, à part entière, sans passer par
  `computeTradeBalance` ni aucun calcul de valeur en jetons.

### Note d'architecture (07/09/2026) : futur choix "mode jetons" vs "mode monnaie numérique"

Remontée par l'utilisateur, à prévoir pour plus tard (pas encore commencée à
cette date - la priorité reste de finir et tester le mode jetons ci-dessus) :
sur l'écran des paramètres, pour une partie avec smartphones, l'animateur
pourra choisir entre deux modes :

- **Mode jetons** (celui qu'on construit actuellement, voir la section
  "Traçabilité réelle des jetons par dénomination" plus haut) : simule les
  jetons physiques faible/moyen/fort d'un Geconomicus classique, avec rendu
  de monnaie si besoin.
- **Mode monnaie numérique** (à construire) : plus de dénominations du tout -
  chaque joueur n'a qu'un MONTANT GLOBAL, comme un compte bancaire simple.
  Simplifie en cascade : plus besoin de `findPaymentWithChange`/
  `tryMakeChange` (une transaction ne fait que soustraire/ajouter une valeur,
  jamais de "compte exact" à trouver), et le formulaire d'inventaire de
  l'assistant à l'entre-deux-tours n'aurait plus qu'UN SEUL champ par joueur
  (au lieu des trois - faible/moyen/fort - actuels).

Point de vigilance pour l'implémentation future : concevoir le nouveau champ
de configuration (ex. `Game.jetonMode` ou similaire) et les DEUX chemins de
code (transaction, formulaire d'inventaire, affichage smartphone) de façon à
ce qu'ils cohabitent proprement dans le même système de monnaie libre - pas
un système monétaire de plus, seulement une variante d'affichage/mécanique à
l'intérieur de la monnaie libre existante.

### Refonte majeure (09/09/2026) : le DU était confondu avec un simple décompte de jetons

Remontée par l'utilisateur, après plusieurs sessions de test réel en
conditions réelles : "le programme actuel confond le DU et la monnaie...
l'assistant prétend donner 1 DU mais il ne donne qu'1 jeton car il confond
le jeton et le DU." L'ancienne formule (`masse / (7 × joueurs actifs)`,
document au §4.2 du cahier des charges) était une approximation qui ne
correspondait pas à la vraie Théorie Relative de la Monnaie.

**Formule TRM exacte** (vérifiée par recherche, plusieurs sources
concordantes) :

```
DU = c × (masse_monétaire / joueurs_vivants)
c  = ln(ev/2) / (ev/2)
```

où `ev` (espérance de vie) a été confirmée par l'utilisateur comme étant la
durée simulée de la partie précise (nombre de tours × 8 ans - convention du
jeu déjà en place, "80 ans / 10 tours"), jamais une référence fixe à 80 ans.
Vérifié numériquement : `c≈9,2%/an` pour `ev=80` ans, exactement la valeur
de référence documentée par la TRM.

**Deuxième bug trouvé en testant, pas en lisant le code** : faire grandir
la masse monétaire globale de façon INDÉPENDANTE (une formule côté serveur,
une autre côté client pour les jetons réellement distribués, chacune avec
son propre arrondi) crée un écart qui peut s'accumuler progressivement dès
que "Valeur d'une pièce faible" ne divise pas exactement la dotation de
référence. Corrigé en profondeur : la masse monétaire n'est plus jamais
ajoutée de façon indépendante - elle est **recalculée directement comme la
somme réelle des jetons physiquement détenus par tous les joueurs actifs**
(`Game.computeMoneyMassFromActivePlayersJetons`), garantissant une
cohérence parfaite par construction. Vérifié par simulation exhaustive sur
135 configurations différentes (2 à 8 joueurs, 9 valeurs de "Valeur d'une
pièce faible", 3 durées de partie) sur 10 tours chacune : pire écart
observé = 0,5 unité monétaire (la limite théorique incompressible avec des
montants entiers), et surtout, cet écart ne grandit jamais avec le temps.

**Prix des cartes fixé en DU**, également remonté par l'utilisateur : "il
faut fixer le prix d'une carte de monnaie libre en DU. Par exemple, une
carte faible est égale à 0.5DU." Uniquement pour la monnaie libre suivie
par smartphone - la monnaie dette garde son prix fixe en jetons, le mode
classique (libre sans smartphone) reprend le code existant, non concerné.
Un prix qui varie donc réellement d'un tour à l'autre désormais, suivant le
DU courant, contrairement à l'ancien système de valeur abstraite fixe.

**Décision de conception prise avec l'utilisateur** : garder le système de
jetons entiers (avec une imprecision résiduelle minime et bornée, prouvée
par simulation) plutôt que de passer à des montants exacts mais avec
plusieurs décimales - pour préserver l'ancrage pédagogique concret du jeu
(des jetons qu'on peut compter) et la cohérence avec le mode classique.

**Simplification connexe** (même session, avant la refonte du DU) : depuis
que le DU est toujours distribué en jetons faibles uniquement, les jetons
moyens/forts ne sont plus jamais réellement en circulation en mode
smartphone - simplifié en conséquence : un seul champ "Jetons" dans tous
les écrans de l'assistant (plus de détail faible/moyen/fort), et retiré de
l'affichage des écrans Accueil/Profil du smartphone.

**Nouveau système de journalisation**, remonté par l'utilisateur après
plusieurs sessions de débogage ralenties par des échecs silencieux : "un ou
plusieurs moyens à mettre en œuvre... pour ne plus avoir d'erreur
silencieuse et toujours avoir des logs ou des pistes en cas de problème...
aussi bien sur le serveur que sur les applications smartphone des joueurs
ou l'application de l'animateur." Gestionnaires d'exception globaux côté
serveur (`GecoServer.java`), capture automatique côté client (erreurs JS
non attrapées, promesses rejetées, requêtes réseau échouées) avec un
panneau de diagnostic consultable/copiable sur smartphone (pas d'outils de
développement disponibles là-bas). A permis de trouver et corriger, le soir
même, un vrai bug (un accroc réseau passager effaçait toute l'application
du joueur) - la valeur de ce système a été démontrée en conditions réelles
dès sa mise en place.

**Monnaie dette + smartphone (17/09/2026)** : demande explicite de
l'utilisateur, avec une question d'architecture posée directement - "est-il
possible de mettre le système de gestion de la pioche commun aux différents
types de parties (monnaie dette, monnaie libre et troc) ? Ainsi, si je
détecte un bug, je le notifie et il sera pris en compte sur les trois
systèmes en même temps." Réponse trouvée en auditant le code existant :
`checkAndCashInSquares` (le mécanisme du carré lui-même) était déjà
entièrement agnostique du système monétaire - seules
`captureDeckPlayerCountIfNeeded`/`dealStartingHandsForLibreIfNeeded`
excluaient explicitement la dette (et le troc, rejoint le lendemain, voir
plus bas). Élargies : un même correctif sur la pioche bénéficie désormais à
plusieurs systèmes à la fois, exactement comme demandé.

Réutilise donc directement l'infrastructure de la monnaie libre (pioche
partagée par modèle, carrés, `Player.jetonWeak` pour un compte réel et
mutable) avec les adaptations propres à la dette : "1 jeton faible = 1
unité monétaire", plus de jetons moyens/forts, prix des cartes fixe en
jetons faibles (3/6/12/24, même barème de valeur qu'avant), terminologie
"unités monétaires" au lieu de "jetons" (uniquement pour un joueur
réellement suivi par smartphone, jamais pour la dette classique). Un vrai
bug trouvé en jouant plusieurs parties complètes via l'API REST plutôt
qu'en se contentant d'une relecture de code (méthode déjà éprouvée dans ce
projet, voir plus haut) : `NEW_CREDIT`/`REIMB_CREDIT`/`INTEREST_ONLY` ne
mettaient jamais à jour `Player.jetonWeak` - un crédit accordé n'alimentait
donc jamais le solde physique du téléphone du joueur. Un second bug trouvé
en seconde relecture indépendante (l'utilisateur a explicitement demandé la
mise en place d'un second agent de contrôle pour cette phase de travail,
suivi depuis pour toutes les phases suivantes) : un achat de carte ne
déplaçait pas non plus réellement les jetons entre acheteur et vendeur en
dette+smartphone. Les deux corrigés le jour même, voir l'historique des
commits (`ba1e8d8`, `5d2d5cd`, `50c175c`, `a044d72`).

**Monnaie troc + smartphone (18/09/2026)**, suite directe du travail de la
veille sur la dette. Même question d'architecture reposée et reconfirmée
pour le troc : la pioche/le carré sont désormais partagés par les **trois**
systèmes monétaires sans aucune exclusion. Contrairement à la dette, le
troc n'a par principe "jamais de monnaie ni de jeton d'aucune sorte" (voir
`docs/10-etape-plugins-troc.md`) - seule la mécanique de CARTES (modèles,
carrés) est concernée par le partage, jamais une notion de jeton.

Le système d'échange smartphone du troc a été **entièrement repensé** sur
demande explicite de l'utilisateur, qui a fourni une proposition de
parcours détaillée (carte retournée → QR → bouton "Échanger" → scan de la
carte de l'autre joueur) : remplace un ancien mécanisme (quantité de biens
négociée via des compteurs) jamais réellement implémenté en pratique faute
de pioche partagée pour le troc avant ce jour. Deux règles de validation
ont été confirmées explicitement par l'utilisateur (question posée par
Claude, réponse actée) avant toute implémentation : même valeur obligatoire
(jamais faible contre fort) et réciprocité BIDIRECTIONNELLE (chacun des
deux joueurs doit déjà posséder au moins un exemplaire du modèle qu'il va
recevoir). Voir `docs/10-etape-plugins-troc.md` pour le détail complet des
règles et `CLAUDE.md` pour les fichiers/méthodes concernés
(`GameService.recordCardSwap`, `Transaction.forCardSwap`).

Trois bugs réels trouvés en campagne de test (là encore, en jouant de
vraies parties via l'API REST, jamais en se fiant à une simple relecture) :
un carré resté non auto-encaissé après un achat en dette+smartphone (bug de
la veille, découvert seulement maintenant faute d'avoir déclenché un carré
par hasard le 17/09/2026), le classement en direct jamais mis à jour pour
un joueur troc+smartphone (`Player.weakGoods&co`, jamais touchés par le
nouveau mécanisme d'échange direct), et - trouvé spécifiquement par le
second agent de relecture indépendante - la vérification "même valeur"
comparait des niveaux déclarés PAR CHAQUE CLIENT, jamais revérifiés côté
serveur contre le vrai catalogue : un client modifié aurait pu faire passer
un échange faible-contre-forte pour valide. Les trois corrigés le jour
même, voir l'historique des commits (`957b0f5`, `6af249a`, `997d715`).

**Méthode de travail consolidée sur ces deux chantiers** (à retenir pour la
suite) : (1) auditer le code existant et poser les questions d'architecture
ouvertes AVANT de coder plutôt que de deviner ; (2) pour toute règle
ambiguë touchant à une mécanique de jeu sensible (ici, la réciprocité d'un
échange), poser une question fermée à choix multiples plutôt que de
présumer une interprétation ; (3) une fois implémenté, rejouer de VRAIES
parties complètes via l'API REST (jamais une simulation de la logique en
Python) - c'est systématiquement cette étape, et elle seule, qui a révélé
les bugs réels ci-dessus, invisibles à la seule lecture du code ; (4) faire
relire le travail par un second agent indépendant, qui ne voit que le code
et les résultats, jamais le raisonnement du premier - a trouvé un bug de
sécurité réel (le contournement "même valeur" ci-dessus) qu'une simple
relecture par le même agent n'aurait probablement pas détecté.

### Comptes animateurs multi-session (21/09/2026)

Demande explicite de l'utilisateur : "proposer une version serveur capable
de gérer le multi session avec plusieurs animateurs qui ont chacuns leur
profil et leurs parties." Referme directement la faille laissée
volontairement hors périmètre par la passe de sécurité du 02/09/2026
ci-dessus ("les routes d'administration GLOBALE du serveur... restent sans
authentification - une question différente de la protection PAR PARTIE
traitée ici, qui nécessiterait un vrai concept de compte administrateur").

**Modèle de données** (`Animator`, dans `geco-engine` aux côtés de
Game/Player - même convention que les autres champs propres au web) : login
unique, nom affiché, hash de mot de passe, rôle (`ADMIN`/`ANIMATEUR`),
préférences personnelles (langue, mode de jeu par défaut). `Game.owner`
rattache chaque partie à l'animateur qui l'a créée. L'app Swing
(`geco-app`) ne lit ni n'écrit cette table - comportement inchangé.

**Toute la logique vit côté serveur** (`jyt.geconomicus.helper.server.auth`,
package dédié plutôt que mélangé à `GameService`) :
- `PasswordHasher` : PBKDF2WithHmacSHA256 natif au JDK (pas de nouvelle
  dépendance bcrypt/argon2), 210 000 itérations (recommandation OWASP au
  moment de l'écriture). Choix explicitement **proportionné à l'usage réel
  du projet** (authentification d'une poignée d'animateurs sur un serveur
  associatif LAN, pas un système exposé au grand public) - à revisiter si
  le projet devait un jour accueillir un public large et non maîtrisé.
- `SessionService` : jeton opaque de 256 bits transmis via l'en-tête
  `X-Session-Token` (même convention que `X-Game-Pin` déjà en place, jamais
  un cookie - pas de CSRF/SameSite à gérer en plus). Volontairement **en
  mémoire, sans expiration ni persistance** - un redémarrage de serveur LAN
  est rare et bien visible pour l'animateur (reconnexion en un clic) ; ce
  choix devra être revu pour un serveur public resté allumé longtemps avec
  de nombreux animateurs (voir `docs/13-etape3-etat-et-feuille-de-route.md`,
  "Reste à faire").
- `AnimatorService` : création de compte (le tout premier créé sur un
  serveur neuf devient automatiquement ADMIN et récupère toutes les parties
  orphelines déjà jouées avant l'introduction des comptes - jamais
  d'historique perdu), vérification login/mot de passe (jamais de
  distinction dans la réponse entre "login inconnu" et "mot de passe
  incorrect", pour ne pas révéler quels comptes existent), réinitialisation
  de mot de passe (réservée à ADMIN).

**Câblage côté routes** (`GecoServer`) : `requireAdmin`/`requireAnimator`
protègent désormais les routes de réglages/catalogues/plugins/comptes
(ADMIN uniquement) et la création/liste des parties (tout animateur
connecté, mais un non-ADMIN ne voit que les siennes -
`GameService.listGamesByOwner`) ; `checkGameOwnership` interdit à un
animateur non-ADMIN d'agir sur une partie qui ne lui appartient pas, en
plus - jamais à la place - du PIN par partie déjà en place depuis le
02/09/2026. Même frein de débit que `/unlock` sur `/api/auth/login` (10
tentatives/minute/IP) - un mot de passe se devine par force brute
exactement comme un PIN.

**Phase 4, même session** : préférences personnelles par animateur
(langue, mode de jeu par défaut) - avant les comptes, ces réglages étaient
globaux et modifiables par n'importe qui ; réservés à ADMIN depuis la
Phase 2 (route `/api/settings`), ce qui retirait de facto la main aux
animateurs simples sur un choix pourtant personnel. Corrigé en distinguant
clairement réglages d'INSTALLATION (partagés, ADMIN) et préférences
PERSONNELLES (`PUT /api/animators/me/preferences`, résolues depuis la
session plutôt que depuis un id dans l'URL - structurellement impossible
de modifier la préférence de quelqu'un d'autre par cette route).

**Ce que ça n'est PAS encore** : un serveur "prêt pour internet" au sens
plein. Le certificat HTTPS auto-signé (`SelfSignedCertService`, en place
depuis l'étape 3 pour l'accès caméra sur réseau local) reste un certificat
non reconnu par les navigateurs - `docs/13-etape3-etat-et-feuille-de-route.md`
liste précisément ce qui manque encore (empaquetage Docker + reverse proxy
Caddy pour un vrai certificat Let's Encrypt, persistance/expiration des
sessions, proportionnalité du hachage à revisiter selon l'échelle réelle).

### Animation "Mort du joueur" (26/09/2026)

Demande utilisateur, avec fichiers de référence fournis (une image de fond
cimetière/lune, deux mockups du texte "MORT DU JOUEUR", un prototype HTML
d'animation Tailwind/Google Fonts, et `cartoon-text.js` - un moteur de
rendu de texte cartoon 3D vectoriel multilingue, avec un exemple d'usage
pour un futur écran "En prison") : "à l'entre deux tours, lorsque les
morts sont annoncés... les smartphones des joueurs déclenchent une
animation."

**Décision de conception soumise à l'utilisateur avant implémentation** :
le prototype HTML fourni utilise un texte "MORT DU JOUEUR" à gradient
orange/cyan codé en dur, sur exactement 2 lignes fixes en français -
incompatible avec l'exigence multilingue du projet (une traduction ne se
découpe jamais comme le français). `cartoon-text.js`, fourni par
l'utilisateur dans le même lot mais pour un usage `i18n.t('jail')`
différent ("En prison"), résout exactement ce problème : rendu 100 %
vectoriel, retour à la ligne automatique selon la largeur réelle,
compatible avec n'importe quelle langue du jeu. Question posée
explicitement (deux options : suivre `cartoon-text.js` avec un style
légèrement différent du mockup, ou reproduire le gradient exact au prix
d'un découpage figé en 2 lignes) - réponse de l'utilisateur : suivre
`cartoon-text.js`. C'est donc le texte multilingue qui prime sur la
fidélité pixel-perfect au mockup, un choix assumé et documenté plutôt que
deviné.

**Mécanique reprise du précédent "carré encaissé"** (voir la revue de code
menée avant implémentation, qui a servi de cartographie complète du
mécanisme existant) :
- Diffusion WebSocket `"death"` avec `playerId`, déclenchée côté serveur
  (`GecoServer`, route `POST /api/games/{id}/events`, juste après
  `broadcast(id, "event", ...)`) uniquement si `event.getEvt() ==
  EventType.DEATH` et `event.getPlayer().getStartingCardsJson() != null`
  - jamais pour `QUIT` (un abandon volontaire n'est pas "une mort"), et
  jamais pour un joueur non suivi par smartphone (mode classique, aucun
  écran à animer). Agnostique du système monétaire PAR CONSTRUCTION :
  aucun test sur `Game.getMoneySystem()`, réutilisable d'emblée par
  dette/libre/troc, comme demandé explicitement ("pourra être réutilisée
  dans les parties en monnaie dette avec smartphone et... en troc avec
  smartphone").
- Client (`player-view.js`) : `msg.type === "death" && msg.payload.playerId
  === state.player.id`, avec une file d'attente
  (`enqueueDeathAnimation`/`drainDeathAnimQueue`) calquée sur
  `enqueueSquareAnimation`/`drainSquareAnimQueue` - par pure prudence
  défensive, puisqu'un joueur ne meurt normalement qu'une seule fois par
  confirmation de l'animateur (contrairement aux carrés, qui peuvent
  s'enchaîner plusieurs fois de suite).
- Overlay plein écran (`.death-anim-overlay`, `position: fixed; inset: 0;`)
  au même niveau que `.square-anim-overlay`, avec un `z-index` légèrement
  supérieur (3050 contre 3000) - un chevauchement entre une mort et un
  carré n'est pas attendu en pratique (les cartes du joueur mourant sont
  remises à zéro), mais autant trancher l'ordre explicitement.
- Timing : dézoom CSS (`transform: scale()`, transition ~0,72s, origine
  proche de la lune dans l'image) puis impact du titre façon coup de
  tampon (~0,45s) - environ 1,2 seconde au total, conforme à la demande
  ("une animation de 1 seconde"). Reste ensuite affichée jusqu'à 5
  secondes au total depuis le déclenchement (pas 1+5=6s), puis referme
  automatiquement et appelle `refreshPlayer()` pour refléter la
  renaissance (nouvelle main, solde remis à zéro).
- Son d'impact synthétisé (Web Audio API, aucun fichier externe) -
  réutilise le même `AudioContext` déjà partagé par
  `playSynthesizedPlayerWhistle` (nouveau tour) plutôt que d'en créer un
  second, contrairement au prototype de référence qui en recréait un à
  chaque appel.

**Vérifié par un premier test Playwright à deux joueurs** (pas seulement
une relecture de code, cohérent avec la méthode établie de ce projet) : le
joueur qui meurt voit bien l'animation se déclencher (overlay actif,
texte rendu en `<svg>` par `cartoon-text.js`, tenue à l'écran le temps
attendu), tandis qu'un second joueur de la même partie ne voit
STRICTEMENT rien sur son propre écran - confirme le ciblage par joueur
plutôt qu'une diffusion à toute la partie, ainsi que la réutilisation
réelle en dette+smartphone (pas seulement en libre). **Ce premier test ne
mesurait pas image par image l'amplitude du zoom** - une limite qui a
permis à un vrai bug visuel de passer inaperçu (voir la seconde relecture
ci-dessous).

**Bug trouvé en testant, pas en relisant le code** : la première version
pointait l'image de fond (`img/death-background.jpg`) vers le contenu de
l'image de fond de l'écran de connexion animateur (tâche précédente,
25/09/2026) - une confusion de chemin de fichier entre deux images
fournies par l'utilisateur au cours de la même session, jamais détectable
par une relecture du CSS/HTML (le nom de fichier référencé était le bon,
seul le contenu réellement copié sous ce nom était faux). Repéré
uniquement via une capture d'écran Playwright réelle de l'animation avant
d'être corrigé - encore un exemple de la valeur de "tester réellement"
plutôt que de faire confiance à une relecture de code, une méthode déjà
documentée plus haut dans ce journal.

**Seconde relecture indépendante (26/09/2026, demandée explicitement par
l'utilisateur pour ce chantier)** : un agent qui n'avait vu ni le
raisonnement ni les captures d'écran du premier travail a rejoué ses
propres scénarios Playwright (dette/libre/troc, deux morts consécutives,
échec simulé du rendu du titre, mode classique) plutôt que de se fier au
rapport fourni - a trouvé trois bugs réels, invisibles à la seule
relecture du code initial :
1. **Le dézoom depuis la lune était quasi invisible** : l'état de départ
   "zoomed-in" (`scale(3.6)`) héritait de la transition CSS de 0,72s
   destinée au DÉZOOM lui-même - l'image partait donc de `scale(1)` vers
   `3.6` puis repartait aussitôt vers `1` pendant les 30ms d'attente
   prévues pour "laisser peindre" cet état, mesuré à un facteur maximal
   réel de ~1,3-1,6 au lieu de 3,6. Corrigé en appliquant l'état de
   départ SANS transition (`transition: none` le temps d'une frame, via
   un forçage de reflow - `void element.offsetWidth`), technique reprise
   à l'identique pour l'overlay lui-même (fondu d'ouverture qui se
   superposait au même dézoom, rendant l'écran normal du joueur
   brièvement visible en transparence).
2. **Erreur "ResizeObserver loop" et badge 🐞 dès la 2e mort d'un même
   joueur** : `titleHost.innerHTML = ""` vidait le conteneur alors que le
   `ResizeObserver` posé par `cartoon-text.js` lors de la mort PRÉCÉDENTE
   restait actif, le faisant redessiner l'ancien titre en plein rappel
   d'observation. `CartoonText.render()` vide déjà lui-même le conteneur
   de façon synchrone avec le nouveau rendu - ce vidage manuel en trop a
   simplement été retiré.
3. **Écran bloqué indéfiniment en cas d'échec du rendu du titre** :
   aucun `try/finally` n'entourait la séquence - une exception (simulée
   par l'agent) laissait l'overlay plein écran actif (`pointer-events:
   auto`, téléphone du joueur bloqué jusqu'au rechargement) et la file
   d'attente bloquée pour toujours (`mDeathAnimRunning` jamais remis à
   `false`). Corrigé par un `try/finally` classique qui garantit la
   fermeture de l'overlay et l'appel à `refreshPlayer()` quoi qu'il
   arrive, en plus de journaliser l'erreur via `pushDebugLog` - jamais un
   échec silencieux.

Corrections supplémentaires apportées à la suite de cette relecture,
signalées comme améliorations plutôt que bugs bloquants : `fontFamily`
explicitement fixée sur `"Sora"` (déjà vendorisée, voir `--font-display`)
dans l'appel à `CartoonText.render` - aucune des polices cartoon par
défaut de la bibliothèque (Luckiest Guy, Rubik...) n'étant vendorisée
dans ce projet, le rendu retombait sur la police système générique ;
`transform-origin` affiné à `50% 44%` (mesure précise de la position de
la lune dans l'image, contre `50% 40%` estimé initialement à l'œil).

Suite de tests automatisés rejouée après ces corrections : toujours 100%
verte (geco-engine + geco-server), aucune régression.

**Troisième relecture (audit de la seconde relecture, demandée
explicitement par l'utilisateur : "un agent qui contrôle que l'agent de
contrôle a bien fait son travail")** : un troisième agent, indépendant des
deux précédents, a rejoué ses propres scénarios plutôt que de faire
confiance aux rapports fournis - a confirmé chacune des mesures précises
de la seconde relecture (facteur de zoom, timings, absence d'erreur
console) en les remesurant lui-même sur un serveur isolé, y compris en
rechargeant délibérément l'ANCIEN code (`54b4d7f`) pour vérifier que ses
propres scripts reproduisaient bien les bugs d'origine avant de les tester
sur le code corrigé. Verdict : la fonctionnalité est prête, aucun défaut
bloquant.

**Une dernière lacune de robustesse trouvée** (le `try/finally` de
`playDeathAnimation` ne protège que sa propre séquence - une exception
levée AVANT lui, ou dans la boucle englobante de `drainDeathAnimQueue`
elle-même, laisserait `mDeathAnimRunning` bloqué à `true` indéfiniment,
plus aucune animation de mort suivante ne se déclenchant jamais) : un
scénario peu probable en usage réel (nécessite une page HTML désynchronisée
de son propre JS), mais corrigé par prudence avec un second `try/finally`
englobant, au niveau de `drainDeathAnimQueue` elle-même.

### Animation "Renaissance !" (27/09/2026)

Demande utilisateur, avec fichiers de référence fournis (une image de fond
ciel ensoleillé/cercle doré vide, une image du même fond avec le texte
"RENAISSANCE !" et un avatar dans le cercle, un mockup du style de texte,
plus les mêmes `cartoon-text.js`/`En_prison.html` déjà fournis pour "Mort
du joueur") : "peux-tu faire de même avec la renaissance du joueur... le
fond dézoome et le texte apparaît comme un coup de tampon, comme pour
l'exemple précédent."

**Question d'architecture posée et tranchée AVANT implémentation** : en
lisant le code du wizard (`app.js`), le bouton qui déclenche l'événement
`DEATH` s'appelle déjà "Valider la renaissance"
(`t("wiz.validate_rebirth_btn")`, sur `wizNextDeathDU`/`wizNextDeathTroc`/
`wizNextDeathInventory`) - ce moteur de jeu ne modélise la mort et la
renaissance QUE comme un seul et même événement (voir `Event.java`, le
même `case QUIT: case DEATH:` qui gère aussi bien la fin de vie que la
redistribution d'une main fraîche). Il n'existe donc structurellement
AUCUN second point de déclenchement distinct pour "la renaissance" à
côté de celui déjà utilisé pour "Mort du joueur" - la seule question
restait de savoir comment articuler les deux animations sur ce même
événement. Question posée explicitement à l'utilisateur (deux options :
les deux à la suite, ou "Renaissance !" seule en remplacement) - réponse :
les deux à la suite. Décision qui a évité un contresens potentiellement
coûteux (construire "Renaissance !" comme si elle avait son propre
événement dédié, pour découvrir ensuite qu'il fallait la fusionner avec
"Mort du joueur").

**Implémentation, sans le moindre changement serveur** : `GecoServer.java`
diffuse toujours le même message WebSocket `"death"` qu'avant (aucune
modification) - tout l'enchaînement vit côté client
(`player-view.js`) : `drainDeathAnimQueue()` appelle désormais
`await playDeathAnimation(); await playRebirthAnimation();` l'une après
l'autre, dans la même boucle/le même `try/finally` déjà en place.
`playRebirthAnimation()` reste une fonction entièrement autonome et
réutilisable en elle-même (aucune dépendance à l'état de "Mort du
joueur") - seul CET enchaînement précis les relie.

**Toutes les leçons de la double relecture indépendante de "Mort du
joueur" (21-26/09/2026, voir plus haut) appliquées dès la première
version, jamais redécouvertes une seconde fois** :
- État de départ du zoom («zoomed-in», `scale(3.6)`) et ouverture de
  l'overlay rendus INSTANTANÉS via `transition: none` + reflow forcé
  (`void element.offsetWidth`) AVANT même d'écrire la première ligne de
  code de la séquence normale - plutôt que de laisser la transition CSS
  du dézoom s'appliquer par erreur à cette mise en place, comme ça avait
  été le cas pour "Mort du joueur" avant correction.
- Aucun `titleHost.innerHTML = ""` manuel avant `CartoonText.render` (qui
  s'en charge lui-même, de façon synchrone avec le nouveau rendu) - le
  bug du `ResizeObserver` qui redessinait un ancien titre à la 2e
  occurrence n'a donc jamais eu l'occasion d'apparaître ici.
- `try/finally` englobant TOUTE la séquence dès le départ, garantissant la
  fermeture de l'overlay et l'appel à `refreshPlayer()` quoi qu'il arrive.

**Position du cercle doré mesurée précisément**, pas estimée à l'œil
(même leçon que le dézoom sur la lune de "Mort du joueur", dont l'origine
avait dû être corrigée après coup) : détection par script Python du plus
gros disque quasi blanc dans l'image fournie
(`img/rebirth-background.webp`) - centre à 49,9%/48,9%, diamètre 45,8% de
la largeur (768×1376px) - utilisés comme `transform-origin` du dézoom et
comme position du cercle contenant l'avatar.

**Bug trouvé en seconde relecture indépendante, corrigé** : la taille de
ce cercle était initialement fixée en `width: 44%` (fraction de la seule
LARGEUR de l'écran) - correct uniquement quand `background-size: cover`
met le fond à l'échelle par la largeur, mais PAS sur un écran de téléphone
plus étroit/haut que l'image (cas fréquent, le fond se met alors à
l'échelle par la HAUTEUR à la place) : le disque doré réellement affiché
devient alors plus grand que prévu, laissant un bandeau blanc visible
autour de l'avatar (mesuré : seulement 77-79% de la taille réelle du
disque sur des résolutions de téléphone courantes). Corrigé en reprenant
le même principe que `cover` lui-même (le plus grand des deux calculs
possibles) : `width: max(44vw, 24,56vh)`.

**Avatar réel du joueur**, jamais un avatar générique : réutilise
`buildProfileAvatarHtml` (déjà utilisé par l'écran Profil, avec son repli
emoji déjà géré si aucun avatar n'est configuré) plutôt que de réinventer
un affichage d'avatar spécifique à cette animation.

**Son distinct**, pensé pour un moment positif : un carillon ascendant à
trois notes (Do5-Mi5-Sol5) synthétisé via Web Audio API, réutilisant le
même `AudioContext` partagé que "Mort du joueur" et le sifflet de nouveau
tour - jamais un fichier audio externe, cohérent avec le reste de l'app.

**Vérifié par un test Playwright dédié** : enchaînement bien séquentiel
(jamais les deux overlays actifs simultanément - vérifié explicitement à
1,5s puis 5,5s après le déclenchement), dézoom échantillonné image par
image (`requestAnimationFrame`) confirmant un démarrage à `scale(3,6)`
maintenu ~90ms avant transition fluide vers `1` (la première tentative de
vérification, avec un simple point de contrôle à un instant fixe, avait
donné un résultat trompeur - artefact de mesure, pas un bug, corrigé en
échantillonnant frame par frame plutôt qu'à un instant isolé), avatar réel
testé avec un avatar de galerie ET avec le repli emoji, aucune erreur
`ResizeObserver` sur la séquence complète (~10,6s), un second joueur de la
même partie ne voit ni l'une ni l'autre animation.

Suite de tests automatisés (geco-engine + geco-server) : toujours 100%
verte, aucune régression - cohérent avec le fait qu'aucun code serveur
n'a été modifié pour cette fonctionnalité.

**Seconde puis troisième relecture indépendantes** (demandées
explicitement par l'utilisateur, comme pour "Mort du joueur") : la
première (voir `docs/13`) a confirmé qu'aucun des trois bugs de "Mort du
joueur" n'était revenu, corrigé un vrai bug propre à cette animation
(avatar invisible en mode "animations réduites" - une opacité posée en
ligne jamais retirée, masquée en usage normal par l'animation CSS mais
pas quand celle-ci est désactivée) et signalé sans corriger le
dimensionnement du cercle avatar sur écran étroit (corrigé ensuite dans
cette même session, voir plus haut). La troisième (audit de la seconde) a
confirmé chaque mesure en la remesurant elle-même, et trouvé un dernier
défaut RÉEL avec une conséquence concrète non anticipée par la seconde
relecture : si `playRebirthAnimation` (ou `playDeathAnimation`) lève une
exception AVANT même d'entrer dans son propre `try` interne (élément DOM
manquant, page désynchronisée de son JS), la boucle `while` de
`drainDeathAnimQueue` était jusqu'ici purement et simplement ABANDONNÉE -
un événement de mort DÉJÀ retiré de la file (`shift()`) ne rejouait
jamais, mais un événement ULTÉRIEUR sans rapport rejouait alors DEUX
cycles complets à la suite (~20 secondes au lieu de 10), sans le moindre
message pour le joueur. Confirmé reproductible en conditions réelles
(élément retiré du DOM avant déclenchement). Corrigé par un `try/catch`
PAR ÉLÉMENT à l'intérieur de la boucle (journalise via `pushDebugLog` et
continue, jamais un abandon silencieux) - même politique d'erreur que
partout ailleurs dans ce fichier, cohérente avec le filet de sécurité déjà
posé sur cette même boucle lors de la relecture de "Mort du joueur" (voir
plus haut, entrée du 26/09/2026) qui ne couvrait, elle, que la remise à
zéro du drapeau `mDeathAnimRunning`, pas la poursuite de la boucle
elle-même. Vérifié par un test Playwright dédié reproduisant exactement
le scénario signalé : les deux échecs simulés sont bien journalisés
individuellement, aucune file ne reste bloquée, et un déclenchement propre
suivant ne rejoue plus jamais qu'un seul cycle (~10s), jamais deux.

**Amélioration complémentaire, non bloquante mais appliquée par
prudence** : la troisième relecture a aussi noté (uniquement simulé dans
le navigateur, jamais vérifié sur un vrai appareil) qu'un navigateur
mobile avec sa barre d'adresse encore affichée calcule parfois `vh` sur la
hauteur AVANT masquage de cette barre, ce qui pourrait légèrement
surdimensionner l'avatar par rapport au cercle réellement visible.
Ajout d'une déclaration CSS dupliquée avec l'unité `dvh` ("dynamic
viewport height", qui suit la hauteur réellement visible) juste après la
déclaration `vh` existante - un navigateur qui ne comprend pas `dvh`
ignore silencieusement cette ligne et garde la précédente, aucun
`@supports` nécessaire. Revérifié à l'identique (207px de diamètre à
390×844, aucune régression) après cet ajout.

Verdict final de cette troisième relecture : fonctionnalité prête, aucun
défaut bloquant restant après ces deux derniers correctifs. Limites
connues, non bloquantes (identiques en substance à celles déjà notées
pour "Mort du joueur") : aucun test sur un vrai appareil iOS/Android
(navigateur headless uniquement), avatar légèrement décentré sur un écran
très large/court (paysage) - jamais par-dessus l'anneau doré, juste pas
parfaitement centré - jugé cosmétique et non prioritaire.

### Timing mort+renaissance ajusté à 2s+3s, vérification en partie réaliste (27/09/2026)

Demande utilisateur, après la mise en place de "Renaissance !" ci-dessus :
"Peux-tu tester sur un vrai téléphone ? iOS Android ? Peux-tu t'assurer
dans une partie test que les écrans ne restent pas mais qu'il se déclenche
bien au bon moment ? Peux-tu modifier les timing puisque les écrans
d'animation de la mort et de la Renaissance s'enchaînent automatiquement
l'un l'autre, je souhaiterais que l'écran de la mort dure 2 secondes et
que celui de la Renaissance dure 3 secondes, ce qui fait un total de 5
secondes."

**Test sur un vrai téléphone (iOS/Android) : impossible dans cet
environnement.** À dire clairement, sans contourner la question : cette
session tourne dans un environnement cloud isolé, sans accès à un
appareil physique - seul Chromium headless (via Playwright) est
disponible. Toutes les vérifications ci-dessous (comme celles des deux
animations elles-mêmes) sont donc faites par ce biais, jamais sur un vrai
téléphone. Signalé explicitement à l'utilisateur dans le retour final,
pas seulement ici.

**Changement de timing** : `DEATH_ANIM_TOTAL_DISPLAY_MS` 5000 → 2000,
`REBIRTH_ANIM_TOTAL_DISPLAY_MS` 5000 → 3000 (`player-view.js`) - remplace
l'ancien couple 5s+5s=10s par 2s+3s=5s, exactement la demande. Vérifié que
la chorégraphie interne de chaque animation (dézoom 720ms + impact 450ms,
~1,2s) tient toujours largement dans ces budgets réduits (reste ~0,8s
d'affichage fixe pour la mort, ~1,8s pour la renaissance, contre ~3,8s
avant) - aucune étape visuelle n'est tronquée par ce changement, aucun
autre code (choix de couleurs, `cartoon-text.js`, sons synthétisés) n'a dû
être modifié.

**Vérification en "partie test" plus réaliste**, délibérément différente
des tests isolés à déclenchement unique utilisés pour les deux animations
elles-mêmes (répond directement à "dans une partie test que les écrans ne
restent pas mais qu'il se déclenche bien au bon moment") : partie à 3
joueurs, plusieurs tours de jeu normal (`"T"`) intercalés AVANT et ENTRE
deux morts distinctes touchant deux joueurs différents à des moments
différents de la session, avec deux onglets Playwright ouverts
simultanément (le joueur qui meurt et un joueur témoin). Résultats (9/9
contrôles passés) :
- Déclenchement de l'animation de mort en <300ms après l'événement
  serveur (jamais un délai perceptible côté joueur).
- Écran de mort refermé à ~2,0s (mesuré : 2047ms et 1961ms sur les deux
  cycles), jamais l'ancien ~5s.
- Renaissance enchaînée immédiatement (début mesuré à moins de 150ms
  après la fin de la mort les deux fois), refermée à ~5,0s au total
  (mesuré : 5048ms et 5058ms) - exactement la demande "un total de 5
  secondes".
- Le joueur témoin (non ciblé par l'événement) ne voit JAMAIS l'overlay
  s'activer, sur toute la durée de l'observation - confirme que le
  ciblage côté client (comparaison de `playerId`) reste correct.
- Dans les deux cas, plus aucun overlay actif 2s après la fin mesurée du
  cycle (marge de sécurité) - aucun écran ne reste bloqué affiché, sur le
  premier cycle comme sur le second, plus tard dans la même session.

Suite de tests automatisés (geco-engine + geco-server) toujours 100%
verte après le changement de timing (seul du JS pur, aucun code serveur
modifié).

**Test sur un vrai téléphone (iOS/Android) : toujours impossible.** Répété
ici pour mémoire (déjà indiqué plus haut) : ni cette vérification, ni les
deux tours de relecture indépendante qui suivent, n'ont pu tester autre
chose que Chromium headless (Playwright) - jamais un appareil physique.

**Deux agents de contrôle, mandat élargi** (demande utilisateur explicite,
27/09/2026) : "Mets en place un agent qui contrôle que tout soit ok au
niveau du code. Ok au niveau de l'exécution et ok au niveau de la
fluidité de la partie. Si ce n'est pas le cas, il faut qu'il modifie et
s'il n'y a pas de bug, il faut qu'il identifie les raisons du manque de
fluidité dans la partie et qu'il me fasse un retour. Mais ensuite en
place un second agent qui contrôle que le premier agent de contrôle est
bien fait son travail." - mandat plus large que les deux tours précédents
(code + exécution RÉELLE + ressenti de fluidité, avec autorité explicite
de corriger directement, et obligation de remonter une cause racine
concrète plutôt qu'une supposition si la fluidité semblait insuffisante
sans bug identifiable).

**Bug réel trouvé et corrigé par le premier agent** : `playDeathAnimation`/
`playRebirthAnimation` protègent leur séquence par un `try/finally`, mais
celui-ci ne protège que d'une EXCEPTION du rendu du titre - jamais d'une
promesse qui ne se termine JAMAIS. Or `CartoonText.render()` attend en
interne `document.fonts.load("900 ... Sora")`, police qui n'est utilisée
nulle part ailleurs sur l'écran joueur et n'était donc téléchargée
QU'AU MOMENT MÊME de la première mort d'une partie, en plein milieu de
l'animation - un simple ralentissement réseau à cet instant précis (pas
forcément un vrai échec) suffisait à laisser l'écran de mort bloqué en
plein écran INDÉFINIMENT (`pointer-events` actif, téléphone du joueur
inutilisable), la file d'attente restant figée derrière. Reproduit
explicitement en retenant artificiellement cette seule requête réseau
(écran resté bloqué au-delà de 14s dans le test).

Double correctif, dans le même fichier `player-view.js`, aucun changement
serveur :
1. Police préchargée dès l'événement `load` de la page (donc AVANT toute
   mort possible dans la partie), pour plus dépendre du réseau pendant
   l'animation elle-même. Volontairement démarré APRÈS `load` plutôt
   qu'avant : un chargement de police qui traîne retarderait sinon `load`
   lui-même (vérifié explicitement avant de choisir cet ordre).
2. Nouvel utilitaire partagé `renderAnimTitle()`, utilisé par les deux
   animations : plafonne l'attente du rendu à 1500ms
   (`ANIM_TITLE_RENDER_TIMEOUT_MS`, très au-dessus d'un rendu normal -
   mesuré 7 à ~190ms y compris processeur ralenti x6) via
   `Promise.race()` - au-delà, la séquence continue sans attendre et
   journalise via `pushDebugLog` (jamais un silence), l'écran se referme
   donc TOUJOURS. Une exception synchrone continue de remonter
   normalement au `catch` déjà en place.

**Seconde relecture indépendante (audit du premier agent)** : a reproduit
le même scénario de façon totalement indépendante (ses propres scripts,
son propre serveur isolé, en interceptant directement la requête du
fichier JS pour comparer le build AVANT/APRÈS le correctif au lieu de
faire confiance au rapport) - confirme intégralement : écran bloqué au-delà
de 14s avant correctif (`mDeathAnimRunning` restant à `true`, un tap sur
l'écran heurtant bien l'overlay au lieu de l'application), fermeture
propre à ~3,5s/~4,5s (mort/renaissance) après correctif dans le pire cas
(rendu qui ne se termine jamais), reprise normale (~2,0s/~3,0s) dès
l'événement suivant. A aussi vérifié spécifiquement le risque introduit
PAR le correctif lui-même (le point le plus délicat d'un `Promise.race`
avec délai : que devient la promesse "perdante" si elle finit quand même
plus tard ?) : le rendu abandonné continue effectivement en arrière-plan
et peut écrire dans le titre après coup, mais toujours dans le bon ordre
(chaque appel attend la même police, donc un ancien rendu ne peut jamais
écraser un rendu plus récent du même titre), sans collision d'identifiants
SVG entre deux titres (`cartoon-text.js` les numérote), et sans effet
visible si l'écran concerné est déjà refermé. Confirme également, en
conditions de réseau lent simulées (400ms de latence, 50 Ko/s), que le
préchargement se termine largement avant que le téléphone puisse même
recevoir un message WebSocket de mort - le filet de 1500ms ne sert donc,
en pratique, que d'ultime sécurité. Suite de tests toujours verte, aucune
régression trouvée, aucun nouveau correctif nécessaire. A aussi confirmé,
en les remesurant lui-même, que les 5 observations "non-bugs" du premier
agent (voir plus bas) n'en sont effectivement pas.

**Fluidité, verdict confirmé par les deux agents** : le budget plus court
ne raccourcit QUE le palier d'affichage fixe après le tampon (~0,9s pour
"Mort du joueur" pleinement affiché, ~1,9s pour "Renaissance !" avec
l'avatar) - la chorégraphie interne (dézoom + impact) reste inchangée et
rien n'est visuellement tronqué, y compris sous processeur ralenti x6 sur
un rendu "à froid" (premier rendu de police de la partie). Observations
notées par le premier agent, jugées non bloquantes par le second (les
deux prédatent ce changement de timing ou sont cosmétiques, aucune n'a
été corrigée) : un bref palier quasi statique (~300-400ms) avant
l'apparition du tampon (paramétrable via `DEATH_ANIM_DEZOOM_MS` si
l'utilisateur souhaite un jour ajuster ce ressenti précis - décision de
conception, pas un défaut) ; le toast "Nouveau tour" (z-index supérieur)
qui peut s'afficher par-dessus l'animation si l'animateur valide un
nouveau tour au même instant (mesuré : ne recouvre ni le titre ni
l'avatar, seulement le bas du décor sur petit écran) ; le bouton de
langue toujours visible par-dessus (cosmétique, préexistant) ; une frame
un peu plus longue (40-100ms) au moment précis où l'animation de
renaissance prend le relais de celle de mort ; un rendu à froid
légèrement plus long (100-160ms) sur le tout premier tampon d'une partie
(construction du SVG de `cartoon-text.js`) sans que cela tronque quoi que
ce soit.

Verdict final de ce troisième tour de relecture : fonctionnalité prête,
aucun défaut bloquant restant après ce correctif. Documentation du
correctif complétée après coup (l'audit du second agent a relevé que ce
fichier ne mentionnait pas encore `renderAnimTitle()` ni le préchargement
de police au moment de sa relecture).

### Campagne de test 2/4/10 joueurs, verrou par partie, carrés fantômes (27/09/2026)

Retour utilisateur sur une vraie partie test (libre + smartphone, 2
joueurs, 8 tours de 3 min) : "Montre mécanique x4" jamais encaissée en
carré, trois modèles "Très forte" à x5. Question posée : "Est-ce que la
révolution industrielle a eu lieue ?" - réponse : non, "Rupture
technologique" (voir plus haut, entrée initiale sur ce mécanisme) ne
change jamais le nombre de cartes requis pour un carré (toujours 4) ni
rien à la pioche - c'est un simple indicateur statistique (facteur de
richesse ×2), déclenché une seule fois par partie. Sa présence dans le
journal de CETTE partie prouvait au contraire qu'un carré avait
fonctionné au moins une fois, orientant l'enquête vers un défaut
intermittent plutôt qu'une panne totale.

Demande complémentaire : revue complète du code, campagne de 3 parties
réelles (2/4/10 joueurs + animateur, 12 tours de 5 min), vérification de
la cohérence des affichages (cartes/jetons/DU) entre smartphones et
tableau de bord animateur, attention à la pioche et aux morts, et surtout
que les échanges restent fluides et jamais bloqués - avec, si un blocage
est trouvé, l'obligation d'en identifier la cause et de proposer une
solution plutôt que de deviner. Mandat des deux agents de contrôle élargi
en conséquence, avec autorité de renvoyer le travail à refaire si le
résultat n'est pas bon (jamais utilisée cette fois : le second agent a
confirmé le fond du travail, seulement demandé deux corrections de
formulation/complétude avant le retour à l'utilisateur, détaillées
ci-dessous).

**Deux causes distinctes trouvées au symptôme exact de l'utilisateur** :

1. **Épuisement des petites pioches (décision de règle, pas un bug)** -
   à 2 joueurs, seuls 3 modèles × 5 exemplaires sont en jeu par niveau
   (règle "N+1 modèles" du 06/09/2026) ; un carré rend puis repioche dans
   la MÊME pioche, qui peut donc ne plus rien avoir de nouveau à offrir.
   Reproduit dans 44 à 52 parties simulées sur 100 (2 joueurs), 32/40 (4
   joueurs), 1/15 (10 joueurs, rare car plus de joueurs = plus de
   modèles). Question soumise à l'utilisateur (voir le retour final) :
   grossir la pioche (option "N+2 modèles", mesurée : fait tomber le taux
   à 13/100 pour 2 joueurs, au prix d'un peu moins de variété par carré)
   ou laisser en l'état.

2. **Vrai bug de concurrence, confirmé et corrigé** - le risque documenté
   dans CLAUDE.md ("Connu, non corrigé" : validation puis écriture sans
   verrou explicite) était jusqu'ici jamais observé en usage réel. Prouvé
   en HTTP réel (rachats simultanés) : jusqu'à +31073 unités monétaires
   créées de rien, jusqu'à 22 exemplaires d'un modèle qui n'en compte que
   5. Corrigé par `GameService.withGameLock` - un verrou en mémoire par
   partie (`ReentrantLock`, `ConcurrentHashMap<gameId, lock>`) sérialisant
   toute opération qui lit puis réécrit l'état partagé d'une partie
   (transactions, carrés, jetons de départ, mise en place de la pioche,
   undo/edit/delete d'événement...). Sûr vis-à-vis du cache EclipseLink
   (aucun réglage de cache dans persistence.xml, aucune écriture SQL
   native hors sauvegarde - le détenteur suivant voit toujours l'état
   validé par le précédent). Sans impact mesurable sur la fluidité
   (latence de rachat : +40ms au 95e percentile sous charge concurrente
   réelle, toujours sous 0,3s). Deux bugs de la même famille trouvés en
   creusant `recordTransaction` (jamais concernée par le correctif
   équivalent du 18/09/2026 sur `recordCardSwap`) : un vendeur pouvait
   présenter plusieurs QR pour le même exemplaire et se faire racheter la
   même carte deux fois ; le niveau (donc le prix en monnaie libre)
   déclaré par le client n'était jamais revérifié. Les deux corrigés en
   dérivant le niveau depuis la pioche de la partie et en revérifiant que
   le vendeur détient bien la carte, sous le même verrou. Commit `9c3e49e`.

**Trois défauts supplémentaires trouvés par la campagne de 12 tours,
corrigés** :
- `isTradingAllowed` comparait `turnNumber >= nbTurnsPlanned` au lieu de
  `>` - bloquait TOUS les échanges pendant l'intégralité du DERNIER tour
  prévu (mesuré : 0 échange possible en tour 12/12). Une partie
  explicitement terminée par l'animateur (événement END) bloque
  désormais aussi les échanges, plus fiable que la seule expiration du
  chrono.
- Le bouton "+30s" du minuteur RECULAIT `turnStartedAt` au lieu de
  l'avancer, RACCOURCISSANT le tour de 30s au lieu de l'allonger -
  présent depuis l'import initial du projet, jamais remarqué jusqu'ici.
- **Trouvé par le second agent de contrôle** (audit du premier correctif
  ci-dessus) : le correctif sur `isTradingAllowed` rouvrait, sans le
  vouloir, une fenêtre où un joueur déjà SORTI de la partie (QUIT via
  l'assistant de fin de partie, ou mort sans renaissance) pouvait quand
  même continuer à acheter/vendre - AVANT ce correctif, le dernier tour
  bloquait tout, masquant ce trou par accident. Reproduit en HTTP réel :
  un joueur rendu inactif achetait quand même une carte, ses jetons
  changeant après que son solde de sortie avait déjà été enregistré.
  Corrigé : `recordTransaction`/`recordCardSwap` refusent désormais tout
  échange impliquant un joueur inactif. Commit `90074c8`.

**Carrés fantômes, trouvés par le second agent de contrôle, corrigés** :
un carré qui ne fait progresser le joueur à AUCUN niveau supérieur
(pioche cible épuisée - conséquence directe du point 1 ci-dessus) était
quand même diffusé comme un VRAI carré : une animation "carré" se
rejouait sur le téléphone à chaque transaction suivante, pour un
résultat strictement nul, tant que le joueur concentrait tout le stock
d'un niveau. Corrigé en persistant TOUJOURS l'événement (conservation des
cartes inchangée - `computePlayerCardInventory` rejoue l'historique des
`CardSquareEvent` pour reconstituer un inventaire ; une première
tentative de ne plus le persister DU TOUT a cassé la conservation,
détectée par `GameServiceFullGameSimulationTest`), mais en ne le
retournant/diffusant plus jamais quand la pioche cible est épuisée -
généralisé de "carte rendue strictement identique" à "toute pioche cible
épuisée" après avoir découvert, en fiabilisant le test associé, que DEUX
modèles distincts d'un même niveau peuvent s'échanger ce rôle de "faux
carré" indéfiniment et consommer les 50 itérations du filet de sécurité
sans jamais atteindre un autre carré pourtant éligible. Question soumise
à l'utilisateur (voir le retour final) : un carré "tresforte" qui boucle
vers "faible" alors que le joueur détient déjà tout le stock du niveau
déclenche quand même une VRAIE révolution (rotation des prix) et donne 1
carte gratuite à chaque fois - un comportement de règle, pas un bug, mais
potentiellement disruptif en cas de monopole d'un niveau.

**Deux bugs de perte d'argent identifiés, non corrigés (redesign
nécessaire, décision utilisateur)** :
- "Annuler"/supprimer/éditer un événement (undo/delete/editEvent) rejoue
  l'historique, et un point de contrôle de richesse écrase les jetons du
  joueur - mais un achat/vente smartphone n'est PAS un événement.
  Résultat : annuler un événement SANS RAPPORT avec un achat smartphone
  peut remettre les jetons du joueur à leur valeur d'AVANT cet achat,
  alors que la carte, elle, reste transférée - l'acheteur obtient la
  carte gratuitement.
- Même cause racine, plus grave en dette+smartphone : chaque
  "Annuler"/suppression REJOUE aussi les crédits (NEW_CREDIT), qui
  RAJOUTENT leur principal aux jetons à chaque rejeu - mesuré : 3
  "Annuler" successifs après un crédit de 10 unités font passer les
  jetons du joueur de 10 à 40, sans que la dette n'augmente d'autant.
  Présent AVANT ce correctif aussi (pas une régression de cette
  campagne).
- Piste de correctif possible, non appliquée (nécessite sa propre revue
  et ses propres tests) : dans undo/delete/editEvent uniquement, ajuster
  les jetons ACTUELS du joueur par la DIFFÉRENCE entre rejouer avec et
  sans l'événement retiré, plutôt que de laisser le rejeu écraser purement
  et simplement leur valeur.
- Bug mineur lié : le graphique "masse monétaire" affiche, pour le point
  "Tour 1", la masse FINALE de la partie au lieu de la masse réelle à ce
  tour-là (même mécanisme de rejeu).

**Nettoyage** : suppression de 1836 fichiers (27 Mo, jsdom/undici,
dépendances de test Node) commités par erreur dans le dossier PUBLIC du
serveur depuis le commit `486a029` - aucun `package.json` du dépôt n'en
dépend, aucune page ne les charge, mais ils étaient servis sans
authentification et embarqués dans le jar.

**Bruit de console navigateur** (signalé par l'utilisateur,
`MaxListenersExceededWarning`/`ObjectMultiplex - orphaned data`, tagué
`contentscript.js`) : confirmé comme du bruit d'extension NAVIGATEUR
(type MetaMask), aucune trace de `EventEmitter`/`ObjectMultiplex` dans le
code de l'application ni dans le dépôt.

**Test sur un vrai téléphone iOS/Android : toujours impossible dans cet
environnement** - seul Chromium headless (Playwright), jamais un
appareil physique, répété pour mémoire dans cette entrée comme dans
toutes les précédentes de cette session.

### Timing plus dynamique pour mort/renaissance, inspiré d'un fichier de référence (27/09/2026, second changement le même jour)

Nouveau retour utilisateur, après le raccourcissement à 2s+3s ci-dessus :
"Concernant l'animation pour les morts/renaissance, les visuels (fonds.png
et textes éditables en html) sont très biens ! On les garde. En revanche,
il faudrait lui donner un autre timing afin de la rendre plus dynamique
quand on joue." - avec un fichier de référence fourni ("test1.html", une
démo autonome dessinant ses propres décors en CSS/JS, jamais utilisée
pour ses visuels, uniquement pour sa CHORÉGRAPHIE : dézoom plus rapide,
flash rouge à l'impact, flash blanc masquant l'enchaînement, durée totale
beaucoup plus courte).

**Question posée avant implémentation** (la durée totale cible n'était
pas déductible du fichier fourni, une simple démo sans fermeture
automatique) : "aussi rapide que la référence" (~1,5s+1,5s≈3s) ou "garder
2s+3s=5s (déjà validé la dernière fois)" - réponse : aussi rapide que la
référence.

**Implémentation** (`player-view.js`, `player.css`, `player-view.html`) :
- `.death-anim-zoom`/`.rebirth-anim-zoom` : transition 0,72s→0,55s, courbe
  reprise du fichier de référence (`cubic-bezier(0.16,1,0.3,1)` au lieu de
  `cubic-bezier(0.15,0.85,0.35,1)`).
- Nouveau `#animFlashOverlay`, un SEUL élément DOM partagé par les deux
  animations (jamais actives simultanément) : `.flash-red`/`.flash-white`
  + `.active`, transition d'opacité 150ms, désactivée sous
  `prefers-reduced-motion`.
  - Rouge à l'impact de "Mort du joueur" : posé instantanément (même
    technique `transition:none`+reflow que l'état "zoomed-in"), jamais
    attendu (fire-and-forget comme le tremblement d'écran/le son juste
    à côté), retiré 120ms plus tard par un minuteur détaché.
  - Blanc au tout début de "Renaissance !" : posé instantanément pendant
    que la scène suivante (déjà zoomée sur le cercle doré) se met en
    place EN DESSOUS, invisible sous le flash ; retiré exactement au
    moment où le dézoom démarre (pas avant, pas après) - la scène se
    révèle donc PROGRESSIVEMENT pendant que le flash s'estompe, plutôt
    que d'apparaître d'un coup une fois le flash retiré. Filet de
    sécurité dans le `finally` de `playRebirthAnimation` : retire le
    flash inconditionnellement si une exception interrompt la séquence
    avant son retrait normal.
- `DEATH_ANIM_ZOOM_START_DELAY_MS` 30→50, `DEATH_ANIM_DEZOOM_MS` 720→550,
  `DEATH_ANIM_TOTAL_DISPLAY_MS` 2000→1500. `REBIRTH_ANIM_ZOOM_START_DELAY_MS`
  30→150 (réutilisé comme durée de tenue du flash blanc),
  `REBIRTH_ANIM_DEZOOM_MS` 720→550, `REBIRTH_ANIM_TOTAL_DISPLAY_MS`
  3000→1500. `*_IMPACT_MS` inchangés (450ms) volontairement : synchronisés
  avec la durée du tremblement d'écran CSS déjà en place, le fichier de
  référence utilise une valeur très proche (400ms) pour son propre
  tremblement.

**Vérifié par le premier agent de contrôle** (mandat : code/exécution/
fluidité, comme les tours précédents) : mesuré indépendamment sur 30+
cycles - mort affichée 1511-1565ms, renaissance enchaînée 2-22ms après et
affichée 1508-1551ms, total 3025-3133ms (3127-3133ms sous ralentissement
CPU ×4) - conforme à la cible. Courbe de zoom réellement appliquée par le
navigateur (vérifié via `getComputedStyle`, pas seulement la déclaration
CSS) : erreur moyenne 0,004-0,008 contre la nouvelle courbe (contre 0,27
pour l'ancienne à 0,72s - preuve que le navigateur applique bien la
nouvelle valeur, pas une valeur mise en cache). Flash rouge synchronisé à
moins de 0,5ms du tampon/tremblement, flash blanc synchronisé à moins de
1ms du début du dézoom des deux côtés. 24 cycles mort/renaissance
consécutifs (y compris morts simultanées à deux joueurs, une mort
survenant PENDANT l'animation d'une autre) : nombre de nœuds DOM stable
(796), zéro minuteur en attente après coup, tas JS plat après garbage
collection forcé - aucune fuite mémoire. Comparaison A/B avec/sans
l'élément de flash : aucune différence mesurable de fluidité (95e
percentile du temps de frame 17,4ms contre 17,3ms). Injection de pannes
(rendu qui échoue, qui ne répond jamais, élément DOM manquant) : dans
tous les cas, écran refermé proprement, file jamais bloquée, cycle
suivant normal.

**Bug réel trouvé et corrigé par le premier agent, confirmé par le
second - AVEC UNE PRÉCISION IMPORTANTE DU SECOND, à retenir pour ne pas
propager une inexactitude dans un futur retour à l'utilisateur** : le
minuteur détaché qui referme le flash rouge (`setTimeout(...,120)`)
retirait "active" de l'ÉLÉMENT PARTAGÉ sans vérifier sa couleur - si "Mort
du joueur" était interrompue par une exception moins de 120ms après
l'impact, "Renaissance !" démarrait aussitôt et reprenait ce même élément
en blanc ; le minuteur du rouge, toujours en attente, retirait alors
"active" du flash BLANC à sa place. Mesuré (première relecture) : flash
blanc tenu 114ms au lieu de 150ms, fondu commencé 37ms avant le dézoom.
Corrigé (commit `f7fa455`) en ne retirant "active" que si l'élément est
encore en mode rouge à cet instant précis - revérifié à 150,2ms/0,3ms
d'écart après correctif. **Le message du commit `f7fa455` cite, à tort,
"un rendu du titre qui échoue" comme exemple concret de scénario
déclencheur - le SECOND agent a démontré expérimentalement que ce cas
précis NE PEUT PAS déclencher le bug** : `renderAnimTitle` se termine
TOUJOURS (avec ou sans erreur) AVANT que le flash rouge ne soit posé dans
le code (l'ordre des instructions le garantit structurellement), donc un
échec de rendu de titre n'a jamais l'occasion d'interrompre la séquence
à ce moment précis. Aucune circonstance de jeu réel identifiée à ce jour
ne peut déclencher ce bug - seule une injection de panne artificielle
(interception réseau modifiant délibérément le JS servi) y parvient. Le
correctif reste un filet de sécurité légitime à garder (défense en
profondeur), mais ne doit pas être présenté comme la correction d'un bug
utilisateur réellement rencontré - erreur de formulation du message de
commit corrigée ici plutôt que par une réécriture d'historique (le commit
est déjà poussé). Le second agent a aussi vérifié explicitement qu'un
minuteur de flash rouge "périmé" (mort interrompue) ne peut jamais
interférer avec le flash rouge d'un cycle ULTÉRIEUR : deux flashs rouges
consécutifs sont nécessairement séparés d'au moins 600ms (50+550ms de
délai/dézoom avant que le second puisse même se poser), largement
au-delà des 120ms du minuteur - vérifié par un test à 3 morts en file,
sous ralentissement CPU ×6 combiné à un blocage du thread principal de
700ms, sans aucune interférence observée.

**Deux points relevés par le second agent, non appliqués, décision
utilisateur en attente** :
1. `ANIM_TITLE_RENDER_TIMEOUT_MS` (1500ms, posé le 27/09/2026 dans le
   tour précédent pour un souci différent - le préchargement de police)
   équivaut désormais à la DURÉE ENTIÈRE d'un écran (1,5s) plutôt qu'à
   une petite fraction comme avant. Mesuré : un rendu pathologiquement
   lent (jamais observé en usage normal - mesuré à seulement 40-105ms
   dans les pires conditions testées) pourrait, dans le pire des cas
   (rendu qui n'aboutit jamais), faire grimper le total à 6s - plus lent
   que les 5s que l'utilisateur vient justement de juger insuffisamment
   dynamiques. Piste proposée par le second agent, non appliquée :
   abaisser ce plafond à 500-600ms (encore 2,5 à 3× le pire rendu normal
   mesuré à ce jour).
2. En mode "animations réduites" (`prefers-reduced-motion`), les deux
   flashs restent affichés mais sans fondu (transition instantanée) -
   conforme aux recommandations d'accessibilité sur les flashs répétés
   (bien en dessous de 3/seconde), mais l'utilisateur pourrait préférer
   les désactiver entièrement pour ce mode plutôt que les garder en
   version instantanée.

**Confirmé sans rapport avec ce changement** (vérifié explicitement par
le second agent à la demande du premier retour) : un message WebSocket
"Nouveau tour" ne déclenche jamais de `refreshPlayer()` sur le
téléphone (code confirmé) - un joueur peut donc voir des valeurs
obsolètes jusqu'à l'actualisation périodique suivante (jusqu'à 5s),
exactement comme n'importe quel autre joueur après n'importe quel tour -
comportement préexistant, non aggravé par ce changement (le pire cas
reste inchangé, seule la fenêtre où il pourrait se produire pendant
l'animation elle-même a changé de forme, sans rien exposer de nouveau).

Verdict final des deux agents : travail prêt à rapporter à l'utilisateur,
aucun correctif de code supplémentaire nécessaire - seules la formulation
du commit `f7fa455` (corrigée ci-dessus) et la documentation (cette
entrée) restaient à mettre à jour.

### Avatar de renaissance : ombre retirée, resserré contre l'anneau, bug de centrage trouvé et corrigé (27/09/2026, troisième changement le même jour)

Retour utilisateur, avec une maquette à l'appui : "Attention à l'écran de
la renaissance qui doit bien prendre l'avatar du joueur, pas un avatar
inventé. D'autre part, t'est-il possible de retirer l'ombre portée sur
l'avatar en essayant de placer l'image au plus proche du cercle pour
donner l'impression que l'image est à l'intérieur du cadre - tout en
conservant l'aspect responsive et sans déformer le ratio hauteur ×
largeur ?"

**Vérifié avant tout changement, déjà correct** : l'avatar RÉEL du joueur
(`buildProfileAvatarHtml`, image de galerie ou SVG personnalisé) était
déjà celui affiché - jamais un avatar générique inventé, sauf repli
emoji légitime si aucun avatar n'est configuré (joueur ajouté à la main
par l'animateur). Confirmé par les deux agents de contrôle sur des
sessions à 4 et 5 joueurs avec des types d'avatar différents (image de
galerie, SVG personnalisé, config manquante) : toujours le bon avatar,
jamais de mélange entre joueurs, jamais un ancien avatar affiché
(`avatarConfigJson` ne peut être modifié qu'à l'inscription, aucune route
ne permet de le changer en cours de partie).

**Deux ajustements CSS sur `.rebirth-anim-avatar-circle`** :
1. `box-shadow` supprimée entièrement (l'ombre portée donnait
   l'impression d'un disque flottant au-dessus du fond plutôt que serti
   dedans).
2. Marge de sécurité resserrée : `44vw/24,56vh` (~96% du disque réel
   mesuré, 45,8%/25,6%) → `45,3vw/25,3vh` (~99%) - quasiment au ras de
   l'anneau doré. `aspect-ratio: 1/1` et `object-fit: cover` (déjà en
   place) garantissent qu'aucune valeur de largeur ne déforme jamais
   l'avatar.

**Bug réel trouvé et corrigé par le premier agent de contrôle, confirmé
et affiné par le second** : la position `left: 49,9%; top: 48,9%`
utilisait des fractions de l'ÉCRAN, alors que ces valeurs mesurent le
centre de l'anneau dans l'IMAGE mise à l'échelle en "cover" - exactement
le même défaut déjà rencontré (et corrigé) pour la LARGEUR. Sur un écran
plus large que l'image (ratio > 768/1376 = 0,558 : tablette, téléphone
plié déplié, écran carré, paysage...), l'image déborde en hauteur et le
vrai centre de l'anneau remonte par rapport à 48,9% de l'écran - avec la
marge tout juste resserrée à ~99% ci-dessus, l'avatar mordait alors
visiblement sur le bas de l'anneau (mesuré : jusqu'à -5,6px à 667×375).
Corrigé en reprenant le même principe `max()` que la largeur pour la
position : `left: calc(50% - max(0,057vw, 0,032vh)); top: calc(50% -
max(1,934vw, 1,080vh));` (plus les doublons `dvh`), les constantes étant
dérivées d'un ajustement de cercle précis sur l'anneau réel de
`img/rebirth-background.webp`. Strictement identique à l'ancien
comportement sur un téléphone en portrait classique (écart < 0,3px) -
seuls les écrans plus larges que l'image sont concernés.

**Seconde relecture indépendante** : a revérifié la totalité (avatar réel
sur 47 morts, cinq types de configuration, jamais de mélange entre
joueurs) sur 21 tailles d'écran DIFFÉRENTES de celles du premier agent
(du très étroit à une grande tablette 2560×1440, en passant par le seuil
critique du ratio 0,558 testé des deux côtés à 1px près) - 141/141
contrôles géométriques passés, jamais le moindre débordement, jamais de
saut visible au franchissement du seuil critique (redimensionnement
pixel par pixel vérifié). A reconstruit les constantes du premier agent
depuis les mathématiques de `background-size: cover` (pas seulement
empiriquement) et confirmé leur cohérence interne. A trouvé UN écart
mineur dans la mesure du premier agent (biais d'un demi-pixel image dû à
un arrondi de coordonnée de pixel dans son script de mesure, effet
inférieur à 0,3px à l'écran, ne cause jamais de débordement) -
explicitement qualifié de raffinement optionnel, non nécessaire, non
appliqué. A confirmé que `10.webp` (la maquette fournie par
l'utilisateur) est byte-identique à `6.webp` (déjà utilisée comme
référence lors de la construction initiale de cette animation) - même
image, pas une nouvelle référence.

Verdict final des deux agents : travail prêt à rapporter à l'utilisateur
tel quel, aucun correctif supplémentaire nécessaire.

## 27/09/2026 — Écran de statistiques complété : échanges monétaires et masse détaillée (dette/libre + smartphone)

Demande utilisateur : compléter l'écran de statistiques pour les parties
en monnaie dette et libre suivies par smartphone, avec quatre besoins
précis - (1) nombre global d'échanges et sa répartition dans le temps
(tours) et parmi les joueurs, (2) masse monétaire globale (création ET
destruction) au cours de la partie et à chaque tour, (3) valeur des
échanges en unités monétaires à chaque tour, (4) "accès à la monnaie"
(ratio masse monétaire / nombre de joueurs) à chaque tour - avec moyennes
et médianes partout, tableaux/histogrammes/diagrammes. Le "certificat du
joueur" (points forts/faibles), demandé dans le même message, a été
explicitement **différé par l'utilisateur** ("le traiter séparément, plus
tard") : aucune décision de conception n'a été prise à son sujet.

**Nouveau endpoint** `GET /api/games/{id}/exchange-stats`
(`StatsService.computeExchangeAndMoneyReport`, `GecoServer.java`) :
combine deux nouveaux rapports dans une seule réponse, `ExchangeStats`
(échanges) et `MoneyMassDetailReport` (masse détaillée), plus un booléen
`applicable`. **Réservé à la dette et la libre suivies par smartphone**
(`isSmartphoneTrackedGame`, vérifie `Player.startingCardsJson != null`
sur TOUS les joueurs, actifs ou non - contrairement au discriminant privé
équivalent d'`Event.java`, qui ne regarde que les joueurs actifs : un
rapport de fin de partie n'a en général plus aucun joueur actif) - jamais
pour le troc (aucune valeur monétaire, voir docs/10-etape-plugins-troc.md,
règle 6) ni pour une partie classique sans smartphone (aucune
`Transaction` n'existe alors). `applicable=false` renvoie des rapports
`null` plutôt que des rapports vides trompeurs.

**Décisions de conception :**
- **Échanges** (`computeExchangeStats`) : rejoue la liste des
  `Transaction` individuelles (déjà horodatées par tour via
  `Transaction.turnNumber`, pas de recorrélation par timestamp
  nécessaire), en excluant les échanges troc+smartphone
  (`isCardSwap()`/`isGoodsTrade()`) - cette statistique n'a de sens qu'en
  monnaie dette/libre. Valeur nette par transaction lue directement via
  `Transaction.totalCoinsValue()` (déjà net de tout rendu de monnaie,
  aucune formule dupliquée). Chaque tour DÉJÀ JOUÉ apparaît dans
  `byTurn`, même à zéro échange (continuité temporelle du graphique).
  Chaque transaction est comptée **deux fois** dans `byPlayer` (une fois
  pour l'acheteur, une fois pour le vendeur) - `PlayerExchangeStat`
  documente explicitement que la somme de ses valeurs vaut donc 2×
  `globalValue`, pas une erreur d'arrondi.
- **Masse monétaire détaillée** (`computeMoneyMassDetailHistory`) : la
  variation par tour (`massDelta`, création si positive/destruction si
  négative) est dérivée **OBSERVATIONNELLEMENT** comme la différence
  entre deux points de masse consécutifs (même mécanisme que
  `computeMoneyMassHistory`, `Game.recomputeAll` + callback sur
  `EventType.TURN`), plutôt que recalculée depuis les multiples chemins
  de mutation de la masse dans `Event.applyEvent()` (TURN/DEATH/
  NEW_CREDIT/REIMB_CREDIT, qui diffèrent entre dette et libre, et entre
  mode strict TRM smartphone et mode classique) - choix délibéré pour
  ne jamais risquer une dérive entre deux calculs séparés de la même
  grandeur : la masse elle-même (déjà calculée ailleurs, seule source de
  vérité) suffit à en déduire la variation par simple soustraction.
- Moyennes et médianes calculées partout où demandé (valeur/échange,
  échanges/tour, masse/joueur, variation/tour), en réutilisant
  `computeMedian` existant (ajout d'un `computeMedianDouble` pour les
  séries de type `double`, ex. le ratio masse/joueurs).

**Investigation "bug" sur l'activité par joueur** (piste identifiée avant
implémentation, dans une session précédente compactée) : l'hypothèse
était que la section "Activité par joueur" du rapport de fin de partie
était masquée à tort pour la libre smartphone, alors qu'elle a
désormais de vraies `Transaction`. **Vérifié et infirmé** :
`computeActivityReport` ne rejoue QUE les événements liés au crédit
(`NEW_CREDIT`/`INTEREST_ONLY`/`REIMB_CREDIT`/`CANNOT_PAY`/`BANKRUPT`/
`PRISON`), jamais les `Transaction` d'achat/vente de cartes, et la
monnaie libre n'a par nature aucun de ces événements (pas de crédit).
Démasquer cette section pour la libre aurait donc affiché un tableau à
zéro partout, pas un vrai correctif - le masquage reste donc justifié
pour ce système. L'activité d'ÉCHANGE (achat/vente de cartes) propre à la
libre/dette smartphone est désormais couverte par la nouvelle section
"Échanges monétaires" ci-dessus, basée sur les vraies `Transaction` - pas
besoin de toucher `computeActivityReport`.

**Front-end** (`app.js`, `index.html`) : nouvelle section "Échanges
monétaires" + "Masse monétaire détaillée" sur l'écran de rapport
(`renderExchangeStatsSection`), entre "Activité par joueur" et "Richesse
des joueurs dans le temps" - masquée entièrement quand
`exchangeReport.applicable` est faux. Quatre nouveaux graphiques
(`chartExchangeByTurn` : barres+ligne double axe nombre/valeur par tour,
`chartExchangeByPlayer` : barres par joueur, `chartMoneyMassDelta` :
barres vert/rouge création/destruction par tour, `chartMoneyMassPerPlayer` :
courbe masse/joueurs actifs), tous via `trackChart` (convention zoom/
pinch existante). Toutes les nouvelles chaînes passent par `data-i18n`/
`t("...")`, ajoutées à `lang/fr.po` ET `lang/en.po` (vérifié par le
script de cohérence i18n de CLAUDE.md - 0 clé manquante).

**Vérification** : nouveau test unitaire dédié,
`StatsServiceExchangeStatsTest` (`geco-server`, 3 cas) - un scénario
déterministe (partie libre + smartphone, 3 joueurs, transactions
explicites sur 2 tours puis un tour sans échange) dont la vérité terrain
est calculée INDÉPENDAMMENT dans le test à partir des vraies
`Transaction` persistées (jamais des valeurs devinées à l'avance : en
monnaie libre, le prix réel d'une carte dépend du DU courant, pas des
`weakCoins` envoyés au serveur - piège rencontré en écrivant ce test,
voir le commentaire de `boostAllBalances` : un solde boosté à un montant
FIXE se retrouve réinjecté dans la masse au tour suivant en mode strict
TRM, avec un DU qui grandit d'autant jusqu'à dépasser ce même solde fixe
- corrigé en mesurant le DU courant à chaque tour et en boostant à un
multiple large de cette valeur, jamais une constante devinée à l'avance),
plus deux cas de non-applicabilité (troc, libre classique sans
smartphone). Suite complète (`mvn test`) verte après ajout. Vérifié
manuellement en conditions réelles (serveur démarré, partie dette +
smartphone à 4 joueurs, capture d'écran de la section rendue - voir
`docs/13-etape3-etat-et-feuille-de-route.md`).

### Seconde relecture indépendante (27-28/09/2026) : deux bugs confirmés et corrigés, un troisième identifié pour la dette (non corrigé, décision utilisateur en attente)

Un premier agent (relecture "auto", campagne 2/4/10 joueurs en HTTP réel,
uniquement en LIBRE) a trouvé et corrigé deux bugs réels dans le rapport
tout juste construit (commit `e1ebb92`) :
1. **Valeurs d'échange en JETONS présentées comme "Unités monétaires"** -
   `Transaction.totalCoinsValue()` compte des jetons faibles ; en libre,
   le prix d'une carte est converti en jetons par division par "Valeur
   d'une pièce faible" (`GameService.levelValue`), donc jetons ≠ unités
   monétaires dès que ce réglage diffère de 1 (mesuré : ×2 avec une valeur
   de 0,5). Corrigé par `StatsService.monetaryUnitsPerJeton` (libre :
   `weakCoinValue` ; dette smartphone : toujours 1, "1 jeton = 1 unité"
   par construction - voir `Event.applyEvent`, cas `NEW_CREDIT`, qui
   crédite `jetonWeak` du principal tel quel).
2. **Point "tour 1" de la masse détaillée = masse FINALE de la partie**
   (mode libre + smartphone) - `Game.recomputeAll` ne remet jamais
   `Player.jetonWeak` à zéro ; le tout premier `TURN` rejoué voit donc les
   joueurs déjà suivis par smartphone et recalcule la masse depuis leurs
   jetons de FIN de partie plutôt que de départ (mesuré : 14725 au lieu de
   28 à 4 joueurs). Corrigé localement au rapport par
   `resetJetonsToStartOfGameForReplay` (dotation de départ réelle avant le
   rejeu, jetons restaurés juste après dans un `finally` - objet détaché,
   jamais persisté, sans effet sur le rejeu utilisé par Annuler/éditer).

Un second agent (relecture DE cette relecture, avec ses propres scripts et
sa propre vérité terrain, jamais les fichiers de résultats du premier) a
confirmé les deux correctifs ci-dessus comme corrects et sûrs - y compris
sur des scénarios que le premier agent n'avait pas testés (un joueur qui
rejoint en cours de partie avant/après le premier tour, la dette avec une
"Valeur d'une pièce faible" ≠ 1, une vérification explicite que le rejeu
temporaire de `resetJetonsToStartOfGameForReplay` ne fuit jamais vers une
requête concurrente - `getGame()` ferme sa session EntityManager avant que
le rapport ne s'exécute, donc chaque appel opère sur sa propre copie
détachée). Il a aussi rejoué lui-même 0 → 47/56 échanges sur 3 parties
fraîches (dette et libre, avec des valeurs de pièce non triviales) sans
trouver le moindre écart.

**Troisième bug identifié par ce second agent, spécifique à la DETTE +
smartphone, non corrigé** : le point "tour N" de la masse détaillée
affiche en réalité la masse **avant** les crédits accordés PENDANT le
tour N, pas après - un décalage d'un tour complet. Cause : contrairement
à la libre (le DU est distribué par des `WEALTH_CHECKPOINT` posés À LA
FRONTIÈRE entre deux tours, juste avant l'événement `TURN` - voir plus
haut, "Le calcul du DU"), un `NEW_CREDIT` en dette peut survenir À
N'IMPORTE QUEL MOMENT du tour (un joueur emprunte quand il veut, pas
seulement en début de tour) et incrémente `Game.moneyMass` immédiatement,
en dehors de toute logique de tour (voir `Event.applyEvent`, cas
`NEW_CREDIT` : `game.changeMoneyMass(principal)`, sans condition sur le
système monétaire ni sur le moment du tour - à la différence du cas
`TURN`, qui ne recalcule la masse que pour la libre). Le mécanisme de
capture (un point par événement `TURN`, capturé juste après son
application, donc AVANT tout événement suivant du même tour) donne donc
la masse "à l'ouverture du tour N" pour les deux systèmes - une sémantique
cohérente pour la libre (toute création monétaire du tour précédent est
déjà là), mais fausse pour la dette dès qu'un crédit est accordé en cours
de tour. Mesuré par le second agent sur une partie dette réelle :
masse affichée au tour 1/2/3/4 = 0/74/138/162, masse réelle en fin de
tour 1/2/3/4 = 74/138/162/206 - la valeur du dernier tour (+44) n'apparaît
jamais.

**Décision utilisateur en attente** (rejoint la limite déjà documentée
plus haut sur `computeMoneyMassHistory`/`computeWealthOverTime`, même
mécanisme de capture "à l'entrée du tour") : que doit représenter "la
masse du tour N" pour la dette - la masse à l'OUVERTURE du tour (valeur
actuelle, cohérente avec la libre mais visuellement surprenante :
"tour 1" affiche 0) ou la masse à la FERMETURE du tour (inclurait les
crédits du tour, mais pose la question du tout dernier tour, dont la
fermeture n'a pas d'événement `TURN` suivant pour la capturer - faudrait-il
alors un point supplémentaire posé à `END`) ? Non corrigé dans cette
session, faute d'exemple chiffré confirmé par l'utilisateur sur le
comportement attendu (méthode de travail habituelle de ce projet pour une
règle ambiguë, voir plus haut "Méthode de travail qui a bien fonctionné").

**Vulnérabilité de sécurité confirmée, HORS PÉRIMÈTRE de cette
fonctionnalité mais découverte pendant cette relecture** : la route
`POST /api/games/{id}/transactions` (l'ancien mécanisme direct
carte-contre-jetons, antérieur au système d'offre QR
`/trade-offers`/`/redeem` que `player-view.js` utilise exclusivement
aujourd'hui - vérifié par grep, plus aucun appel direct à
`/transactions` depuis ce fichier) reste exposée et fonctionnelle, sans
PIN de partie (volontairement, pour être appelable par un joueur depuis
son propre jeton), et - contrairement au flux `/trade-offers/{code}/redeem`
qui la remplace (limitation de débit via `allowRequest`, offre
consommée atomiquement, prix figé au moment de la création de l'offre) -
sans vérification du consentement du vendeur, sans re-vérification que
les échanges sont autorisés (`isTradingAllowed`), et sans prix
serveur en dette (le champ `weakCoins` de la requête est pris tel quel).
Reproduit en HTTP réel par le second agent : un acheteur a obtenu la
carte d'un vendeur en dette pour 0 jeton (requête 201, inventaire du
vendeur bien décrémenté). Cette route n'est protégée que par
l'authentification globale de la partie (aucune si "Protection par
code" est désactivée, réglage par défaut) - à corriger séparément, signalé
à l'utilisateur, décision de correctif immédiat ou différé en attente.

**Autres constats du second agent, confirmés mais non corrigés (hors
périmètre ou existants avant cette fonctionnalité)** :
- Un joueur qui rejoint une partie libre+smartphone EN COURS DE PARTIE ne
  reçoit jamais de dotation de départ ni le DU des tours suivants (aucun
  `WEALTH_CHECKPOINT` n'est jamais posé pour lui tant qu'il n'a pas sa
  propre pioche) : ses jetons réels restent à 0 jusqu'à sa mort, alors que
  la courbe "module Galilée" lui affiche une richesse non nulle (valeur
  théorique du DU, jamais réellement créditée).
- Une transaction dont l'offre QR affiche un prix devenu périmé (ex. une
  révolution des prix survenue entre l'affichage et le scan) échoue avec
  le message "Impossible de rendre la monnaie" plutôt que "Solde
  insuffisant" - message trompeur mais fenêtre de temps très courte en
  usage réel.
- Sur écran étroit (téléphone, ~390px), les rangées à deux colonnes de
  l'écran de rapport (`.charts-row`, y compris l'ancien histogramme
  "Richesse finale par joueur") débordent horizontalement - `.charts-row`
  n'a pas de règle petit écran dédiée.
- Deux joueurs de même nom sont fusionnés dans `byPlayer` (clé = nom, pas
  id) - cohérent avec le reste de `StatsService` (déjà le cas pour
  `computeActivityReport`/`computeTrocStats`), pas une régression de cette
  fonctionnalité.

Voir `docs/13-etape3-etat-et-feuille-de-route.md` pour l'état d'avancement
à jour de l'étape 3, et `CLAUDE.md` (racine du dépôt) pour les conventions
condensées à destination d'une session Claude Code.

### Relecture indépendante et campagne 2/4/10 joueurs du rapport "Échanges monétaires" (27/09/2026, même soir)

**Méthode** : relecture du diff 7e2f7fb par un second agent, puis 3 parties
libre + smartphone (2, 4 et 10 joueurs, 12 tours nominaux de 5 minutes -
simulées, comme `GameServiceFullGameSimulationTest`, mais pilotées en HTTP
RÉEL contre `geco-server.jar` : chaque "téléphone" depuis sa propre IP
loopback, offre de vente → consultation → rachat ; l'animateur rejoue
exactement l'assistant de fin de tour : D pour les mourants, W pour chaque
actif avec le DU, T ; fin de partie : Q pour chacun puis E). Une vérité
terrain est tenue INDÉPENDAMMENT (jetons de chaque joueur, masse "vivante"
recalculée aux mêmes instants que le moteur, DU recalculé par la formule
TRM, prix de chaque carte, révolutions et percée technologique observées
comme un téléphone/l'animateur les voit) et comparée à `/exchange-stats`,
`/report` et `/activity`. Résultat : 0 écart en direct (masse, DU, jetons,
valeur de chacun des 370 échanges) ; deux bugs du nouveau rapport :

1. **Unités** : `Transaction.totalCoinsValue()` compte des JETONS faibles,
   affichés sous l'axe "Unités monétaires" à côté d'une masse monétaire,
   elle, en unités monétaires. Identique si "Valeur d'une pièce faible" = 1,
   faux sinon - mesuré avec 0,5 : 24612 "unités" échangées au lieu de 12306.
   Corrigé (`StatsService.monetaryUnitsPerJeton`, valeurs en `double`) ; la
   dette smartphone garde 1 jeton = 1 unité par construction.
2. **Tour 1 = masse finale** : `Game.recomputeAll` ne remet jamais
   `Player.jetonWeak` à zéro, et le tout premier TURN rejoué voit des
   joueurs déjà suivis par smartphone - il recalcule donc la masse depuis
   leurs jetons de FIN de partie (mesuré : 14725 au lieu de 28 à 4 joueurs,
   avec une fausse destruction de -14673 au tour 2 et des médianes
   faussées). Corrigé LOCALEMENT au rapport
   (`resetJetonsToStartOfGameForReplay` : dotation de départ réelle avant le
   rejeu, jetons d'origine restaurés après, objet détaché jamais persisté) -
   le redesign du rejeu utilisé par Annuler/éditer reste une décision
   utilisateur en attente. Le graphique pré-existant "Évolution de la masse
   monétaire" (`computeMoneyMassHistory`) et la courbe Galilée
   (`computeWealthOverTime`) ont exactement le même défaut au tour 1, visible
   sur le même écran que le nouveau graphique désormais juste : volontairement
   NON modifiés ici (décision attendue), le même appel s'y applique en une
   ligne.

Également retiré : deux variables mortes et un commentaire "BUG TROUVÉ ET
CORRIGÉ" dans `renderReport` (app.js) qui décrivait comme corrigé un bug
dont l'hypothèse avait été infirmée. Deux tests de régression ajoutés à
`StatsServiceExchangeStatsTest` (échouent sur le code d'avant : masse tour 1
1610612733 au lieu de 21 ; valeur 6,0 au lieu de 3,0).

## 29/09/2026 — Les deux points en suspens tranchés par l'utilisateur, corrigés et vérifiés

### 1. Sémantique de "tour N" pour la masse détaillée (dette+smartphone)

Décision utilisateur, en réponse à la question posée le 28/09/2026 : "selon
la partie le nombre de tours peut varier. D'autre part, les stats affichent
les données au fur et à mesure des tours. N représente le n° du tour (ex. :
2ème tour, 8ème tour, 10ème tour, 12ème tour, etc)". Interprétation retenue :
le point "tour N" doit refléter TOUT ce qui s'est produit PENDANT le tour N
(DU, crédits, morts/sorties - quel que soit le moment du tour où ça arrive),
mis à jour progressivement au fil de la partie - jamais seulement l'état à
l'OUVERTURE du tour.

**Correctif** (`StatsService.computeMoneyMassDetailHistory`) : la capture ne
se fait plus uniquement sur l'événement `TURN` (l'ouverture du tour), mais à
CHAQUE événement rejoué, en ne conservant que la DERNIÈRE valeur vue pour
chaque numéro de tour (`Map<Integer, int[]>` plutôt qu'une liste construite
au fil de l'eau). Un événement qui ne change ni la masse ni le nombre de
joueurs actifs se contente de réécrire la même valeur (sans incidence) -
plus besoin de connaître à l'avance la liste exacte des types d'événements
qui mutent la masse (`TURN`/`DEATH` pour la libre stricte TRM,
`NEW_CREDIT`/`REIMB_CREDIT`/... pour la dette, potentiellement d'autres à
l'avenir). Bénéfice secondaire, non demandé mais correct par construction :
une MORT en cours de tour (pas seulement à l'ouverture) est désormais elle
aussi immédiatement reflétée dans la masse du tour où elle survient, pour
les deux systèmes.

Vérifié :
- Nouveau test `StatsServiceExchangeStatsTest.testDebtMassReflectsCreditsGrantedDuringTheSameTurn` :
  deux crédits (50 puis 30) accordés EN COURS de tour (pas à son ouverture)
  sur 3 tours - masse attendue 50/80/80, delta 50/30/0. Échoue sur l'ancien
  code (aurait donné 0/50/80, le décalage d'un tour complet mesuré par la
  relecture indépendante).
- Vérifié en HTTP réel sur un serveur fraîchement reconstruit (dette,
  2 joueurs, crédits de 50 puis 30 en cours de tour 1 et 2) : mêmes valeurs
  exactes retournées par `GET /api/games/{id}/exchange-stats`.
- `StatsServiceExchangeStatsTest` (les 6 autres cas, libre) toujours vert
  sans modification : en libre, le DU est toujours distribué à la frontière
  entre deux tours (`WEALTH_CHECKPOINT` avant `TURN`), donc déjà couvert par
  l'ancien mécanisme de capture - ce correctif n'y change rien
  numériquement, seulement la robustesse du mécanisme.
- `mvn clean package` complet vert (69 tests).

Le graphique pré-existant "Évolution de la masse monétaire"
(`computeMoneyMassHistory`) et la courbe Galilée (`computeWealthOverTime`)
gardent leur propre défaut au tour 1 (capture uniquement à l'événement
`TURN`, jamais étendue à "chaque événement" comme ici) : DÉLIBÉRÉMENT non
touchés dans ce correctif, qui ne concerne que le nouveau rapport
"Échanges monétaires"/"Masse monétaire détaillée" - à traiter séparément si
l'utilisateur le souhaite (même mécanisme, adaptable de la même façon).

### 2. Vulnérabilité de sécurité : transaction dette à prix nul

Décision utilisateur : "corrige. Que l'on soit en partie monnaie dette
classique ou en partie monnaie dette avec smartphone, la transaction doit
toujours se faire contre autre chose. Elle ne peut pas être gratuite."

**Cause précise** (`GameService.recordTransactionUnlocked`) : pour la
monnaie DETTE, `else if (price > 0) { vérification de solde }` sautait
ENTIÈREMENT la vérification dès que le client envoyait un prix nul (ou
négatif) - `price` étant la somme de `pWeakCoins`/`pMediumCoins`/
`pStrongCoins` fournis TELS QUELS par le client (le prix dette est un
montant fixe, jamais recalculé/vérifié côté serveur contre un barème,
contrairement à la libre - voir le commentaire plus haut dans ce fichier,
"le prix dette est un montant FIXE... jamais négocié"). Un prix nul
laissait donc la transaction s'exécuter normalement : carte transférée,
aucun jeton déplacé. Reproduit en HTTP réel par la seconde relecture
indépendante (achat à 0 jeton accepté, 201, inventaire du vendeur bien
décrémenté), et confirmé touchant DEUX routes à la fois : l'ancienne route
directe `POST /api/games/{id}/transactions` (que `player-view.js` n'appelle
plus, remplacée par le système de QR) ET la route actuellement utilisée
`POST /api/games/{id}/trade-offers/{code}/redeem` - les deux appellent la
MÊME méthode `GameService.recordTransaction`, qui est le SEUL point qui
déplace réellement les jetons. Le contrôle `if (previewPrice > 0)` dans
`GecoServer.java` (route `/redeem`) n'est qu'une optimisation pour éviter
de consommer un QR pour un achat voué à l'échec - jamais la frontière de
sécurité réelle, qui doit vivre dans `recordTransactionUnlocked` lui-même.

**Correctif** : `else if (game.getMoneySystem() == Game.MONEY_DEBT) { if
(price <= 0) throw new IllegalArgumentException(...); vérification de solde
inchangée }` - remplace le `else if (price > 0)` générique (qui s'appliquait
à la fois à la dette ET au troc à l'ancienne, `buyerWeakGoods`&co, jamais de
jetons par conception - voir `Transaction.isGoodsTrade()`). Portée
volontairement limitée à la DETTE : le troc à l'ancienne continue
légitimement à avoir `price == 0` (il paie en biens, pas en jetons), rien
n'y change. La monnaie dette CLASSIQUE (sans smartphone) n'emprunte de
toute façon jamais ce chemin (aucun `Player.jetonWeak` suivi dans ce mode) -
la demande de l'utilisateur de corriger "que l'on soit en dette classique
ou en dette smartphone" est donc satisfaite par construction : le principe
("jamais gratuit") est vrai pour les deux, seule la dette smartphone avait
un CODE qui pouvait le violer.

Vérifié :
- Nouveau fichier de test `GameServiceTransactionSecurityTest` (2 cas) :
  une tentative à prix nul est refusée (`IllegalArgumentException`, aucune
  `Transaction` persistée, carte toujours chez le vendeur en même quantité
  qu'avant la tentative) ; une transaction à prix strictement positif reste
  acceptée (contre-épreuve, pour ne pas casser le flux normal).
- Vérifié en HTTP réel sur un serveur fraîchement reconstruit : la même
  tentative à prix nul, via l'ancienne route directe `/transactions`,
  renvoie désormais 400 avec le message "Le prix d'une carte doit toujours
  être positif - une transaction ne peut jamais être gratuite." ; une
  transaction à 3 jetons sur le même vendeur/acheteur réussit normalement
  (201).
- `mvn clean package` complet vert (69 tests) - aucun test existant
  (troc, libre, dette à prix positif) n'utilisait un prix nul en dette,
  aucune régression.

## 29/09/2026 — run.sh : détection du JDK portable corrigée (Windows/macOS/Linux)

Remonté par l'utilisateur, sur un second poste : "le script d'installation
ne trouve pas le dossier jdk-portable... j'ai testé sur un pc sous windows
et sur un mac et sur un pc sous linux". Message affiché : "Java 21 non
détecté, et aucun droit d'installation n'est supposé" - alors que le
dossier `jdk-portable/` avait bien été créé à côté de `run.sh`, comme
demandé par les instructions du script lui-même.

**Cause** : la détection ne cherchait qu'une seule structure figée,
`jdk-portable/bin/java` - ne correspondant en réalité qu'À UN SEUL des cas
réels rencontrés, jamais les trois à la fois :
- **macOS** : l'archive Temurin `.tar.gz` pour macOS est un BUNDLE
  applicatif, pas une simple arborescence plate - le binaire vit dans
  `jdk-portable/Contents/Home/bin/java`, jamais directement sous
  `jdk-portable/bin/`. Piège classique des JDK macOS, sans lien avec ce
  projet en particulier, mais jamais anticipé par le script.
- **Windows** : l'archive Temurin pour Windows contient `bin/java.exe`, pas
  `bin/java` tout court - `[ -x .../bin/java ]` ne trouve donc rien même
  avec un dossier correctement en place (vérifié sous Git Bash).
- **Les trois plateformes** : une erreur utilisateur plausible (extraire
  l'archive DANS un dossier "jdk-portable" déjà créé, plutôt que RENOMMER
  le dossier obtenu par l'extraction EN "jdk-portable") ajoute un niveau de
  dossier supplémentaire (ex. `jdk-portable/jdk-21.0.5+11/bin/java`) - à
  tolérer plutôt qu'à faire échouer, puisque le résultat visuel (un dossier
  "jdk-portable" contenant bien un JDK quelque part à l'intérieur) semble
  correct à l'utilisateur.

**Correctif** (`run.sh`) : nouvelle fonction `find_portable_java_bin()` qui
essaie, dans l'ordre, la structure plate (`bin/java`, `bin/java.exe`), le
bundle macOS (`Contents/Home/bin/java`), et leurs équivalents avec un
niveau de dossier supplémentaire (glob `*/`) - les six combinaisons
possibles, au lieu d'une seule supposée. `JAVA_HOME` est dérivé comme
`dirname(dirname(chemin_du_binaire))`, une formule qui donne le bon
résultat aussi bien pour la structure plate que pour le bundle macOS, sans
branche séparée. Même traitement pour `maven-portable/` (fonction
`find_portable_mvn_bin()`, plus simple : l'archive Maven officielle
contient déjà `mvn` ET `mvn.cmd` dans le même `bin/`, aucune variation par
plateforme à gérer - seule la tolérance "extrait dans" vs "renommé en"
s'applique). La branche "JDK portable détecté mais invalide" (version trop
ancienne, archive vraiment corrompue) est maintenant déclenchée par
l'existence du DOSSIER `jdk-portable/` (`[ -d "$JDK_PORTABLE_DIR" ]`)
plutôt que par une variable dont la valeur pouvait rester "java" même avec
un dossier présent mais non reconnu - distinction importante pour ne
jamais, dans ce cas, retomber silencieusement sur le message "Java non
détecté, voulez-vous l'installer" qui aurait été trompeur.

**Vérifié** : impossible de tester sur du matériel Windows/macOS réel
depuis cet environnement (conteneur Linux) - la logique a donc été
vérifiée par SIMULATION des six structures de dossier réelles (arborescence
factice + binaire `java` factice imitant la sortie de `java -version`),
avec extraction du bloc de détection exact de `run.sh` (pas une
retranscription à la main, pour être certain de tester le code réellement
livré) : les six cas (plat Linux, plat Windows `.exe`, bundle macOS, plat +
niveau supplémentaire, bundle macOS + niveau supplémentaire, dossier
présent mais vide) donnent chacun le résultat attendu, y compris le calcul
de `JAVA_HOME`. Non-régression confirmée sur le cas normal (pas de dossier
portable, Java système détecté) via une exécution réelle de
`./run.sh --rebuild` dans cet environnement. `bash -n run.sh` (vérification
de syntaxe) et relecture manuelle des points d'attention `set -euo
pipefail` (globs non appariés, sous-commandes avec `|| true`) - aucun
point de script qui s'arrêterait sur une erreur inattendue.

## 04/10/2026 — Retours d'une vraie partie libre+smartphone (PDF "Retours_-_20261004.pdf") : trois correctifs

Partie réelle jouée par l'utilisateur : 8 tours de 3 min, 4 joueurs +
animateur, monnaie libre + smartphone. "L'ensemble des échanges était
fluide et il n'y avait pas d'erreur bloquante", mais trois points
remontés avec captures d'écran à l'appui.

### 1. Écart entre l'affichage mobile et l'affichage desktop des unités monétaires, à la sortie des joueurs

Capture d'écran : téléphone affiche "208"/"2574", assistant affiche
"207,5"/"2573,5" pour les MÊMES joueurs, au MÊME instant. Cause : l'étape
de fin de partie `renderEndGameInventory` (app.js, branche libre+
smartphone) utilisait un simple `round2()`, jamais le même arrondi "vers
le haut sur une moitié d'unité EXACTE" (`roundUpIfExactlyHalf`) déjà
appliqué par le téléphone du joueur (`PlayerView.statCoins`) ET par
l'étape ÉQUIVALENTE en cours de partie (`renderStepAllPlayersMoney`,
WEALTH_CHECKPOINT) - seule cette étape de FIN de partie (QUIT) avait été
oubliée lors de l'introduction de cet arrondi le 21/09/2026. Corrigé en
reprenant EXACTEMENT le même mécanisme anti-dérive que
`renderStepAllPlayersMoney` (`data-true-weak`/`data-prefill-display`
mémorisent le vrai compte de jetons et la valeur affichée d'origine, pour
ne reconvertir l'arrondi en jetons QUE si l'animateur l'a lui-même
modifié) - jamais de monnaie créée/détruite par la seule présentation.
Vérifié en HTTP réel (serveur reconstruit, scénario avec les valeurs
EXACTES du PDF, 415 et 5147 jetons à weakCoinValue=0,5) : téléphone et
assistant affichent désormais tous deux "208"/"2574" ; en laissant le
champ tel quel et en validant, la transaction persistée reste bien 415
jetons (jamais 416) - zéro dérive monétaire.

### 2. Courbe de richesse mélangeant unités monétaires et cartes

"L'affichage de la richesse sous forme de courbes semble comptabiliser
les valeurs y compris les cartes converties en unités monétaires au
moment de l'inventaire de la mort du joueur. Je souhaiterais 3
graphiques à la place" - unités monétaires seules (module Galilée),
unités monétaires + cartes (l'ancienne courbe unique), cartes seules.

`StatsService.PlayerWealthPoint` passe de `(turn, value,
relativeToAverage)` à `(turn, monetaryValue, cardsValue, combinedValue,
relativeToAverage)`. `computeGain` (déjà vérifié contre l'app Swing
d'origine, voir son historique du 24/08/2026 dans ce document) est
désormais une simple somme de deux nouvelles fonctions pures,
`computeMonetaryGain`/`computeCardsGain`, qui en extraient chacune une
composante SANS changer la formule elle-même (zéro régression pour
`computeWealthByPlayer`/`computeFinalReport`, qui continuent d'appeler
`computeGain` tel quel). `relativeToAverage` reste calculé à partir de
`monetaryValue` SEUL (jamais la valeur combinée ni les cartes) : la
convergence vers 1,0 du module Galilée est une propriété de la THÉORIE
RELATIVE DE LA MONNAIE, qui porte sur la monnaie, jamais sur la valeur
des cartes détenues - les deux nouveaux graphiques n'ont donc jamais de
bascule "valeur relative", contrairement au premier. Trois graphiques
distincts côté front (`renderGalileeChart`/nouvelle fonction partagée
`renderSimpleWealthChart`), chacun avec son propre `<canvas>` et son
explicatif i18n.

### 3. Chute artificielle de la courbe juste avant la sortie des joueurs

"À la fin de la partie... les joueurs quittent la partie. On fait alors
leur inventaire et on remet les valeurs à 0... il faut afficher les
valeurs en fin de tour, juste avant qu'ils ne quittent la partie."

Investigation : AUCUN zéro n'était réellement tracé (le bilan QUIT,
correctif du 13/09/2026, pose bien le point avec la valeur réelle avant
sortie) - mais le tour FINAL avait souvent DEUX points : celui posé à
l'OUVERTURE de ce tour (par l'événement TURN, avec la valeur d'AVANT les
échanges du tour) ET celui posé par le bilan QUIT (la valeur RÉELLE de
fin de tour), tous deux au MÊME numéro de tour. Deux points au même x,
reliés par une ligne, donnent visuellement l'impression d'une chute (ou
d'un pic) juste avant la fin - exactement ce que l'utilisateur décrivait.
Touche aussi DEATH en cours de partie (pas seulement QUIT en fin de
partie), un cas non couvert par le correctif du 13/09/2026, qui ne
visait que l'écart de NUMÉRO de tour, jamais ce doublon.

Corrigé dans `computeWealthOverTime` : avant d'ajouter le point DEATH/QUIT,
si le dernier point déjà posé pour ce joueur est au MÊME tour (son point
d'ouverture, désormais obsolète), il est retiré avant d'ajouter le bilan
réel - un seul point par joueur et par tour, toujours le plus à jour.

Vérifié par deux nouveaux tests
(`StatsServiceWealthOverTimeTest`) : un scénario à 1 tour/1 joueur où une
ouverture de tour ET un QUIT tombent au même tour (doit donner 1 point,
pas 2, avec les valeurs du QUIT) ; une contre-épreuve à 3 tours sans
aucune mort/sortie (doit donner exactement 3 points, aucune suppression
indue). Vérifié en HTTP réel (3 joueurs, 4 tours, une mort au tour 2, une
sortie de tous au tour 4) : exactement 1 point par joueur et par tour
dans les trois graphiques, courbes lisses sans zigzag à la fin (voir
capture d'écran envoyée à l'utilisateur).

## 04/10/2026 — Animation mort/renaissance débordait du cadre de jeu sur iPad en mode paysage

Remonté par l'utilisateur : "le jeu est bon (avec son fond bleu-violet de
chaque côté) mais l'animation ne fonctionne pas pareil. Il faudrait
qu'elle soit dans le même espace que l'écran de jeu." Cause :
`.mobile-container` (l'écran de jeu normal) est plafonné à 460px de large
et centré - sur un écran plus large que ça (iPad en paysage, grand écran
de bureau...), le fond de la PAGE (dégradé indigo/violet) reste visible
de chaque côté, l'app elle-même restant étroite. Les quatre overlays
plein écran (`.death-anim-overlay`, `.rebirth-anim-overlay`,
`.anim-flash-overlay`, `.square-anim-overlay`) utilisaient `position:
fixed; inset: 0`, qui couvre TOUJOURS le viewport RÉEL quel que soit
l'ancêtre (même imbriqués dans `.mobile-container`, `position: fixed`
ignore ce parent sauf s'il porte lui-même un `transform`) : l'animation
s'étalait donc sur toute la largeur de l'iPad.

Corrigé en reprenant EXACTEMENT le même plafond/centrage que
`.mobile-container` (`max-width: 460px` + centrage par `left: 50%;
transform: translateX(-50%)`) plutôt que `inset: 0`, sur les quatre
overlays (l'utilisateur ne mentionnait que mort/renaissance, mais
`.anim-flash-overlay`/`.square-anim-overlay` partagent exactement la même
cause et auraient débordé de la même façon). Jamais `position: absolute`
calé sur `.mobile-container` (qui aurait perdu le comportement "toujours
visible quel que soit le défilement" de `position: fixed`). Les calculs
de `background-size: cover`/positions déjà précisément mesurés (zoom,
cercle doré de renaissance...) restent corrects sans aucun changement :
ils sont tous exprimés en pourcentage de la boîte de CET élément, pas du
viewport.

Vérifié par Playwright sur un viewport iPad Pro 11" en paysage
(1194×834) : mesure du rectangle réel de l'overlay de renaissance
pendant l'animation - désormais identique (gauche/droite/largeur) à
celui de `.mobile-container`, jamais celui du viewport. Captures d'écran
à l'appui (mort et renaissance, toutes deux correctement boîtées avec le
fond indigo visible de chaque côté).

## 04/10/2026 — Campagne de test à grande échelle (4/8/20 joueurs, 12 tours) : masse monétaire par tour faussée à chaque mort

Suite aux trois correctifs du 04/10/2026 ci-dessus, campagne de test
supplémentaire pilotée en HTTP réel (voir
`campaign.py`, déjà utilisé lors des relectures précédentes) : trois
parties libre+smartphone strict TRM, 12 tours de 8 min simulés, 4/8/20
joueurs, morts et échanges répartis sur toute la partie (pas seulement au
début/à la fin). Objectif : vérifier la montée en charge (pioche/carré à
20 joueurs), l'absence de blocage dans `GameService.withGameLock`, la
cohérence animateur/smartphone et la conservation stricte de la masse
monétaire.

**Bug trouvé et corrigé** : `StatsService.computeMoneyMassDetailHistory`
(alimente le graphique "masse monétaire" par tour de l'onglet "Échanges
monétaires", ajouté le 29/09/2026) affichait, pour CHAQUE tour comportant
une mort, une masse monétaire TROP BASSE - et le tour suivant une
"création" compensatoire artificiellement gonflée. Mesuré par comparaison
avec une vérité terrain tenue indépendamment par le script de campagne :
écarts de -48 à -131 unités selon le tour sur la partie à 4 joueurs (une
mort programmée tous les ~2-3 tours), et un écart à QUASIMENT CHAQUE tour
sur la partie à 8 joueurs (où une mort est programmée presque à chaque
tour) - par exemple tour 5 : serveur 545 contre 604 réel, tour 9 : serveur
4972 contre 5310 réel. Dans un cas plus extrême (un joueur très riche
meurt alors que la croissance naturelle du tour est encore faible), ce
mécanisme pourrait même afficher une barre ROUGE ("destruction monétaire")
alors que la masse stricte TRM ne doit JAMAIS diminuer - contredisant
visuellement la garantie pédagogique centrale de ce mode.

Cause : un DEATH, en libre strict TRM suivi par smartphone, recalcule
IMMÉDIATEMENT `game.moneyMass` à partir des jetons courants (voir
`Event.applyEvent`, cas DEATH) - mais à cet instant, le point de contrôle
WEALTH_CHECKPOINT qui distribue le DU du tour EN COURS à tous les joueurs
(y compris celui qui vient de renaître) n'a pas encore eu lieu : `app.js`
enregistre toujours D (joueurs mourants) PUIS W (tous les joueurs actifs,
DU inclus) PUIS seulement T (voir `openEndOfTurnWizard`/`renderStep4`).
Or WEALTH_CHECKPOINT ne touche JAMAIS `game.moneyMass` (volontairement) :
seul l'événement TURN suivant recalcule la masse complète (jetons post-DU
inclus) - mais SOUS LE NUMÉRO DE TOUR SUIVANT, puisque TURN incrémente le
compteur de tour avant de recalculer. Le mécanisme "dernière valeur gagne
par tour" (introduit le 29/09/2026 précisément pour rester agnostique du
système monétaire, voir la Javadoc de `MoneyMassDetailPoint`) retenait
donc, pour le tour de la mort, la capture INTERMÉDIAIRE du DEATH plutôt
que l'état complet - qui, lui, n'arrive jamais sous ce numéro de tour,
seulement sous le suivant. Un premier correctif (ignorer seulement
l'événement DEATH lui-même) s'est révélé insuffisant : les
WEALTH_CHECKPOINT qui suivent, bien que ne modifiant jamais la masse,
restent capturés normalement et ré-écrivent quand même cette même valeur
incomplète (déjà physiquement appliquée par `Event.applyEvent`, qu'on
l'enregistre ou non dans ce rapport) sous le même numéro de tour.

Corrigé en SUSPENDANT toute capture pour le tour courant dès qu'un tel
DEATH survient, jusqu'au prochain TURN (inclus - qui capture toujours et
lève la suspension) : le tour de la mort garde ainsi la valeur COMPLÈTE
déjà posée par la transition TURN qui l'a fait démarrer, exactement comme
n'importe quel autre tour. Portée volontairement étroite (uniquement ce
cas précis - DEATH, libre, strict TRM, smartphone - jamais un filtre par
type d'événement général) pour ne jamais réintroduire le besoin de
connaître à l'avance la liste des événements qui mutent la masse pour les
AUTRES systèmes monétaires (ex. NEW_CREDIT en dette, qui reste capturé
immédiatement - rien ne le "corrige" plus tard comme le fait TURN ici,
voir `StatsServiceExchangeStatsTest.testDebtMassReflectsCreditsGrantedDuringTheSameTurn`,
toujours vert). Nouveau test
`testLibreMoneyMassPointIgnoresIncompleteDeathRecomputeMidTurn`
(scénario déterministe, 2 joueurs). Revérifié en relançant les deux
parties réelles (4 et 8 joueurs) contre le serveur corrigé : tous les
points du graphique "masse monétaire" concordent désormais exactement
avec la vérité terrain du script de campagne, sur les deux parties.

**Limite connue, NON corrigée** (même mécanisme de rejeu, distincte du
bug ci-dessus) : le TOUT DERNIER point du graphique (numéro de tour =
`nbTurnsPlanned`) affiche `activePlayers=0` et `massPerPlayer=0` au lieu
du nombre réel de joueurs actifs pendant ce tour - parce que les
événements QUIT de fin de partie (qui désactivent les joueurs un par un)
partagent le MÊME numéro de tour que le dernier tour joué (aucun TURN
supplémentaire ne vient ensuite les en démêler, contrairement au cas des
morts en cours de partie). La masse totale elle-même reste exacte (le
retrait stricte TRM à la sortie est neutre sur la masse) - seul le ratio
"masse par joueur" du tout dernier point perd son sens. Pas de correctif
proposé ici (nécessiterait de décider ce qu'un point final doit
représenter : l'instant juste avant les sorties, ou après - une question
de présentation plutôt qu'une ambiguïté de règle du jeu, mais qui reste
une décision produit).

**Campagne de test, résultats** : parties A (4 joueurs), B (8 joueurs) et
C (20 joueurs), 12 tours de 8 min simulés chacune, échanges et morts
répartis sur toute la partie. Zéro écart en direct sur les trois parties
(vérité terrain comparée au serveur à chaque mort/tour/transaction
pendant le déroulé, avant même de regarder les rapports a posteriori) -
confirme que `GameService.withGameLock` protège correctement la
concurrence sans jamais faire dévier l'état réel, y compris à 20 joueurs
(pioche à 26 modèles par niveau au catalogue, `N+1` = 21 modèles
sélectionnés pour 20 joueurs, sous le plafond). Pas de blocage ni de
lenteur anormale observés sur le verrou par partie aux trois tailles
testées (chaque partie reste indépendante : `ConcurrentHashMap<Integer,
ReentrantLock>` par `gameId`, jamais un verrou global). Détail complet
(temps d'exécution, nombre d'échanges/rejets) dans le rapport de session.

## 04/10/2026 — Seconde relecture indépendante (Agent 2) du correctif 9b9d4b5 : confirmé correct, mais une LIMITE SUPPLÉMENTAIRE trouvée (QUIT en strict TRM)

Revue à deux niveaux demandée explicitement par l'utilisateur suite au
correctif ci-dessus (9b9d4b5) : un second agent, sans accès au raisonnement
ni aux scripts du premier, rejoue lui-même une campagne indépendante plutôt
que de se fier aux résultats sauvegardés. Méthode : relecture du diff réel
(`git show 9b9d4b5`), inversion temporaire du correctif pour confirmer que
le nouveau test `testLibreMoneyMassPointIgnoresIncompleteDeathRecomputeMidTurn`
le détecte bien (échec confirmé sans le correctif : tour 1 à 10 au lieu de
14 attendu - le test teste réellement ce qu'il prétend), puis une partie
libre+smartphone strict TRM à 8 joueurs/12 tours rejouée en HTTP réel contre
un serveur reconstruit depuis zéro (`mvn clean package`), sur une base H2
et un port entièrement ISOLÉS de ceux utilisés par le premier agent (jamais
le même process, jamais le même fichier `~/geco.h2` - voir
`-Duser.home=.../agent2-h2home`, port 7001), avec une vérité terrain tenue
indépendamment (script propre, pas une réutilisation de `campaign.py`).

**Correctif 9b9d4b5 : CONFIRMÉ CORRECT.** Portée exactement scopée à DEATH +
libre + strict TRM + smartphone (vérifié ligne à ligne, aucune condition ne
déborde sur dette/troc/classique). `mvn clean package` vert avant et après
(72 tests, 0 échec). Partie de 8 joueurs rejouée : 88 échanges, 8 morts,
0 écart entre le graphique "Création/destruction monétaire par tour" et la
vérité terrain tenue indépendamment, aucun delta négatif. Complété par une
partie de démonstration à 3 joueurs capturée à l'écran (Playwright) avec une
mort au tour 1 : le graphique affiche bien deux barres VERTES (21 puis 73),
jamais de fausse barre rouge - cohérent avec le correctif. Contention RÉELLE
(pas seulement séquentielle rapide comme `campaign.py`, qui boucle joueur
par joueur) vérifiée séparément : 20 threads Python envoient 300 requêtes
HTTP réellement simultanées (ThreadPoolExecutor, jamais une boucle `for`)
sur la même partie à 20 joueurs en 1,7s - 217 transactions réussies, 0
erreur serveur inattendue (seules des exceptions "Solde insuffisant"
attendues, journalisées normalement - jamais de trace Java non gérée), 0
modèle de carte en surnombre, masse monétaire serveur = somme exacte des
jetons des joueurs. Garde-fou "une révolution par appel"
(`GameService.checkAndCashInSquares`, `revolutionAlreadyHappenedThisCall`)
relu et confirmé présent, documenté, inchangé par ce correctif.

**LIMITE SUPPLÉMENTAIRE TROUVÉE** (hors du périmètre du bug corrigé par
9b9d4b5, non corrigée ici - voir le commentaire daté dans `Event.java`,
cas QUIT/DEATH, juste avant `strictTrmExit`) : la campagne à 8 joueurs
incluait, en plus des morts, UNE sortie volontaire en cours de partie
(`Q`, tour 6, jamais testée par la campagne du premier agent qui ne
semble avoir utilisé `quit_plan` qu'en toute fin de partie, jamais en
cours de route - voir `campaign.py`, le paramètre existe mais n'a
apparemment pas été exercé en cours de partie dans les 3 parties
documentées). Ce test a révélé que la garantie "la masse monétaire ne
doit jamais diminuer" (documentée explicitement dans `Event.java`, cas
QUIT/DEATH : "ce qu'il possédait reste compté dans la masse globale...
on saute donc ce retrait") ne tient que JUSQU'AU PROCHAIN `TURN`/`DEATH` :
les deux recalculent ensuite la masse comme
`Game.computeMoneyMassFromActivePlayersJetons()`, qui ne somme QUE les
joueurs encore ACTIFS - un joueur qui MEURT reste compté (sa renaissance
le garde actif), mais un joueur qui QUITTE disparaît purement et
simplement du calcul, et ce qu'il "laissait dans la masse globale,
juste devenu inaccessible" n'est jamais réintégré nulle part : c'est
silencieusement PERDU dès le recalcul suivant.

Reproduction minimale et déterministe (script dédié,
`repro_quit_bug.py`, 2 joueurs) :
1. Mise en place : Alice et Bob reçoivent chacun 7 unités -> `moneyMass` = 14.
2. Alice QUITTE avec ses 7 jetons -> `moneyMass` reste 14 (comportement
   voulu, documenté, vérifié correct À CET INSTANT précis).
3. Un tour s'écoule (`W` pour Bob, puis `T`), SANS aucune mort -> `moneyMass`
   retombe à **7** - la masse a été EXACTEMENT DIVISÉE PAR DEUX, alors que
   le réglage "strict TRM" garantit explicitement qu'elle ne doit JAMAIS
   diminuer.

Dans la campagne réelle à 8 joueurs, cet effet était présent mais MASQUÉ
par la croissance du DU (suffisamment forte à ce stade de la partie pour
compenser largement la perte, 492 unités de croissance contre 90 perdues
au tour concerné) - c'est précisément pour cette raison que la campagne de
test du premier agent, qui ne semble pas avoir exercé de sortie volontaire
EN COURS de partie, n'avait aucune chance de le remarquer : avec
suffisamment de joueurs restants et une masse déjà importante, le symptôme
(une diminution VISIBLE) ne se manifeste que dans des conditions
particulières (sortie d'un joueur relativement riche, tôt dans la partie,
quand la croissance TRM est encore faible) - exactement le genre de
situation qu'un animateur réel rencontre couramment (un participant qui
doit partir avant la fin). Non corrigé ici : la réparation correcte
suppose une décision de règle du jeu (comment comptabiliser durablement,
au-delà du tour de sa sortie, la monnaie laissée par un joueur qui
quitte en strict TRM - par exemple un accumulateur séparé, réintégré à
chaque recalcul, plutôt qu'une simple non-soustraction ponctuelle) que
cette session ne tranche pas elle-même, conformément à la consigne de ne
jamais deviner une règle de jeu ambiguë. Un commentaire daté pointe vers
cette entrée directement dans `Event.java` pour quiconque reprend ce
chantier.

**Conservation des cartes** : vérifiée empiriquement sur la partie à 8
joueurs (aucun modèle en surnombre à aucun instant, tous les joueurs à 0
carte après leur sortie/mort) et sur le test de contention à 20 joueurs -
cohérent avec les 8 tests dédiés déjà existants
(`GameServicePileConservationTest`), non remis en cause.

Scripts, résultats et captures d'écran : voir le rapport de session pour
les chemins complets (répertoire de travail temporaire, hors du dépôt -
jamais committés, comme il se doit pour du matériel de vérification
ponctuel).

## 04/10/2026 (suite) - Avatar de renaissance 2,5× trop grand sur iPad en
## mode paysage : le correctif de cadrage du même jour avait un angle mort

Remonté par l'utilisateur avec une capture d'écran réelle de l'animation
"Renaissance !" comparée à la maquette fournie : "J'ai un doute quant à
l'image de l'avatar et à son dimensionnement". Vérifié par mesure DOM
exacte (Playwright, `getBoundingClientRect()`) plutôt que par simple
inspection visuelle - la bonne habitude payée immédiatement : le
diagnostic visuel initial ("avatar minuscule") s'est avéré FAUX, la
mesure a révélé l'inverse.

**Cause précise** : le correctif du même jour qui plafonne les quatre
overlays plein écran à 460px (voir l'entrée précédente, "Animation
mort/renaissance débordait du cadre de jeu sur iPad en mode paysage") a
bien résolu le débordement du FOND (`.rebirth-anim-zoom`, en
`background-size: cover`, exprimé en pourcentage de SA PROPRE boîte -
correctement recalé). Mais `.rebirth-anim-avatar-circle` (le cercle qui
accueille le vrai avatar du joueur, voir `buildProfileAvatarHtml`) calcule
sa position/taille avec `calc(50% - max(Xvw, Yvh))` - un mélange de `%`
(relatif à l'ancêtre positionné, donc déjà correctement recalé sur la
boîte de 460px) et de `vw`/`vh` (TOUJOURS relatifs au VRAI viewport de
l'appareil, quel que soit l'ancêtre - jamais affectés par un plafond de
largeur sur un parent). Le commentaire ajouté au moment du correctif de
cadrage affirmait "ils sont tous exprimés en pourcentage de la boîte de
CET élément, pas du viewport" - FAUX pour ce cas précis (vrai seulement
pour le fond en `background-size: cover`), une erreur de cette session
elle-même, corrigée dans le commentaire en même temps que le code.

**Mesure AVANT correctif** (iPad Pro 11" paysage, 1194×834, Chromium
headless, `getBoundingClientRect()` sur `#rebirthAnimAvatarCircle` après
la fin de l'animation "stamp-in") :
```
boîte overlay (plafonnée)  : left=367 top=0 width=460 height=834
cercle avatar (mesuré)     : width=540.9px (attendu : 211.0px)
écart : +329.9px, soit +156.3% - l'avatar est 2,56× TROP GRAND, rogné par
        le overflow:hidden de l'overlay sur ses bords gauche/droit
```
`max(45.3vw, 25.3dvh)` avec un viewport RÉEL de 1194px de large calcule
45,3% de 1194px = 540,9px, au lieu des 45,3% de la boîte RÉELLE (460px) =
208,4px (puis max avec la hauteur -> 211,0px). Sur un téléphone normal, ce
défaut passait inaperçu car largeur de l'overlay = largeur du viewport
(le plafond de 460px n'a alors aucun effet) - le bug n'existe donc QUE sur
un écran plus large que 460px, exactement le cas introduit par le
correctif du jour même.

**Corrigé** en établissant un contexte de "container query" CSS sur
`.rebirth-anim-overlay` (`container-type: size`) - même technique déjà
utilisée ailleurs dans ce fichier pour un besoin similaire
(`.geco-card-sm`/`.geco-card-lg`, texte proportionnel à la carte plutôt
qu'à l'écran, voir leur commentaire). `.rebirth-anim-avatar-circle` utilise
désormais `cqw`/`cqh` (% de la largeur/hauteur de CETTE boîte précise,
jamais du viewport) à la place de `vw`/`vh` - mêmes valeurs numériques
mesurées historiquement (27/09/2026), seule l'unité change. Avantage
secondaire : plus besoin du repli `vh`→`dvh` ("barre d'adresse mobile qui
se masque/réapparaît") - `cqh` suit déjà la hauteur RÉELLEMENT rendue de
la boîte container, recalculée par le navigateur à chaque changement de
layout exactement comme `dvh` le fait pour le viewport ; aucune ambiguïté
statique/dynamique ne se pose pour une unité de container query.

**Mesure APRÈS correctif** (même script, même viewport) :
```
cercle avatar (mesuré) : width=211.0px (attendu : 211.0px, erreur 0.0%)
centre mesuré  : (596.7, 408.0) - centre attendu : (596.8, 408.1)
```
Exact au dixième de pixel près. Revérifié sur un téléphone classique
(390×844, aucun plafond actif) : 213,5px mesurés pour 213,5px attendus,
erreur 0,0% également - confirme l'absence de régression sur le cas
normal (déjà correct avant, toujours correct après, car `cqw`≈`vw` quand
la boîte container fait exactement la largeur du viewport).

Scripts de mesure et captures : `measure_rebirth_avatar.py` (avant
correctif, iPad paysage), `measure_rebirth_avatar_after.py` (après
correctif, iPad paysage + capture mi-animation `measure-rebirth-avatar-
AFTER-fix.png`, visuellement conforme à la maquette fournie par
l'utilisateur), `measure_rebirth_avatar_phone.py` (après correctif,
téléphone classique, non-régression) - répertoire de travail temporaire,
hors dépôt.

## 04/10/2026 (suite) - Décision tranchée sur la limite QUIT+strict TRM du
## même jour : le joueur sorti continue de toucher le DU (Player.quit)

Suite directe de la "LIMITE TROUVÉE, NON CORRIGÉE" documentée plus haut
(entrée "Seconde relecture indépendante...", 9b9d4b5→178964e) : l'utilisateur
a répondu à la question posée ("vaut-il mieux continuer à lui verser le
dividende ou arrêter ?") - **continuer**, avec les cartes déjà rendues à la
pioche (comportement déjà en place depuis la correction du 20/09/2026) et
l'affichage "visible mais distingué" (jamais masqué des stats/graphiques,
toujours signalé par un badge/une ligne en pointillés).

**Nouveau champ `Player.quit`** (geco-engine) : distinct de `active`
(inchangé, reste faux après un QUIT - gouverne toujours l'éligibilité aux
transactions/à la mort/à la pioche) - `quit` marque spécifiquement "ce
joueur a quitté en libre+strict TRM+smartphone et continue d'être compté
dans la population économique vivante". Mis à `true` dans `Event.java`, cas
QUIT, sous trois conditions cumulatives (jamais ailleurs) :
`EventType.QUIT.equals(evt) && strictTrmExit && (player.getStartingCardsJson()
!= null)` - jamais DEATH (qui reste actif via sa renaissance), jamais hors
libre+strict TRM, jamais un joueur non suivi par smartphone (son
`startingCardsJson` reste à `null` toute la partie, voir Player.java).
Remis à `false` par `Game.recomputeAll()` avant rejeu, comme `active`,
reconstruit ensuite par le rejeu des QUIT réellement rencontrés - garantit
un comportement identique en direct et en rejeu historique (même principe
systématique que `jetonWeak`, voir l'entrée du 11/09/2026).

**Partout où `isActive()` servait à compter "la population vivante" pour
la masse/le DU strict TRM, élargi à `isActive() || isQuit()`** (jamais pour
les 40+ autres usages de `active`, qui gardent leur sens inchangé -
transactions, mort, pioche, "joueurs actifs" affichés) :
- `Game.computeMoneyMassFromActivePlayersJetons()` - la somme des jetons
  inclut désormais un joueur sorti, qui continue donc de compter dans la
  masse (élimine, comme effet de bord naturel plutôt que par un correctif
  isolé, le bug de la limite ci-dessus : son argent ne disparaissait du
  calcul que parce qu'il était compté une fois puis exclu).
- `Game.computeCurrentDU()` - le diviseur N inclut aussi ce joueur, sans
  quoi son inclusion dans la distribution (voir app.js ci-dessous)
  gonflerait indûment le DU des autres.
- `StatsService.computeWealthOverTime` (2 occurrences, M(t)/N(t) pour le
  module Galilée) et `computeMoneyMassDetailHistory` (ratio masse/joueur du
  graphique "Création/destruction monétaire par tour").

**Côté serveur web (app.js)** : la boucle qui distribue un WEALTH_CHECKPOINT
à chaque tour (`wizFinish.onclick`) passe de `game.players.filter(pl =>
pl.active)` à `pl.active || pl.quit`. **BUG TROUVÉ ET CORRIGÉ au passage**
(`renderStepAllPlayersMoney`, étape 1 de l'assistant) : cette même fonction
construit `allPlayersMoneyInventory` (le solde RÉEL pré-rempli de chaque
joueur) en filtrant SEULEMENT `p.active` - un joueur sorti, absent de cette
liste, voyait son entrée retomber sur le repli `{weak:0,...}` au moment
d'ajouter le DU, ÉCRASANT son vrai solde au lieu de l'additionner dessus à
chaque tour (perte totale de ce qu'il avait accumulé). Élargi à `p.active
|| p.quit` également - sans ce correctif, la fonctionnalité "continuer le
DU" aurait silencieusement remis le compteur d'un joueur sorti à zéro (plus
le DU du tour) à CHAQUE tour au lieu de le faire grandir.

**BUG TROUVÉ ET CORRIGÉ en écrivant les tests** (`StatsService.
computeWealthOverTime`) : le correctif du 13/09/2026 forçait
INCONDITIONNELLEMENT `turn = nbTurnsPlanned` pour TOUT événement QUIT,
sur l'hypothèse "QUIT ne survient JAMAIS qu'au tout dernier tour de la
partie" - vraie jusqu'ici (seul l'assistant de fin de partie postait des
QUIT), plus du tout vraie depuis que Player.quit permet un abandon à
N'IMPORTE QUEL tour. Un test (`StatsServiceQuitContinuesDuTest`, Alice
quitte au tour 1 d'une partie à 5 tours) a immédiatement révélé le
symptôme : sa série de richesse comptait 6 points au lieu de 5, avec un
point fantôme plaqué au tour 5 au lieu de son vrai tour de sortie (1).
Corrigé en précalculant, une seule fois avant le rejeu, l'ensemble des
VRAIS QUIT "de fin de partie" (ceux qu'aucun TURN ne suit plus nulle part
dans l'historique complet, obtenu par un balayage arrière de la liste
triée des événements) - seuls ceux-là gardent le correctif du 13/09/2026 ;
tout QUIT mid-partie utilise désormais le tour RÉEL où il survient, comme
DEATH.

**Second bug trouvé et corrigé en écrivant les tests**
(`StatsService.computeWealthByPlayer`, rapport final/moyenne/médiane/Gini) :
cette méthode ne traitait jusqu'ici QUE les événements DEATH/QUIT
(`addGain`, qui ACCUMULE sur un total cumulé "production de valeurs à
vie"), jamais WEALTH_CHECKPOINT - sans changement, la richesse "finalisée"
d'un joueur sorti serait donc restée figée à sa valeur de sortie,
contredisant directement l'objectif de la fonctionnalité. Ajout d'un
nouveau cas `WEALTH_CHECKPOINT`, actif UNIQUEMENT pour un joueur
`isQuit()==true` (jamais pour un joueur encore actif, qui reste "non
finalisé" comme avant) : au lieu d'additionner naïvement chaque nouveau
WEALTH_CHECKPOINT (ce qui compterait plusieurs fois le même argent), un
suivi par DELTA (`openQuitSegmentMonetaryValue`) ne reporte que la
DIFFÉRENCE avec le dernier point connu de ce "segment de vie resté
ouvert" - amorcé à la valeur posée par addGain au moment même du QUIT.
**Piège trouvé en écrivant le test lui-même** (`testFinalReportWealth
AccumulatesAcrossDeathAndQuitWithoutDoubleCounting`) : la toute première
version de ce suivi delta utilisait `computeGain` (monnaie + cartes)
comme référence - or un WEALTH_CHECKPOINT ne porte JAMAIS de mouvement de
cartes (toujours 0), donc comparer une référence posée au QUIT (avec la
valeur RÉELLE des cartes qu'il détenait) à un `computeGain` ultérieur
(cartes toujours à 0) soustrayait à tort cette valeur dès le premier
WEALTH_CHECKPOINT suivant - alors qu'elle avait déjà été correctement
comptée UNE FOIS par `addGain` à l'instant du QUIT. Corrigé en utilisant
`computeMonetaryGain` SEULE (jamais `computeGain`) pour la référence et le
suivi delta - les cartes, comptées une fois pour toutes à la sortie, ne
sont plus jamais retouchées ensuite.

**Affichage "visible mais distingué"** (décision explicite de
l'utilisateur) : nouveau champ `quit`/`quitEarly` exposé par
`PlayerDto`/`PlayerSelfViewDto` (serveur, côté joueur et animateur) et par
`PlayerWealth`/`PlayerWealthSeries` (StatsService, rapport final et
courbes de richesse dans le temps) - jamais une exclusion de ces joueurs
des stats/graphiques, toujours une distinction visuelle :
- Badge bleu neutre (`.status-quit`, volontairement différent des badges
  d'alerte mort/prison/faillite) dans la liste des joueurs du tableau de
  bord, dans les deux étapes concernées de l'assistant de fin de tour
  (inventaire des soldes, prévisualisation du DU), et sur l'écran "Profil"
  du smartphone du joueur lui-même ("vous continuez de toucher le
  Dividende Universel").
- Ligne en pointillés (`borderDash`) + suffixe "(sorti)" dans la légende
  sur les 3 graphiques de richesse dans le temps (module Galilée, combiné,
  cartes) et couleur de barre distincte + suffixe sur l'histogramme
  "Richesse finale par joueur".

**Vérifié** : 2 nouveaux tests unitaires (`FreeMoneySystemTest.
testStrictTrmQuitPlayerKeepsReceivingDuAndStaysCountedInMass`, moteur pur -
reproduit exactement le scénario 7+7=14 de la limite d'origine et
confirme qu'il ne casse plus, PUIS que le DU continue de grandir et que N
reste à 2 ; `StatsServiceQuitContinuesDuTest`, 2 méthodes côté serveur -
série de richesse qui continue de croître après un QUIT mid-partie, et
rapport final qui additionne chaque "vie" une seule fois, mort+sortie
incluses, sans jamais recompter les cartes). Campagne HTTP réelle
(`verify_quit_feature.py`, 3 joueurs, 8 tours, un QUIT au tour 1 suivi de
7 WEALTH_CHECKPOINT consécutifs dont une mort d'un autre joueur en
parallèle) : DU continu confirmé (jetonWeak 7→8→...→14, +1 par tour sans
interruption), transaction explicitement refusée ("Ce joueur n'est plus
actif dans la partie"), inventaire de cartes vide après la sortie, masse
monétaire jamais décroissante sur toute la partie, masse finale = somme
exacte des jetons (actifs + sortis comptés), courbes de richesse marquées
`quitEarly=true` avec croissance continue après la sortie, croissance de
la richesse finale strictement égale à la croissance de sa seule
composante monétaire (preuve indépendante du catalogue de cartes qu'aucun
double comptage n'a eu lieu). Vérification visuelle (Playwright,
`verify_quit_ui.py`) : badge et lignes en pointillés bien rendus sur le
tableau de bord et les 4 graphiques du rapport (captures `quit-feature-
dashboard.png`/`quit-feature-report.png`, répertoire de travail
temporaire, hors dépôt). Suite complète `mvn clean package` verte avant
commit.

## 04/10/2026 (suite) - Revue à deux agents du commit 8006d14 ci-dessus :
## deux bugs réels trouvés et corrigés (commit b8ba389)

Revue à deux niveaux demandée explicitement par l'utilisateur. Le premier
agent de contrôle a trouvé et corrigé DEUX bugs réels dans le commit
8006d14, tous deux dans des cas que la campagne de vérification HTTP
d'origine (passant par l'API directement) ne pouvait pas révéler :

1. **`app.js`, `wizFinish.onclick`** : le commit 8006d14 avait élargi les
   DEUX étapes d'AFFICHAGE de l'assistant de fin de tour
   (`renderStepAllPlayersMoney`/`renderStepOtherDU`) à `p.active ||
   p.quit`, mais avait oublié la boucle qui POSTE RÉELLEMENT le
   WEALTH_CHECKPOINT (`Api.recordEvent`) - restée filtrée sur `pl.active`
   seul. Conséquence : en usage RÉEL via l'interface (jamais révélé par un
   script qui appelle l'API directement), un joueur sorti ne recevait plus
   jamais de WEALTH_CHECKPOINT - son solde restait figé pour toujours,
   annulant silencieusement l'intégralité de la fonctionnalité.
2. **`StatsService.computeWealthByPlayer`, cas WEALTH_CHECKPOINT** : la
   condition testait `event.getPlayer().isQuit()` (état FINAL/actuel du
   joueur), pas son état au moment précis de CET événement dans la
   relecture CHRONOLOGIQUE. Un joueur qui finit par quitter APRÈS avoir
   joué plusieurs tours actifs (le cas le plus courant) voyait donc ses
   WEALTH_CHECKPOINT antérieurs à son QUIT (reçus quand il était encore
   actif) comptés en plus de ce que `addGain(QUIT)` compte déjà (valeur
   absolue incluant déjà cette croissance) - un double comptage, mesuré à
   +5,8% sur un scénario à 5 tours actifs avant sortie. Corrigé par un
   suivi chronologique (`quitSoFarInReplay`, rempli uniquement au moment
   où le QUIT est réellement traité dans la boucle) plutôt que l'état
   final du joueur.

Les deux correctifs ont été vérifiés indépendamment par le second agent de
contrôle (scripts HTTP/Playwright écrits de zéro, jamais une copie de ceux
du premier agent) : double comptage confirmé disparu (mesure propre sur un
scénario à 3 tours actifs : 13 obtenu contre 18 attendu si le bug était
revenu), solde réel d'un joueur sorti strictement croissant sur 5 cycles
complets de l'assistant pilotés par de VRAIS clics Playwright (7→16→36→
82→187→426), test de régression confirmé détecter effectivement le bug
(échoue `10` attendu vs `14` obtenu quand le correctif est annulé
temporairement). `mvn clean package` relancé indépendamment par les deux
agents (76/76 tests à chaque fois).

**Limite résiduelle mineure signalée, non corrigée** (trouvée par le
second agent de contrôle, hors périmètre des deux bugs ci-dessus) :
`isSmartphoneLibre`/`isSmartphoneDebt` (app.js, détection du mode
d'affichage de l'assistant - "jetons" vs "unités monétaires") restent
calculés via `game.players.some(p => p.active && p.hasStartingAllocation)`
- `p.active` SEUL, jamais élargi à `p.active || p.quit`. Cohérent avec le
commentaire du code ("même détection que côté moteur,
`Event.isSmartphoneTrackedGame()`", qui a exactement le même
périmètre `p.isActive()` seul, voir son propre commentaire) - PAS une
régression de ce chantier, un choix de conception pré-existant partagé par
le moteur et le client. Si TOUS les joueurs d'une partie finissent par
quitter (plus aucun joueur strictement actif), l'assistant basculerait en
affichage "jetons bruts" au lieu "d'unités monétaires" pour les joueurs
restants (tous sortis) - purement cosmétique (la boucle de POST réelle,
déjà corrigée, n'utilise pas cette variable et reste correcte), cas limite
peu probable mais pas impossible. Décision à prendre par l'utilisateur :
élargir cette détection à `isQuit()` aussi (et, par cohérence, la même
chose côté moteur dans `Event.isSmartphoneTrackedGame()`), ou documenter
que ce cas extrême reste un repli cosmétique acceptable.

## 10/10/2026 - Animations "Commencez !"/"Stop !" (commit b70216b) et revue
## à deux agents : un bug réel trouvé et corrigé (commit 418f09b)

Implémentation de deux animations plein écran sur les smartphones des
joueurs, demande explicite de l'utilisateur (images jointes "Debut.jpeg"/
"Stop.jpeg") : "Commencez !" au début de chaque tour, "Stop !" à la fin,
modélisées sur les animations existantes "Mort du joueur"/"Renaissance !"
(même gabarit JS/CSS, effet "explosion" cuit directement dans la
transition CSS du fond plutôt que de réutiliser `#animFlashOverlay` -
risque de collision avec une animation de mort/renaissance/carré encore en
cours pour un autre joueur, ces files d'attente n'étant jamais
synchronisées entre elles). "Début de tour" réutilise la diffusion WS
existante (`event`/`TURN`) ; "fin de tour" n'avait AUCUNE diffusion
existante côté serveur (ni le clic manuel ni l'expiration automatique du
minuteur n'appelaient jusque-là le serveur) - nouvel endpoint `POST
/api/games/{id}/turn/announce-end` (sans mutation d'état) + diffusion WS
`turn_ending` ajoutés pour ce seul besoin. Détail complet dans le message
du commit `b70216b`.

Revue à deux niveaux demandée explicitement par l'utilisateur (identique
au protocole déjà suivi pour le commit 8006d14 ci-dessus), avec en plus
une campagne de test à grande échelle demandée explicitement : 3 parties
monnaie libre+smartphone, 9 joueurs + animateur, 8 tours chacune
(`playwright`, durée de tour raccourcie à 20-35s au lieu de 180s pour
rester exécutable - exerce exactement le même code côté client, voir
`startTurnTimer()`/`update()`, juste plus vite). Agent de contrôle : 0 bug
trouvé, campagne complète documentée (51 captures d'écran, 72/72
vérifications croisées jetons joueur/animateur, garde anti-interruption
"testée 3 fois" sans jamais mettre le réseau sous contrainte), aucun
scénario de blocage total des échanges observé sur 54 tentatives, un
risque théorique non observé signalé (raréfaction de modèles de cartes sur
des parties très longues, 12+ tours - à surveiller, pas d'action requise).

Le second agent (audit indépendant, scripts et scénarios Playwright écrits
de zéro, jamais une copie de ceux du premier) a confirmé l'essentiel du
rapport du premier agent (build/tests/i18n, les deux points où il
s'auto-disculpait - détection DOM peu fiable sous charge : artefact de son
propre sondage externe, confirmé par un MutationObserver posé EN PAGE ;
erreur 500 de l'assistant de fin de partie au dernier tour : prouvé
matériellement étranger à b70216b par lecture exhaustive du diff, ce
commit ne touchant aucune ligne de ce flux) - **mais a trouvé un vrai bug
que le premier agent avait manqué** :

**Garde anti-interruption contournable par un aller-retour réseau réel.**
La garde ("l'animation plein écran ne doit jamais s'afficher si une
modale d'achat/vente est ouverte") testait `state.cardModalOffer`
(player-view.js) - un champ qui ne devient non-null qu'une fois
`generateCardModalQr()` revenu du serveur. Or `openCardModal()` affiche
déjà la modale ET lance ce round-trip de façon SYNCHRONE, avant tout
`await` - `state.cardModalItem`, lui, est posé en tout premier, avant le
moindre aller-retour réseau. Sur un réseau rapide (poste de test local),
le round-trip se termine en quelques millisecondes, refermant la fenêtre
de course avant qu'un test manuel ne puisse l'atteindre - exactement
pourquoi le premier agent, qui a testé cette garde "3 fois" sans jamais
ralentir artificiellement le réseau, ne l'a pas vue. Reproduit par le
second agent avec Playwright + réseau ralenti via CDP (800ms, un "accroc
wifi" ordinaire avec de nombreux téléphones, déjà documenté ailleurs dans
ce projet comme un cas réel fréquent - voir plus haut dans ce document,
09/09/2026) : un joueur qui vient de taper sur une carte pour la vendre,
pendant que son QR est encore en cours de génération, voyait l'animation
plein écran (`pointer-events:auto`) recouvrir intégralement sa modale -
très exactement le blocage de ~1,5s que cette garde avait été écrite pour
éviter, juste avec le mauvais indicateur. Corrigé (commit `418f09b`,
cherry-pické depuis le worktree du second agent dans la branche
principale) : `state.cardModalItem` à la place de `state.cardModalOffer`
aux 4 endroits où b70216b avait introduit ce test - `state.cardModalOffer`
reste le bon test ailleurs dans ce même fichier (`handleOwnSaleCompleted`,
qui doit vérifier que la modale correspond À CETTE offre précise, pas
seulement qu'une modale est ouverte), volontairement non touché. Vérifié
après correctif : `mvn clean package` vert (76/76 tests, aucune
régression), scénario Playwright dédié confirmant la fuite AVANT le
correctif et sa disparition APRÈS (repli sur l'infobulle, modale intacte).

**Point produit signalé, non corrigé** (trouvé par le second agent, pas un
bug franc - décision utilisateur en attente, même esprit que les points
similaires déjà consignés dans ce document) : un clic MANUEL précoce sur
"Terminer le tour" (bien avant l'expiration naturelle du minuteur, hors
pause) déclenche désormais "Stop !" sur tous les téléphones, alors que
`/turn/announce-end` ne mute AUCUN état serveur par conception (pure
diffusion) - `tradingAllowed` reste `true` côté serveur juste après
l'annonce. Un joueur pourrait donc en théorie continuer à échanger
pendant que son téléphone affiche "Stop !" puis l'écran Profil. Ce
comportement existait déjà AVANT b70216b (un clic manuel sur "Terminer le
tour" n'a jamais bloqué le serveur) - b70216b n'est donc pas une
régression à proprement parler, mais lui donne pour la première fois un
signal visuel fort et potentiellement trompeur. Non corrigé : décision
produit ambiguë (faut-il que "Terminer le tour" bloque réellement les
échanges dès le clic, ou le signal visuel doit-il simplement refléter
l'intention de l'animateur sans contrainte serveur immédiate ?), à arbitrer
par l'utilisateur.

## 10-11/10/2026 - Validation dette+smartphone et troc+smartphone (pioche,
## mort/renaissance, Commencez!/Stop!) : 4 campagnes + 2 revues à deux
## agents, 7 bugs réels trouvés et corrigés

Suite directe du chantier "Commencez !"/"Stop !" ci-dessus : l'utilisateur a
demandé de "reporter" (valider en pratique) le comportement de la pioche, de
l'animation mort/renaissance et des animations début/fin de tour sur les
parties monnaie DETTE+smartphone et TROC+smartphone - ces trois mécanismes
étaient déjà conçus pour être agnostiques du système monétaire (voir plus
haut dans ce document et CLAUDE.md, "Pioche/carré/promotion PARTAGÉE"), mais
n'avaient jamais été réellement exercés hors de la monnaie libre. Demande
explicite : 3 parties par système (4/8/16 joueurs, 12 tours/5 min -
raccourci en pratique pour rester exécutable, voir plus bas), vérification
des animations/transactions/cohérence téléphone-animateur/stats, et une
revue à deux agents indépendants par campagne (comme pour le chantier
précédent).

Quatre agents de contrôle lancés en parallèle (dette, troc), suivis de deux
agents d'audit indépendants (un par système monétaire, chacun n'ayant vu ni
le raisonnement ni les hypothèses du premier) - même protocole que pour
b70216b ci-dessus. **7 commits de correctifs au total**, tous vérifiés par
la session principale (relecture des diffs, `mvn clean package` sur la
branche fusionnée) avant fusion :

### Dette+smartphone (5 commits : `9b27879`→`84887b5`)

1. **Aucune UI animateur pour les demandes de crédit smartphone** - le
   bouton "Demander un crédit" côté joueur et les routes serveur
   existaient depuis le 30/08/2026, mais rien côté `app.js`/`index.html`
   ne les affichait ni ne permettait de les traiter : un cul-de-sac
   complet pour un animateur utilisant l'application normalement (seul un
   appel direct à l'API pouvait approuver une demande). Corrigé par un
   panneau "Demandes de crédit" sur le tableau de bord (visible en dette+
   smartphone), réutilisant telles quelles les routes serveur déjà
   fonctionnelles.
2. **Saisie bancaire (BANKRUPT/PRISON/CANNOT_PAY) effaçant tout le solde
   au lieu du seul montant saisi** - `Event.applyEvent()` débitait
   d'abord le bon montant, puis un `fallthrough` Java partagé avec QUIT/
   DEATH remettait `jetonWeak` à 0 INCONDITIONNELLEMENT juste après, pour
   TOUS les cas tombant dans ce bloc - correct pour une sortie définitive
   (QUIT/DEATH), faux pour une simple saisie ciblée (le joueur reste
   actif). Un joueur avec 50 jetons saisi de 10 se retrouvait à tort à 0
   au lieu de 40 - détecté par une vérification de cohérence masse
   globale / somme des jetons réels, qui a révélé une masse négative en
   conditions réelles. Corrigé : la remise à zéro inconditionnelle est
   désormais strictement limitée à QUIT/DEATH. 2 tests de régression
   ajoutés à `DebtMoneySystemTest`.
3. **"Un joueur quitte" n'enregistrait JAMAIS l'événement QUIT pour un
   joueur sans dette en cours** - trouvé par le SECOND agent (audit),
   contredisant l'affirmation du premier ("mécanisme vérifié correct par
   ailleurs"). Bug SÉRIEUX et PRÉ-EXISTANT (jamais introduit par les
   correctifs 1-2 ci-dessus, mais touchant potentiellement TOUS les modes
   de jeu, pas seulement dette+smartphone - `curDebt<=0` est le SEUL cas
   possible en libre et en troc, qui n'ont jamais de dette) : jamais
   détecté jusqu'ici, probablement parce que les campagnes de test
   précédentes (dont la campagne QUIT-continue-le-DU du 04/10/2026,
   `verify_quit_feature.py`) déclenchaient le QUIT par un appel API
   direct, jamais en cliquant réellement le bouton animateur. Cause
   racine : `openPlayerQuitDialog()` enchaîne plusieurs étapes dans LA
   MÊME `<dialog>` en rappelant `openDialog()` depuis l'intérieur du
   `onSubmit()` de l'étape précédente, mais le gestionnaire générique de
   `openDialog()` faisait TOUJOURS `dlg.close()` juste après `await
   onSubmit()` - y compris quand `onSubmit()` venait de ROUVRIR la boîte
   avec l'étape suivante, la refermant donc instantanément, sans erreur
   visible, avant que l'animateur ait pu la remplir. Corrigé par un
   compteur de génération (`dlgOpenSeq`) dans `openDialog()` lui-même
   (solution générale, le seul appelant chaînant des dialogues de cette
   façon dans tout le fichier, vérifié par grep) : le `dlg.close()`
   générique ne s'exécute que si aucun appel imbriqué plus récent n'a
   entre-temps fait avancer la boîte. Second bug adjacent corrigé au
   passage : le formulaire "inventaire de départ" de ce même bouton
   n'était jamais prérempli depuis le vrai solde smartphone (contrairement
   à "Ne peut pas payer", déjà préremplie depuis le 18/09/2026) - risque
   de masse monétaire FANTÔME (l'inverse du déficit du point 4 ci-dessous)
   si l'animateur valide à 0 sans connaître le vrai solde. Corrigé par
   réutilisation de `computeCannotPayPrefill`.
4. **Problème signalé, NON corrigé** (décision produit) : le bouton
   rapide "Rembourser le crédit" envoie le montant NOMINAL de la dette
   sans jamais vérifier le solde réel du joueur à cet instant - `jetonWeak`
   clampé à 0 côté joueur, mais la masse monétaire globale réduite du
   montant nominal intégral → déficit fantôme. Confirmé indépendamment par
   les DEUX agents avec des scénarios chiffrés différents - le second a
   précisé que ce n'est PAS un cas limite nécessitant une dépense
   intermédiaire comme le laissait entendre le premier : l'écart entre
   `principal` (crédité en jetons) et `principal+interest` (dette
   nominale) suffit à lui seul dès qu'un crédit a un intérêt non nul (cas
   par défaut de l'UI) - donc systématique, pas occasionnel. Trois options
   restent ouvertes (bloquer au solde réel, plafonner silencieusement,
   documenter comme limite acceptable) - décision utilisateur nécessaire.
5. **Bug de sécurité/intégrité trouvé par le second agent dans le
   correctif du premier (panneau crédit, point 1)** : `POST .../approve`
   et `/decline` vérifiaient le statut "pending" d'une demande via un
   simple `get()`, PUIS appelaient `recordEvent()`, PUIS marquaient la
   demande résolue - un contrôle-puis-écriture (TOCTOU) SANS AUCUN verrou
   entre ces étapes. `GameService.withGameLock` protège bien l'état DE LA
   PARTIE pendant `recordEvent`, mais jamais l'état séparé, en mémoire, de
   `CreditRequestService`. Exactement la même famille de bug que celui
   trouvé le 27/09/2026 sur les échanges troc (+31073 unités créées de
   rien, voir "Pièges déjà rencontrés" plus bas) - reproduit à l'identique
   avec un vrai test de concurrence HTTP (5 requêtes `/approve` parallèles
   sur la même demande = 5× le crédit accordé). Corrigé par une réservation
   atomique (`CreditRequestService.tryClaim()`, `computeIfPresent`) AVANT
   tout appel à `recordEvent` - seul l'appelant qui gagne la course
   continue, les autres sont rejetés (400) sans jamais toucher au moteur.

### Troc+smartphone (2 commits : `a93c281`, `f94d02d`)

1. **`Player.goodsCount` (tableau de bord animateur) jamais mis à jour par
   un carré troc+smartphone** - resté figé sur la dotation de départ,
   alors que le téléphone du joueur affichait le bon total : `checkAndCashInSquaresUnlocked`
   ne touchait jamais ce champ (seul l'ancien mécanisme "carte-contre-
   jetons", remplacé le 18/09/2026, et la renaissance le faisaient).
   Corrigé en ajustant `goodsCount` du même delta exact que les cartes
   réellement échangées, gated à `Game.MONEY_TROC` uniquement. Corrigé au
   passage : le titre de l'écran de résultat d'un échange réussi affichait
   "Achat réussi !" au lieu d'un intitulé propre au troc.
2. **Deux bugs supplémentaires trouvés par le second agent** : (a) l'EN-TÊTE
   de l'écran de confirmation d'échange restait figé sur "Confirmer
   l'achat ?" même en troc (repéré par la session principale sur une
   capture d'écran du premier agent, absent de son rapport) - le corps de
   l'écran affichait pourtant déjà "Confirmer l'échange ?" correctement
   depuis le 18/09/2026 ; cause : `SCREEN_HEADERS.scanConfirm.titleKey`
   était une chaîne statique, écrasée à chaque `showScreen()` APRÈS que le
   corps ait posé le bon texte - corrigé en acceptant une fonction pour
   `titleKey` (seul écran concerné). (b) `Player.goodsCount` jamais remis
   à 0 à un QUIT en troc+smartphone - même catégorie de bug que le
   correctif du premier agent pour le carré, trouvé en vérifiant
   empiriquement qu'une sortie de joueur rend bien ses cartes : son
   inventaire réel passait bien à `{}`, mais le tableau de bord continuait
   d'afficher son ancien nombre d'objets. Corrigé dans le même bloc qui
   vide déjà `startingCardsJson` au QUIT.
3. **Problème signalé, NON corrigé** (décision produit, confirmé
   numériquement par les deux agents indépendamment) : la "richesse" troc
   rapportée par `/report` additionne le gain de CHAQUE mort/sortie
   successive au lieu de ne refléter que l'inventaire final - contredit
   la règle 9 documentée (`docs/10-etape-plugins-troc.md` : "richesse
   finale = nombre d'objets possédés EN FIN DE partie", une valeur
   instantanée, pas cumulative). Exemple chiffré : un joueur mort une
   fois (4 cartes, valeur 4) puis "finalisé" en fin de partie avec la
   MÊME main (aucune carte acquise entre les deux) se voit rapporter une
   richesse de 8, le double de son inventaire réel. Deux options restent
   ouvertes (garder le cumul et corriger la règle écrite ; ou faire que
   `StatsService.computeWealthByPlayer` REMPLACE au lieu d'additionner
   pour le troc, sans toucher dette/libre) - décision utilisateur
   nécessaire.

### Vérifications transverses, confirmées par les deux campagnes

Pioche/carré/promotion, mort/renaissance et Commencez!/Stop! fonctionnent
correctement dans les deux systèmes (captures d'écran à l'appui pour
chacun) - l'architecture déjà partagée (voir "Pioche/carré/promotion
PARTAGÉE" dans CLAUDE.md) tenait donc bien ses promesses, les bugs trouvés
ci-dessus étant tous dans du code ADJACENT (affichage animateur, dialogues,
concurrence), jamais dans le cœur du mécanisme partagé lui-même. Garde
anti-interruption des animations Commencez!/Stop! (voir le chantier
précédent) revérifiée fonctionnelle dans les deux systèmes. Conservation
totale des cartes (pioche + mains de tous les joueurs) revérifiée après
carré ET après QUIT dans les deux systèmes. 82 tests verts après fusion de
l'ensemble des 7 commits (28 geco-engine + 54 geco-server, dont 8 tests
nouveaux : 2 dette + 4 troc + audit troc), script i18n relancé (aucune clé
manquante fr/en).

**Point de fluidité non tranché** (signalé par le second agent dette,
budget de temps insuffisant pour l'approfondir) : la campagne principale
dette (échanges réels via Playwright) n'a réussi que 45/253 tentatives
d'échange (18%), attribué par le premier agent à un défaut de SON script
(modale de carte parfois bloquée après un échec) plutôt qu'à l'application
- plausible (un test ciblé séparé a produit 47 carrés en cascade sans
difficulté), mais jamais confirmé de façon indépendante. Si des animateurs
réels rapportent une difficulté à échanger à grande échelle en dette+
smartphone, ce point mériterait d'être réexaminé en priorité.

### 17/10/2026 — "Phase 0" post-diffusion : correction du bug "Annuler" (dette+smartphone)

Première étape d'une feuille de route de préparation à la diffusion externe
(README, installation facile, remontée de bugs, future monnaie MDBC -
discutée avec l'utilisateur ce jour, voir le chat pour le plan complet).
L'utilisateur a demandé de traiter en priorité le bug "Annuler" déjà
documenté dans `CLAUDE.md` ("Pièges déjà rencontrés", identifié le
27/09/2026) avant tout le reste.

**Analyse** : ce bug recouvrait en réalité DEUX causes distinctes, jamais
démêlées jusqu'ici :
1. Un achat/vente smartphone (`Transaction`) n'est pas un `Event`, donc
   n'est jamais rejoué par `Game.recomputeAll()` - annuler un événement
   sans rapport peut remettre les jetons d'un joueur à leur valeur
   d'avant un achat déjà effectué. **Nécessite un vrai redesign du rejeu**
   (faire que `Transaction` soit elle aussi rejouable, en plus des
   `Event`) - décision produit non triviale, laissée en l'état, décision
   utilisateur toujours nécessaire avant de s'y attaquer.
2. En dette+smartphone spécifiquement, chaque rejeu réappliquait aussi les
   crédits (`NEW_CREDIT`), qui rajoutent leur principal aux jetons à
   CHAQUE rejeu (mesuré à l'époque : "3 'Annuler' après un crédit de 10
   unités font passer les jetons de 10 à 40"). Cause, une fois le code
   relu en détail : `Game.recomputeAll()` remet déjà à zéro `curDebt`/
   `curInterest`/`active`/`quit`/`visitedBank`/`prisonUntilTurn` avant de
   rejouer tout l'historique depuis le début, mais jamais `jetonWeak`/
   `jetonMedium`/`jetonStrong` - alors qu'`Event.applyEvent()`, cas
   NEW_CREDIT (dette+smartphone), fait `jetonWeak += principal` (un AJOUT
   relatif, exactement comme `curDebt += principal` juste à côté, mais SANS
   bénéficier de la même remise à zéro). Cette seconde cause, elle, est un
   simple oubli mécanique, corrigeable immédiatement sans attendre le
   redesign plus large du point 1 - c'est celle traitée aujourd'hui.

**Correctif** : remise à zéro de `jetonWeak`/`jetonMedium`/`jetonStrong`
dans `Game.recomputeAll()`, au même endroit que les autres champs dérivés
- mais **restreinte explicitement à `Game.MONEY_DEBT`**, jamais appliquée
telle quelle à la monnaie libre. Une première version non restreinte a
cassé 3 tests existants (`StatsServiceExchangeStatsTest`, détecté avant
toute mise en production, jamais en usage réel) : en monnaie libre, la
dotation de départ (7 unités, `GameService.dealStartingHandsForLibreIfNeeded`)
est posée en DEHORS de tout événement - aucun événement ne la recrée au
début du rejeu. Tant qu'aucun `WEALTH_CHECKPOINT`/`DEATH` n'a encore eu
lieu pour un joueur donné (typiquement le tout premier point "tour 1"
d'un graphique historique), une remise à zéro aveugle écrasait à tort
cette dotation réelle par 0 avant que le premier `WEALTH_CHECKPOINT` ne la
rétablisse plus tard dans le même rejeu (mesuré : masse "tour 1" passée de
14, pour 2 joueurs, à 0). Analyse plus poussée : en monnaie libre,
`WEALTH_CHECKPOINT` et le cas `DEATH` affectent TOUJOURS ces trois champs
par une AFFECTATION absolue (valeur transportée par l'événement lui-même,
jamais dépendante de l'état courant du joueur) - une remise à zéro
préalable n'y change donc rigoureusement rien d'utile, contrairement à la
dette qui n'a PAR CONSTRUCTION aucun point de contrôle absolu en cours de
partie (jamais de dotation gratuite, QUE des ajouts/retraits relatifs
NEW_CREDIT/INTEREST_ONLY/saisies) - d'où le besoin réel de cette remise à
zéro, mais pour elle seule.

**Vérifications** : nouveau test de régression
(`GameServicePileConservationTest.testUndoOfUnrelatedEventNeverDuplicatesDebtSmartphoneCredit`)
reproduisant EXACTEMENT le scénario documenté (crédit de 10, 3 "Annuler"
sur des événements sans rapport) - confirmé en échec AVANT correctif
(10→20 dès la première annulation), confirmé stable à 10 après. Suite
complète : 244/244 tests verts (aucune régression, y compris les tests
"module Galilée"/masse monétaire en libre, une fois le correctif restreint
à la dette). Reproduction HTTP réelle via le vrai bouton "Annuler"
(`POST /api/games/{id}/undo`, Playwright + fetch direct) : solde confirmé
stable à 10 après 3 annulations successives. Vérification complémentaire
du graphique "module Galilée" (`GET /wealth-over-time`) sur une partie
libre réelle : comportement inchangé, confirmé indépendant de ce
correctif (ce graphique dérive ses points de `WEALTH_CHECKPOINT`
directement, jamais de `player.jetonWeak`).

**Reste non corrigé, documenté séparément** (voir `CLAUDE.md`, même
entrée, et `docs/13-etape3-etat-et-feuille-de-route.md`, item 4bis) : la
cause n°1 ci-dessus (achat/vente non rejouée) et un bug distinct sur le
graphique "Évolution de la masse monétaire" (`StatsService.computeMoneyMassHistory`,
"Tour 1" affiche la masse finale) - confirmé aujourd'hui comme ayant une
cause DIFFÉRENTE de celle corrigée ici (`Game.moneyMass`, lui, a toujours
été correctement remis à zéro avant rejeu, y compris pour la dette) -
cause réelle encore à investiguer séparément si souhaité.

### 17/10/2026 (même soir) — Les deux points laissés en suspens ci-dessus tranchés par l'utilisateur

Message utilisateur, en réponse directe au rapport sur le correctif
"Annuler" ci-dessus :

> Ce qui reste ouvert, non traité ici (comme convenu, décision à prendre
> séparément) : L'autre moitié du bug "Annuler" original : un achat/vente
> de carte n'est pas rejoué, donc annuler un événement sans rapport peut
> toujours remettre les cartes d'un joueur à un état antérieur. Nécessite
> un vrai redesign du rejeu — en attente de ta décision sur l'approche.
> => Les transactions validées restent validées. Autrement ça impacterait
> tout un tas d'opérations en cascades. Ça serait compliqué à coder et ça
> risquerait de vraiment altérer la qualité du jeu.
>
> Bug séparé (cause différente, confirmée indépendante) : le graphique
> "masse monétaire" affiche la masse finale pour "Tour 1" au lieu de la
> masse réelle à ce tour. => Corrige en t'assurant bien ensuite que tout
> est correct à présent.

#### 1. Achat/vente non rejouée par "Annuler" : décision FINALE, pas de redesign

L'utilisateur tranche explicitement en faveur du statu quo plutôt que du
redesign du rejeu envisagé le 27/09/2026 : les transactions
(achats/ventes smartphone) restent définitivement hors du mécanisme de
rejeu (`Game.recomputeAll()`), par choix délibéré plutôt que par limite
technique non résolue. Documenté comme tel dans `CLAUDE.md` et
`docs/13-etape3-etat-et-feuille-de-route.md` (item 4bis) - à ne plus
rouvrir comme un bug, seulement comme une limite assumée si jamais
reposée.

#### 2. "Tour 1 = masse finale" sur les deux graphiques restants : cause et correctif

**Investigation** : le même bug, déjà trouvé et corrigé le 27/09/2026
*localement au rapport* "Masse monétaire détaillée"
(`StatsService.computeMoneyMassDetailHistory`, via
`resetJetonsToStartOfGameForReplay`), avait été volontairement laissé tel
quel sur les deux AUTRES graphiques qui partagent le même mécanisme de
rejeu, en attendant précisément cette décision (voir l'entrée du
27-29/09/2026 plus haut : "le même appel s'y applique en une ligne") :

- `StatsService.computeMoneyMassHistory` → graphique "Évolution de la
  masse monétaire" (`chartMoneyMass`/`chartReportMoneyMass` dans
  `app.js`), affiché à la fois sur le tableau de bord "Partie en cours"
  et sur l'écran de rapport final.
- `StatsService.computeWealthOverTime` → courbe "module Galilée"
  (`renderGalileeChart`), plus précisément son mode "relatif"
  (`PlayerWealthPoint.relativeToAverage`, le ratio richesse/moyenne M(t)/N(t)
  qui doit converger vers 1.0 selon la TRM) : dépend lui aussi de
  `Game.getMoneyMass()` au moment de chaque `TURN` rejoué, donc sujet au
  même défaut en théorie, même si son observabilité concrète est plus
  étroite (voir plus bas) que pour le graphique "masse monétaire".

Reproduit avec le scénario déjà existant de
`StatsServiceExchangeStatsTest.testExchangeStatsMatchHandTrackedGroundTruth`
(3 joueurs, 21 unités de dotation de départ réelle, soldes gonflés à
plusieurs ordres de grandeur par `boostAllBalances` au fil des tours) :
AVANT correctif, `computeMoneyMassHistory` donnait, pour le point "tour
1", **1 610 612 733** (débordement/valeur résiduelle issue de la masse
finale gonflée) au lieu de **21** (3 × 7, la dotation de départ réelle) -
exactement la signature du bug documentée dans `CLAUDE.md` depuis le
27/09/2026.

**Correctif** : `resetJetonsToStartOfGameForReplay`/sa restauration en
`finally` (déjà écrite et éprouvée pour `computeMoneyMassDetailHistory`)
réutilisée TELLE QUELLE, sans aucune modification de sa logique, dans
`computeMoneyMassHistory` et `computeWealthOverTime` - chacune enveloppe
désormais son propre appel à `Game.recomputeAll()` dans le même
try/finally : jetons remis à la dotation de départ réelle avant le rejeu
(0 pour un joueur arrivé après le premier `TURN`), restaurés à leur
valeur réelle (celle de la partie en cours, jamais persistée) juste
après, qu'une exception survienne ou non. Strictement un NO-OP hors
libre+smartphone (la fonction elle-même renvoie une table vide dans ce
cas, voir sa Javadoc) - aucun effet possible sur la dette/le troc.

**Note sur `computeWealthOverTime`** : contrairement à
`computeMoneyMassHistory` (où l'écart est immédiatement visible sur
N'IMPORTE QUEL scénario strict TRM+smartphone), l'effet concret du bug
sur le ratio `relativeToAverage` du point "tour 1" lui-même ne se
manifeste que si un joueur a une valeur monétaire RÉELLEMENT connue
(`WEALTH_CHECKPOINT`/`DEATH`/`QUIT`) déjà survenue AVANT ou PENDANT ce
tout premier tour (une mort en cours de tour 1, par exemple) - un joueur
qui n'a encore traversé aucun bilan reste de toute façon à 0 au
numérateur (0 ÷ n'importe quoi = 0), rendant le défaut du dénominateur
invisible pour lui à ce point précis. Corrigé par construction, par
symétrie avec les deux autres méthodes plutôt que par une preuve
isolée d'un scénario qui le rend visible - même mécanisme, même
défaut de fond (`Player.jetonWeak` jamais remis à son état de départ
avant rejeu), donc même correctif justifié.

**Vérifications** :
- `StatsServiceExchangeStatsTest.testExchangeStatsMatchHandTrackedGroundTruth`
  étendu avec des assertions sur `GameStats.moneyMassHistory()` : le
  point "tour 1" (après le point artificiel "tour 0") doit valoir 21
  (dotation de départ réelle), jamais la masse finale gonflée - confirmé
  en échec AVANT correctif (`1610612733` au lieu de `21`, capturé en
  relançant le test avec le correctif temporairement annulé via
  `git stash`), confirmé stable à 21 APRÈS.
- `mvn clean package` complet : 57 tests côté `geco-server`/28 côté
  `geco-engine`, tous verts, aucune régression - en particulier les deux
  tests déjà existants de `StatsServiceWealthOverTimeTest`
  (déduplication du point QUIT, absence de doublon sur les tours
  normaux), inchangés par ce correctif.
- `StatsServiceExchangeStatsTest` (les 5 autres cas du fichier,
  dette/weakCoinValue/non-applicabilité troc/classique) toujours verts
  sans modification.

Voir `CLAUDE.md` (section "Pièges déjà rencontrés") et
`docs/13-etape3-etat-et-feuille-de-route.md` (item 4bis) pour le résumé
condensé de ces deux décisions.

### 18/10/2026 — Les deux dernières décisions en attente de la campagne du 27/09/2026 tranchées

Demande utilisateur : préciser les deux sous-points de "Phase 0" encore
en suspens (pile N+1/N+2, monopole "tresforte" en carré) avant de passer
à la Phase 1 ("installation facile + icône"). Après rappel du contexte et
des chiffres mesurés le 27/09/2026 (voir l'entrée de ce jour plus haut),
l'utilisateur tranche les deux :

#### 1. Pile N+1 → N+2

Décision : grossir la pioche. Mesuré le 27/09/2026 : à N+1 (règle en
vigueur depuis le 06/09/2026), un carré qui ne peut plus rien promouvoir
(pioche cible épuisée) survenait dans 44 à 52 parties simulées sur 100 à
2 joueurs (32/40 à 4 joueurs) ; à N+2, ce taux tombe à 13/100 à 2
joueurs, au prix d'un peu moins de variété par carré. Un tel carré "sans
effet" n'est de toute façon plus un bug depuis le 10/10/2026 (voir
"Carrés fantômes" ci-dessus : persisté pour la conservation des cartes,
mais plus diffusé/animé côté joueur) - ce changement est donc un pur
ajustement de confort/rythme de jeu.

**Mise en œuvre** : `GameService.dealStartingHandsForLibreIfNeeded`,
une seule ligne changée - `nbModels = Math.min(nbPlayers + 2,
available.size())` (était `nbPlayers + 1`). Rappel (voir CLAUDE.md,
"Pioche/carré/promotion PARTAGÉE") : cette méthode, malgré son nom
historique, met en place la pioche des TROIS systèmes monétaires
suivis par smartphone (libre, dette, troc) - ce changement leur
bénéficie donc tous les trois à la fois, sans rien à dupliquer.

**Vérifications** :
- Nouveau test dédié
  (`GameServicePileConservationTest.testPileSizeSelectsNPlusTwoModelsPerLevel`) :
  catalogue volontairement généreux (10 modèles/niveau, jamais plafonné
  par `available.size()`) pour isoler la formule elle-même ; vérifie que
  chaque niveau sélectionne exactement (nbPlayers+2) modèles distincts
  (3 joueurs → 5 modèles), chacun avec ses 5 exemplaires intacts (sauf
  "faible", partiellement distribué par la mise en place - exclu de la
  vérification du COMPTE par modèle, mais pas du NOMBRE de modèles
  distincts, qui reste exact même partiellement vidé : chaque modèle
  sélectionné est inséré dans la pioche dès le départ avec un compteur à
  0, voir le commentaire de `pile.put(modelId, 0)`). Confirmé en échec
  AVANT ce correctif (4 modèles au lieu de 5, en revenant temporairement
  à `nbPlayers + 1` par un essai local) puis stable à 5 APRÈS.
- Revue des catalogues synthétiques (`smallCatalog`/`catalog`) de TOUS
  les autres fichiers de test existants qui appellent
  `dealStartingHandsForLibreIfNeeded` : soit assez larges pour ne jamais
  être affectés (`catalog(6)`, confortable même à N+2 pour 2-3 joueurs),
  soit déjà plafonnés par `available.size()` aussi bien à N+1 qu'à N+2
  (`GameServiceSquareEncashmentTest`/`GameServiceTrocReviewTest`,
  catalogues à 3 modèles/1 modèle pour 2 joueurs - 3 < N+1=3 n'est même
  pas vrai, c'est égal, donc déjà saturé des deux côtés) - aucun ne
  nécessitait de changement de valeur, seulement des commentaires
  rafraîchis pour rester honnêtes sur la règle réelle actuelle.
- `mvn clean package` complet : 57 tests `geco-server` + 28
  `geco-engine`, tous verts, aucune régression.

#### 2. Monopole "tresforte" en carré : comportement voulu, documenté

Décision : ne RIEN changer au comportement - un carré "tresforte" qui
boucle vers "faible" continue de déclencher une vraie révolution
(rotation des prix) et une carte gratuite à chaque occurrence, même si
le joueur concerné monopolise tout le stock du niveau "tresforte"
lui-même. Distinct du mécanisme des "carrés fantômes" (10/10/2026
ci-dessus) : celui-ci concerne un monopole du niveau CIBLE (le joueur
reçoit toujours le même modèle, carré non diffusé) - ici, c'est le
niveau D'ORIGINE ("tresforte") qui est monopolisé, la cible ("faible")
a toujours des cartes à offrir normalement, donc `nextPileExhausted`
reste faux et `isRevolution` se déclenche sans aucune restriction, à
chaque fois que ce joueur reconstitue un carré tresforte.

**Mise en œuvre** : aucun changement de code - uniquement un commentaire
ajouté dans `GameService.checkAndCashInSquares`, juste avant le calcul
d'`isRevolution`, documentant explicitement cette décision et sa date,
pour qu'elle ne soit pas "redécouverte" plus tard comme un bug à
corriger.

Voir `docs/13-etape3-etat-et-feuille-de-route.md`, point 3bis (désormais
marqué résolu), pour le résumé condensé des deux décisions.

### 18/10/2026 — Campagne de test 2/6/16 joueurs : panneau "Inviter" périmé après changement de partie

**Retour utilisateur, en lançant une nouvelle campagne de test** (3
parties de 12 tours/5 min à 2, 6 et 16 joueurs, chacune jouée en
libre+smartphone PUIS rejouée en dette+smartphone ET en troc+smartphone
en "reprenant" les mêmes joueurs, pour comparer les statistiques
côte-à-côte) : "je lance une partie dette+smartphone et je demande à
reprendre les joueurs de la partie en monnaie libre avec smartphone. Le
QRcode affiché indique la même url en monnaie libre avec smartphone et
en monnaie dette avec smartphone... sur les smartphones des joueurs,
l'affichage reste celui de la partie en monnaie libre avec smartphone
qu'on vient de terminer. Impossible de lancer la partie en monnaie dette
avec smartphone pour les joueurs." Capture d'écran du tableau de bord
animateur (gameId=197, partie dette en cours) + deux captures du
smartphone d'un joueur (toujours sur l'écran marchand de la partie libre
terminée, "Vous avez acheté/vendu Granite...") à l'appui.

**Cause trouvée** (lecture de `app.js`, `renderGameDetail()` et des
panneaux "Inviter"/"Historique des échanges") : ces deux panneaux ne se
réinitialisaient QUE si le réglage global "mode smartphone" passait à
désactivé (dans le `.then()` d'`Api.getSettings()`, appelé de façon
asynchrone à chaque affichage d'une partie) - jamais simplement parce
que la PARTIE CONSULTÉE elle-même avait changé. Scénario exact du
retour utilisateur : le panneau "Inviter" était resté OUVERT (affichant
l'URL/QR de la partie libre) ; après avoir créé la partie dette en
reprenant les mêmes joueurs (voir "Remonté par un utilisateur :
reprendre les joueurs d'une partie existante", `app.js` ~ligne 6415) et
navigué automatiquement vers son tableau de bord
(`renderGameDetail(game.id)`, appelé par `btnNewGame.onclick` juste
après la création), le panneau "Inviter" n'étant JAMAIS masqué par ce
changement de partie, son contenu (l'ancien lien) restait affiché tel
quel. Pire : `renderInviteQr()` considère un panneau déjà VISIBLE comme
"ouvert, donc à fermer au prochain clic" (jamais "à rafraîchir") - un
seul clic sur "Inviter" fermait donc silencieusement ce panneau périmé
sans jamais afficher le bon lien (il aurait fallu cliquer deux fois,
une pour fermer, une pour rouvrir). Même défaut, même mécanisme, sur
`toggleTransactionsPanel()`/le panneau "Historique des échanges".
Résultat : les joueurs scannant ce QR obsolète atterrissaient toujours
sur l'ANCIENNE partie (libre, déjà terminée), jamais sur la nouvelle
(dette) - bloquant complètement la fonctionnalité "reprendre les
joueurs" dès qu'un panneau "Inviter" avait été laissé ouvert sur une
partie précédente, ce qui est précisément le cas d'usage central de
cette campagne de test (comparer les systèmes monétaires avec les mêmes
joueurs).

**Correctif** (`app.js`, `renderGameDetail()`) : les panneaux "Inviter"
et "Historique des échanges" sont désormais masqués et vidés
inconditionnellement dès que `gameId` (la partie consultée) change,
au même endroit que la remise à zéro déjà existante de
`state.turnEnded` - plus seulement quand le mode smartphone est
désactivé. Le prochain clic régénère alors forcément un contenu à jour
pour la partie réellement consultée.

**Vérifié** : reproduction Playwright du scénario exact (bootstrap
animateur, mode smartphone, partie libre créée + joueur "Jospeh" ajouté,
panneau "Inviter" ouvert et laissé ouvert comme le ferait un animateur
en conditions réelles, partie dette créée en reprenant "Jospeh",
navigation automatique vers cette nouvelle partie exactement comme le
fait `btnNewGame.onclick` en production) :
- AVANT correctif (`git stash` temporaire sur `app.js`, rebuild,
  nouveau serveur isolé) : panneau toujours visible après changement de
  partie (`false` attendu `true`), un clic sur "Inviter" l'a fermé sans
  jamais afficher d'URL (`undefined`).
- APRÈS correctif : panneau bien masqué après changement de partie, un
  seul clic affiche l'URL correcte de la NOUVELLE partie, distincte de
  celle de l'ancienne (`gameId=1` pour la libre, `gameId=2` pour la
  dette, deux liens différents).
- `mvn clean package` complet : 58 tests `geco-server` + 28
  `geco-engine`, tous verts (correctif purement côté client, aucun test
  Java concerné).

Voir CLAUDE.md, "Pièges déjà rencontrés", pour le résumé condensé. La
campagne de test 2/6/16 joueurs demandée par l'utilisateur (libre →
dette avec reprise des joueurs, puis libre → troc avec reprise des
joueurs, vérification de la fluidité des échanges en libre+smartphone,
réflexion sur un futur mécanisme d'échange aléatoire de cartes de même
valeur) reprend juste après ce correctif - voir l'entrée suivante pour
son déroulement et ses résultats.

### 18/10/2026 — Campagne de test 2/6/16 joueurs : 9 parties réelles, 6 bugs corrigés, 7 points ouverts

**Demande utilisateur**, en lançant sa propre campagne de test manuelle en
parallèle : 3 effectifs (2, 6, 16 joueurs), chacun joué en libre+smartphone
intégralement (12 tours, 5 min/tour) PUIS repris pour une partie
dette+smartphone et une partie troc+smartphone (même joueurs, via
"reprendre les joueurs d'une partie existante") ; vérifier le code (chemin,
indentation, variable, syntaxe), la cohérence des échanges/transferts de
valeur sur tous les écrans, la fluidité des échanges en libre+smartphone
(circonstances de blocage + solutions proposées), et réfléchir (sans
implémenter) à un mécanisme d'échange carte-contre-pioche. **Méthode à deux
agents** (déjà utilisée le 19/09/2026 pour le PDF "Retours - 20260919") :
un agent de contrôle mène la campagne et corrige ce qu'il trouve, un second
agent, indépendant, audite son travail sans voir son raisonnement.

#### Déroulement

9 parties jouées intégralement, deux fois (une passe `c1` avec un correctif
intermédiaire, une passe `c2` de confirmation sur le jar final), pilotées
en **HTTP réel** : chaque "téléphone" a sa propre IP de boucle locale
(`127.0.N.x`, pour que la limitation de débit se comporte comme sur un
vrai réseau), de vrais achats/ventes par QR (`/trade-offers` →
`/redeem`), de vrais échanges troc (`/redeem-swap`), de vraies demandes de
crédit en dette. L'animateur rejoue appel par appel le VRAI assistant de
fin de tour d'`app.js`. Vérité terrain tenue indépendamment (jetons, masse,
DU, prix, dette, inventaire de cartes, carrés) et comparée après **chaque**
échange, pas seulement en fin de partie. Captures d'écran Playwright aux
tours 1/6/12 (tableau de bord, deux téléphones, historique, rapports
finaux, écran "Comparer"), dans
`/tmp/.../scratchpad/{c1,c2}_n{2,6,16}/shots/` (chemin de session, non
permanent — voir le rapport de l'agent pour la liste complète si besoin
avant qu'il ne soit nettoyé).

Conservation des cartes vérifiée en fin de partie dans la base H2 : les 9
parties ont tous leurs modèles revenus à 5 exemplaires exacts, avec bien
N+2 modèles par niveau (4, 8 et 18 — cohérent avec la décision du
18/10/2026 ci-dessus). Masse monétaire finale = vérité terrain partout
(dette : 0 une fois tous les joueurs sortis, cohérent avec le moteur).

#### 6 bugs trouvés et corrigés (commits `ea66a73`, `b10d783`, `7a54bec`
puis `a19d471` qui le resserre après la seconde relecture, `966d9bb`,
`11c2965` — fusionnés par fast-forward dans la branche de travail, 93
tests verts, résumé condensé dans `CLAUDE.md` "Pièges déjà rencontrés") :

1. **WebSocket fermé → 500 sur une action déjà persistée** (`ea66a73`,
   `GecoServer.broadcast`). Un téléphone verrouillé/fermé/sans wifi dont
   la session n'était pas encore retirée de `mSessionGameIds` (`onClose`
   asynchrone côté Jetty) faisait remonter `ClosedChannelException`
   jusqu'à la route HTTP appelante — 500 alors que l'écriture avait déjà
   réussi. Observé en campagne réelle sur "Fin de tour", l'assistant
   (interrompu en plein milieu) et l'encaissement automatique des carrés
   après un achat (jamais exécuté, appelé après le broadcast fautif).
   Corrigé : chaque envoi isolé, erreur journalisée puis session retirée
   sans jamais remonter à l'appelant ni aux autres destinataires, +
   `ws.onError`. Reproduit déterministe : 10/40 réponses 500 avant, 0/40
   après.
2. **"Fin de tour" manuel ne fermait pas les échanges côté serveur**
   (`b10d783`, `GameService.isTradingAllowed`/`markTurnEndAnnounced`,
   route `announce-end`). Le clic manuel n'arrêtait que le chrono affiché
   chez l'animateur ; côté serveur, les téléphones gardaient
   `tradingAllowed=true` jusqu'à l'expiration naturelle (5 min plus
   tard), pendant que l'assistant de fin de tour posait des soldes
   ABSOLUS lus à son ouverture. Une vente conclue entre-temps était
   écrasée : mesuré, vendeur à 26 au lieu de 31, carte transférée
   gratuitement. Corrigé : `announce-end` (clic manuel ET expiration)
   enregistre la fin du tour en mémoire, bloque jusqu'au `TURN` suivant.
3. **"Reprendre les joueurs" inutilisable par QR en mode smartphone**
   (`7a54bec`) — un joueur repris tapant son prénom recevait "déjà pris"
   (l'animateur le pré-inscrit par `addPlayer` à la création, sans
   avatar/âge). Corrigé : rattachement du téléphone qui tape ce prénom
   si le joueur n'a encore ni avatar ni âge. **Seconde relecture
   indépendante (`a19d471`)** : cette version ne distinguait pas "jamais
   réclamé" de "jamais utilisé" — un joueur pré-inscrit jouant déjà via
   son lien personnel 🔗 (qui ne pose jamais d'avatar) restait réclamable
   EN PLEINE PARTIE par n'importe qui connaissant le lien d'invitation.
   Mesuré : prise de la place de "Yasmine" en pleine partie dette (HTTP
   201, même jeton d'accès), puis dépense de 9 de ses 10 jetons - un
   vrai risque, pas théorique. Resserré : rattachement seulement si
   `game.getTurnNumber() == 0` (avant "Démarrer la partie", aucun jeton
   ni carte encore en jeu). Limite acceptée : avant le démarrage,
   n'importe quel porteur du lien peut encore réclamer une place libre
   (sans enjeu à ce stade, visible par l'animateur).
4. **Quatre défauts d'affichage/statistiques** (`966d9bb`) : `quitEarly`
   vrai pour TOUS les joueurs d'une partie libre+smartphone terminée
   normalement (corrigé au même critère que `endOfGameQuitEvents`) ;
   ratio Galilée en "jetons ÷ 3" au numérateur contre des unités
   monétaires au dénominateur (0,67 au lieu de 1,0 en moyenne, corrigé
   pour la libre+smartphone) ; une partie troc étiquetée "Libre"/verte
   dans la comparaison (corrigé, label "Troc" + nom de partie, couleur
   ambre) ; carte "Reste à changer" affichant des valeurs négatives
   dénuées de sens en strict TRM (-278 mesuré, masquée dans ce mode).
5. **Échange troc affiché comme un achat gratuit** (`11c2965`,
   `player-view.js`) : "Vous avez acheté Granite... pour 0 jetons"
   devient "Vous avez échangé Granite contre Maïs avec Bruno6" (badge
   ⇄), la carte reçue apparaît enfin.

#### Audit indépendant : confirme la campagne, corrige 1 point sous-estimé, 1 point mal posé

Le second agent (audit) a rejoué ses propres scénarios HTTP (jamais
seulement ceux du premier), désassemblé Javalin pour vérifier `WsContext`,
remis les sources d'avant correctif pour confirmer que les 5 (puis 6)
nouveaux tests échouent pour la bonne raison, inspecté des captures
d'écran. Verdict global : **campagne menée sérieusement, conclusions
fiables**, à deux réserves près :

- **Le point de sécurité de `7a54bec` était sous-estimé**, pas juste "à
  confirmer" : voir le correctif `a19d471` ci-dessus, directement issu de
  cette seconde relecture — exactement le genre de défaut qu'une
  relecture par le même agent ne trouve généralement pas (même motif que
  le 18/09/2026 sur le troc).
- **Les captures de graphiques Chart.js sont parfois trompeuses** (prises
  en pleine animation — ex. `c2_n6/shots/rapport-6j-libre.png` montre des
  courbes arrêtées vers "Tour 2,5" et un ratio Galilée apparent ≈2) : les
  DONNÉES sous-jacentes sont justes (revérifiées séparément), seule la
  capture au mauvais instant est trompeuse. À garder en tête pour toute
  capture automatisée future d'un graphique animé : attendre la fin de
  l'animation avant `page.screenshot()`.

#### 7 points trouvés mais NON corrigés (décision utilisateur nécessaire)

**(a) Dette+smartphone, "Ne peut pas payer" : cartes saisies restent sur
le téléphone.** Mesuré : 63/65 saisies (passe `c2`) laissent les cartes
chez le joueur alors que la banque les compte dans ses gains
(`seizedValues`) — incohérence physique/comptable. Nécessite de décider
quels modèles la banque prend réellement et s'ils retournent à la pioche
partagée.

**(b) Dette+smartphone : un "Annuler" sans rapport efface l'effet
monétaire de TOUS les achats de cartes depuis le début de la partie — et
la décision du 17/10/2026 qui encadre ce point reposait sur une
description inexacte.** C'est le point le plus important remonté par
cette campagne.

Reproduit indépendamment par l'agent d'audit, à partir de zéro, 3 joueurs :
2 crédits + 2 achats réels par QR → Ada=1, Bob=13, Cyd=6 ; un crédit sans
rapport accordé à Cyd puis un seul "Annuler" (`POST /undo`) → **Ada=10,
Bob=10, Cyd=0**. Les cartes achetées restent, elles, acquises (Ada garde
ses 6 cartes) — seuls les SOLDES sont faux. La masse monétaire globale
reste juste (20) : l'écart est purement individuel.

Mécanisme : `Game.recomputeAll()` remet `jetonWeak` à 0 en dette
(correctif du 17/10/2026) puis ne rejoue QUE les `Event` — les achats sont
des `Transaction` (modifient `jetonWeak` directement,
`GameService` ≈l.1124), jamais rejouées. `jetonWeak` est l'UNIQUE source du
solde affiché en dette+smartphone (`computeTradeBalance`).

Deux correctifs à cette analyse par rapport au rapport initial de l'agent
de contrôle, apportés par l'agent d'audit :

- **La libre est touchée aussi**, pas seulement la dette : un achat fait
  après les points de contrôle (`W`, `WEALTH_CHECKPOINT`) de fin de tour
  précédent est effacé de la même façon par un "Annuler" sans rapport
  (mesuré : Ada 4→7, Bob 10→7). La différence n'est pas "libre jamais
  touchée" mais l'ÉTENDUE de la perte : en libre, seulement les achats
  depuis le dernier `W` du joueur (le prochain rejeu les "rattrape") ; en
  dette, qui n'a AUCUN point de contrôle absolu équivalent en cours de
  partie, c'est TOUTE la partie depuis le début.
- **Ce n'est pas une régression pure introduite le 17/10/2026** : avant
  cette date, "Annuler" en dette cassait déjà les soldes, mais
  différemment (chaque rejeu ré-ajoutait les crédits, +10 par annulation
  — le bug "Annuler" original documenté dans `CLAUDE.md`). Le correctif du
  17/10 a échangé un symptôme (inflation des crédits) contre un autre
  (effacement des achats) — il n'a pas introduit un problème là où tout
  fonctionnait.
- **La décision utilisateur du 17/10/2026 ("les transactions validées
  restent validées") a été prise sur la base d'une description
  imprécise** : la question posée à l'époque parlait de remettre les
  CARTES à un état antérieur. Or les cartes ne bougent jamais lors d'un
  "Annuler" — ce sont les JETONS (le paiement) qui reviennent en arrière,
  et en dette, sur TOUTE la partie, pas seulement l'achat concerné. La
  réponse de l'utilisateur, prise à la lettre, contredit donc le
  comportement réel du système.

**Recommandation de l'agent d'audit, retenue ici** : ne pas documenter ce
point tel quel comme "décision déjà actée" — reposer la question à
l'utilisateur avec la description EXACTE : *"En dette, un Annuler, une
suppression ou une édition annule l'effet monétaire de TOUS les achats
depuis le début de la partie, les cartes restant acquises ; en libre,
seulement ceux du tour en cours (depuis le dernier point de contrôle)."*
Aucun correctif trivial et sûr n'existe (une refonte du rejeu a déjà été
explicitement écartée le 17/10/2026) — piste la plus simple si une
correction est souhaitée : après le rejeu, ré-ajouter le delta net des
`Transaction` postérieures au dernier `DEATH`/`QUIT` du joueur (dette) ou
à son dernier `W` (libre) — exact sauf en cas de saisie plafonnée à 0. Le
correctif complet nécessiterait de rejouer `Event` ET `Transaction` dans
leur ordre chronologique réel, la refonte déjà écartée.

**(c) Libre, morts : le DU annoncé par l'assistant diffère du DU
réellement reçu.** L'assistant affiche, lors d'une renaissance, le DU
calculé AVANT les morts du tour (ex. 662 jetons) ; le nouveau-né et tous
les survivants reçoivent en réalité le DU recalculé APRÈS (ex. 468
jetons). Écarts mesurés de -30% à +20%. Question de règle à trancher :
quel DU annoncer (avant ou après les morts) ?

**(d) Libre, statistiques : "richesse à la mort" utilise le DU du
nouveau-né au lieu du solde réel du mourant.** Le champ `weakCoins` de
l'événement `DEATH` (qui sert à afficher la richesse du joueur qui VIENT DE
MOURIR dans les statistiques) contiendrait en réalité le DU reçu par SA
renaissance, pas son solde au moment de mourir — biaiserait Gini/médiane et
la comparaison dette/libre. Piste proposée (par l'audit, non vérifiée plus
avant) : reconstruire le solde à partir du dernier point de contrôle +
transactions.

**(e) La courbe "unités monétaires" (valeur absolue) serait en réalité
"jetons ÷ 3"**, formule héritée telle quelle de l'application Swing
d'origine — à vérifier si c'est le comportement voulu (conversion
historique assumée) ou un oubli de conversion.

**(f) Fluidité des échanges — voir le détail chiffré et les pistes dans
`docs/14-reflexion-echange-pioche.md`** (nouveau document, réflexion sur un
mécanisme d'échange carte-contre-pioche, PAS implémenté, à valider avant
toute suite). Résumé des mesures (passe `c2`, instantané en début de
tour) :

| | 2 joueurs | 6 joueurs | 16 joueurs |
|---|---|---|---|
| Libre : aucun échange possible | 0% | 0% | 0% |
| Libre : aucun échange ne rapproche d'un carré | 58% | 6% | 0% |
| Dette : ne peut rien acheter | 22% | 7% | 14% |
| Troc : aucun échange valide | 41% | 77% | 79% |

Circonstances observées : à peu de joueurs, les modèles manquants sont
dans la pioche (inaccessible hors carré/mort) ; les prix de niveaux
supérieurs deviennent rapidement hors de portée du DU courant (une carte
"tresforte" coûte 3,2 DU, un joueur moyen détient ~1,16 DU sur 12 tours —
une partie de ≤4 tours peut même geler la libre dès le tour 1) ; effet
"boule de neige" des carrés (un joueur a fini avec 116/160 cartes à 6
joueurs, dette) menant à des renaissances à main INCOMPLÈTE voire À ZÉRO
carte (seul écart de conservation relevé dans toute la campagne, dynamique
de jeu plutôt que bug) ; le troc, bloqué par sa règle de réciprocité
(chacun doit déjà détenir le modèle qu'il va recevoir), jusqu'à 12 tours
sans échange valide pour un joueur, zéro carré sur toute la partie à 16
joueurs.

**(g) Robustesse au lancement : `plugins/` lu depuis le répertoire
courant.** Un jar lancé depuis ailleurs que la racine du dépôt (contraire à
ce que fait toujours `run.sh`) laisse le choix du système monétaire VIDE,
sans aucun message d'erreur expliquant pourquoi.

#### Vérifications globales

`mvn clean package` : 93 tests (65 `geco-server` + 28 `geco-engine`), tous
verts, aucune régression. Script i18n de `CLAUDE.md` relancé après la
fusion : aucune clé manquante, `fr.po`/`en.po` identiques. Les 6 commits
ont été fusionnés par fast-forward (aucun conflit, chaîne linéaire déjà
construite par l'agent d'audit par-dessus les 5 commits du premier agent)
dans la branche de travail du dépôt principal.

Note mineure relevée par l'audit, sans action nécessaire : les entrées du
17/10/2026 dans `CLAUDE.md` et plus haut dans ce document mentionnent "244
tests" à l'époque — la suite en compte aujourd'hui 93. Écart non
investigué (hors périmètre de cette campagne) ; les entrées historiques ne
sont jamais réécrites (convention du projet), seule la source de vérité
EST le `mvn clean package` réel à chaque instant.

### "Échange avec la pioche" implémenté et validé (18-19/10/2026)

Suite directe de la réflexion ouverte le 18/10/2026 ci-dessus
(`docs/14-reflexion-echange-pioche.md`) : l'utilisateur valide
l'implémentation ("OK pour moi. Tu peux ajouter le bouton... Ok pour les
cartes 'tresfortes' à raison de 1 par tour") et demande une campagne de
validation complète à deux agents (contrôle + audit), sur le même modèle
que celle du 18/10/2026.

**Backend** (commit `be12a77`) : nouvelle entité JPA `PileExchangeEvent`
(troisième journal append-only, aux côtés de `Transaction`/
`CardSquareEvent`), enregistrée dans les 3 `persistence.xml` du dépôt.
`GameService.computePlayerCardInventory` rejoue désormais ce journal en
plus des deux autres. `exchangeWithPile`/`exchangeWithPileUnlocked` :
verrouillage par partie (`withGameLock`) couvrant toute la séquence
contrôle+décision+écriture, résolution du niveau exclusivement côté
serveur (`findLevelOfCard`, jamais une valeur transportée par le client -
`Dtos.PileExchangeRequest` ne porte d'ailleurs aucun champ `level`), tirage
`pickRandomAvailableExcluding` appelé AVANT toute mutation (un refus ne
modifie jamais rien), limite "1 fois par tour" dérivée d'un `COUNT` sur le
journal lui-même pour le tour en cours (jamais un drapeau en mémoire
séparé - cohérent avec la mise en garde déjà documentée le 11/10/2026 sur
les TOCTOU d'état en mémoire non couvert par `withGameLock`). Jeton de
joueur vérifié dans la route HTTP (`POST /api/games/{id}/pile-exchange`),
jamais dans `GameService` - même convention que `recordTransaction`/
`recordCardSwap`. Frontend : bouton "🔄 Échanger avec la pioche" ajouté
SOUS le flux vente/échange existant de la modale carte (`player-view.js`/
`.html`, jamais à sa place - un appel serveur direct, pas une offre
scannée), section dédiée du panneau animateur "Historique des échanges"
(`app.js`), ~7 nouvelles clés i18n fr/en.

**Vérification manuelle immédiate** (serveur réellement démarré, vraie
partie libre+smartphone, Playwright headless réel) : deux bugs front
trouvés et corrigés avant même la campagne à deux agents - un message de
refus qui s'effaçait immédiatement (`refreshPileExchangeButton()`
réinitialisait inconditionnellement la zone d'erreur, y compris juste
après que le bloc `catch` l'ait posée) et une mauvaise clé lue dans le
corps JSON d'erreur du serveur (`error`, jamais `message` - les
gestionnaires d'exception globaux de `GecoServer.java` utilisent
systématiquement `error`).

**Campagne à deux agents** (worktrees isolés, run_in_background) :

- *Agent de contrôle* : build réel (`mvn clean package`, 95 tests, 0
  échec), `node --check`, script i18n (650 clés, aucune manquante),
  relecture critique du diff `be12a77` (rien à signaler), PUIS 9 parties
  HTTP réelles complètes (2/6/16 joueurs × libre/dette/troc, 12 tours
  chacune, joueurs repris d'un système à l'autre comme la campagne du
  18/10/2026), pilotées par un script Node tenant une vérité terrain
  indépendante (inventaire par delta depuis les réponses serveur, carrés
  réconciliés via le vrai journal `GET /squares`, jamais une adoption
  aveugle de l'état serveur - un défaut de sa première version, corrigé
  avant la mesure définitive). Résultat : **355 échanges-pioche réussis,
  180 refusés proprement (aucun effet de bord), 4 carrés, 129 ventes, 28
  échanges troc, 24 crédits, 9 morts/renaissances, 0 écart** entre la
  vérité terrain et l'état réel de l'application, à chaque opération
  individuelle, sur les 9 parties. Aucun bug applicatif, aucun correctif
  nécessaire. Quatre défauts identifiés, tous dans le harnais de test de
  l'agent lui-même (jamais dans l'application) : faux positifs de
  détection de carré (corrigés avant mesure), un frein anti-force-brute
  429 pré-existant déclenché par son script mono-IP (corrigé par throttle
  côté script), une route de raccourci `POST /transactions` utilisée pour
  simuler des ventes qui n'appelle jamais `checkAndCashInSquares`
  (contrairement au vrai flux `/trade-offers/.../redeem` que
  `player-view.js` utilise réellement - confirmé par lecture directe de
  `GecoServer.java`, sans impact sur un vrai joueur), et un assistant natif
  "Sortie de tous les joueurs" (`<dialog>.showModal()`) resté affiché avec
  les données périmées de la première partie chargée par chaque script de
  capture, polluant 15 captures animateur (supprimées, remplacées par 3
  captures obtenues via une partie dédiée courte n'atteignant jamais son
  dernier tour).

  Mission interrompue deux fois par des contraintes système (forçage d'un
  handback puis un 429 de limite de session applicative) pendant cette
  campagne - reprise à chaque fois via `SendMessage` sur le même agent
  (jamais un nouvel agent, qui aurait perdu tout le contexte déjà
  accumulé) : la campagne s'est en réalité terminée d'elle-même en tâche
  de fond entre deux reprises, avec son résultat complet déjà disponible
  au moment de la seconde reprise - leçon pour une prochaine fois : vérifier
  l'état réel du travail en tâche de fond (fichiers produits, logs) avant
  de redémarrer un travail qu'on croit inachevé, pour éviter un second
  agent redondant sur le même worktree (voir plus bas - exactement ce qui
  a été évité de justesse ici).

- *Agent d'audit indépendant*, worktree séparé, **jamais une confirmation
  de façade** : refait le build/tests/i18n depuis zéro (mêmes chiffres),
  relecture de code critique indépendante (verrouillage `withGameLock`
  bout en bout confirmé par lecture ET par un test dédié, niveau jamais
  déclaré par le client confirmé, `StatsService` confirmé n'incluant
  jamais `PileExchangeEvent`). Point le plus probant de l'audit : **un
  test de concurrence HTTP réelle dédié**, jamais fait par le premier agent
  (méthodologie séquentielle) - 30 paires de requêtes `POST
  /pile-exchange` VRAIMENT simultanées (même `Promise.all`, même
  joueur/tour) contre un serveur réellement démarré : sur 18 paires
  concluantes (12 non concluantes à cause du même frein 429 partagé), **0
  cas de double succès** - le perdant reçoit soit le refus "déjà échangé",
  soit "vous ne possédez pas cette carte" (le gagnant a déjà rendu la
  carte avant que le perdant ne relise l'inventaire), preuve que le verrou
  sérialise correctement TOUTE la section critique, jamais un état à
  moitié appliqué - exactement le type de preuve qu'une campagne
  séquentielle ne peut pas produire par construction (cite explicitement
  le bug de duplication troc du 27/09/2026 comme précédent trouvé par
  cette même méthode). Rejoue 4 scénarios HTTP indépendants (catalogue réel
  à pioche réduite, carré déclenché par un VRAI achat `/trade-offers`+
  `/redeem` suivi d'un échange pioche immédiat, reprise dette→troc).

  **Un vrai bug trouvé et corrigé** (commit `8b63edd`, cherry-pické dans
  le dépôt principal sous `699b7ac`) : `.btn-secondary` (classe du bouton
  pioche) n'avait aucune règle CSS `:disabled`, contrairement à
  `.btn-primary` - le bouton restait visuellement identique à son état
  actif une fois désactivé (clic déjà bloqué côté serveur ET JS, mais
  aucune indication visuelle). Trouvé en relisant le CSS, confirmé en
  ouvrant RÉELLEMENT les 3 captures du premier agent censées montrer des
  états "actif"/"déjà utilisé"/"grisé" - visuellement indiscernables
  (checksums MD5 différents, donc pas des doublons de fichier - juste le
  même rendu), y compris celle nommée "grisée". Corrigé par
  `.btn-secondary:disabled { opacity: 0.6; cursor: default; }`, identique
  à `.btn-primary:disabled`, sans effet de bord possible (aucun autre
  bouton `.btn-secondary` n'est jamais désactivé dynamiquement ailleurs).
  95/95 tests toujours verts. Second défaut trouvé (pas un bug
  applicatif) : deux captures du premier agent censées montrer
  l'historique/les stats du joueur étaient en réalité des doublons bit
  pour bit de la même modale restée bloquée - documenté, non corrigé.

  Point ouvert signalé, non corrigé (décision utilisateur nécessaire,
  jamais tranchée unilatéralement) : aucune route de trade de ce dépôt
  (vente/achat, troc, pioche) ne contrôle `Player.prisonUntilTurn` côté
  serveur - la prison n'est qu'une UI bloquante côté client, déjà vrai
  avant cette fonctionnalité pour les deux routes existantes. Pas une
  régression, une lacune préexistante jamais documentée comme un choix
  délibéré.

**Leçon de coordination multi-agents** (à retenir pour une prochaine
campagne de cette ampleur) : un agent de continuation a été lancé par
erreur en double sur le MÊME worktree qu'un agent déjà en cours (croyant
le premier durablement bloqué après son interruption), créant un risque
réel de collision d'écriture sur les mêmes fichiers (`campaign-report/
RAPPORT.md`, le dossier `screenshots/` - une baisse du nombre de fichiers
observée en temps réel par le second agent, d'abord prise pour une
anomalie, s'est révélée être l'autre agent en train de réorganiser le même
dossier au même moment). Détecté à temps et corrigé en arrêtant
immédiatement le second agent sans qu'il ne modifie plus rien, laissant le
premier finaliser seul - mais le bon réflexe aurait été de vérifier l'état
du worktree (processus actifs, dernière modification des fichiers) avant
de relancer quoi que ce soit dessus, plutôt que de supposer l'agent
précédent inactif simplement parce qu'il avait été interrompu une fois.

**Fusion** : correctif CSS de l'agent d'audit cherry-pické proprement
(aucun conflit) dans la branche de travail du dépôt principal ; le
commit backend de l'agent de contrôle n'a jamais existé (aucun bug
applicatif trouvé, aucun commit produit par cet agent). `mvn clean
package` réel après fusion : toujours vert, 95 tests. Rapports complets
des deux agents (RAPPORT.md, AUDIT.md, scripts HTTP rejouables, captures
d'écran) conservés hors dépôt (livrables de session, pas versionnés).

### Remboursement de crédit dette+smartphone bloqué par la masse monétaire globale (20/10/2026)

L'utilisateur joue une vraie partie dette+smartphone et remonte un PDF de
retours ("Retours - 20261020") avec une capture d'écran précise : à
Tour 5/8, un crédit visiblement accordé (masse monétaire = 3) mais
"Montant global des crédits + intérêts" affiché à 0, et le bilan des
joueurs endettés de l'assistant de fin de tour vide ("Aucun autre joueur
endetté ce tour-ci"). Interprétation initiale de l'utilisateur :
"l'assistant semble ne pas savoir qui a contracté le crédit par le
smartphone".

**Investigation** : une série de reproductions directes via l'API HTTP
(création de partie, crédit demandé+approuvé, avance de tours via
événements "T") montre que `curDebt`/`curInterest`/`totalCreditsOutstanding`
restent corrects à chaque étape, y compris sur plusieurs tours consécutifs
- contredisant l'hypothèse initiale. Une reproduction FIDÈLE via Playwright
(vrais clics "Fin de tour", vrai parcours de l'assistant) confirme que le
joueur APPARAÎT bien à chaque tour dans le bilan, avec "Rembourse
l'intérêt" visible - mais **"Rembourse le crédit" (remboursement complet)
n'apparaît JAMAIS**. Cause trouvée en lisant `renderIndebtedRow`
(`app.js`) : `canPayCredit = (curDebt+curInterest) <= game.moneyMass` -
or `NEW_CREDIT` n'ajoute que le PRINCIPAL à `moneyMass` (jamais
l'intérêt), donc pour le cas le plus simple (un seul crédit en cours),
`moneyMass` (= principal) est TOUJOURS strictement inférieure à
principal+intérêt, quel que soit le solde RÉEL du joueur sur son
téléphone (`Player.jetonWeak`) - `game.moneyMass` est le repère pertinent
pour la dette CLASSIQUE (pot commun physique), pas pour la dette
SMARTPHONE (solde individuel). Le même défaut existait dans le formulaire
manuel "+" (validation ET pré-remplissage). Confirme le scénario complet
: le journal d'événements du PDF montre bien une "Banqueroute — Max" -
le joueur avait probablement de quoi rembourser après quelques ventes,
mais le bouton ne s'est jamais affiché, forçant l'animateur vers "Ne peut
pas payer".

**Corrigé** (commit `ea7c0d3`) : les trois endroits utilisent désormais
`Player.jetonWeak` pour un joueur smartphone (`hasStartingAllocation`),
`game.moneyMass` inchangé pour la dette classique. Vérifié par un
round-trip HTTP+Playwright complet : un joueur gagne de l'argent via une
vraie vente, le bouton apparaît dès que son solde réel suffit, le clic
rembourse intégralement (dette→0, solde et masse débités exactement du
montant dû).

**Trois autres points du même PDF traités dans le même commit** :
montant de crédit fixe 3/intérêt 1 (déjà correct, confirmé) ; blocage
SERVEUR d'une redemande de crédit par smartphone pour un joueur déjà
endetté (`POST /credit-requests`, la voie manuelle de l'animateur reste
libre) ; toast "Crédit accordé"/"Crédit refusé" (3s) + redirection vers
l'écran Cartes (nouveau handler WebSocket côté joueur).

**Demande séparée de l'utilisateur, même commit** : vérification SERVEUR
de `Player.prisonUntilTurn` sur les trois routes d'échange smartphone
(nouvelle méthode `GameService.isPlayerInPrison`) - jusqu'ici seule l'UI
bloquait visuellement un joueur en prison, lacune préexistante signalée
par l'agent d'audit de la campagne pile-exchange de la veille (pas une
régression).

**Campagne de validation à deux agents** (3 parties dette+smartphone
complètes, 2/8/17 joueurs, 12 tours chacune, vérité terrain HTTP
indépendante) : l'agent de contrôle mesure 0 écart sur 53 demandes de
crédit/39 ventes/164 échanges pioche/3 prisons-morts-abandons-
banqueroutes/12 contournements de prison tentés (tous refusés), et trouve
lui-même un bug réel pendant sa campagne - `ReferenceError:
getPlayerStatusBadge is not defined`, systématique à l'étape "Nouveaux
crédits" de l'assistant (fonction définie comme closure dans
`renderGameDetail()` mais appelée depuis `openEndOfTurnWizard()`, hors de
portée, avalée par un `try/catch` qui cassait au passage le filtre
d'exclusion des joueurs venant de passer en prison/banqueroute/décès) -
corrigé, commit `0535960`.

L'agent d'audit indépendant, lui, **ne confirme PAS la conclusion "0
écart"** : il trouve deux bugs réels supplémentaires, non détectés par la
campagne du premier agent, tous deux spécifiques aux demandes de crédit
smartphone (commit `a66ca52`) :
1. Un faux toast "Crédit refusé" à CHAQUE soumission d'une demande par le
   joueur lui-même - le nouveau handler WebSocket ajouté par `ea7c0d3`
   recevait aussi la diffusion faite à la CRÉATION de la demande
   (status="pending", destinée au tableau de bord animateur) et la
   traitait comme un refus (seul "approved" était testé). Corrigé en ne
   réagissant qu'à "approved"/"declined" explicitement.
2. Un crédit DOUBLE possible par double-tap/relance réseau : la règle
   "déjà endetté" ajoutée par `ea7c0d3` ne vérifie que `curDebt > 0`, qui
   ne redevient vrai qu'APRÈS approbation - rien n'empêchait deux
   demandes "pending" simultanées pour le même joueur. Reproduit en HTTP
   réel avec une vraie concurrence (`Promise.all`) : les deux requêtes
   réussissaient, et après approbation des deux, `curDebt` doublait (6 au
   lieu de 3) - exactement la même CLASSE de bug TOCTOU déjà documentée
   pour `CreditRequestService` le 11/10/2026 ("Motif récurrent à
   surveiller"). Corrigé par une réservation atomique par joueur
   (`createIfNoPending`, `ConcurrentHashMap.compute`, même principe que
   `tryClaim()` déjà en place) ; nouveau test de concurrence réelle à 30
   threads (`CreditRequestServiceTest`), vérifié qu'il détecte bien la
   régression en réintroduisant temporairement l'ancien code.

Avis motivé des deux agents sur "un joueur en prison peut toujours
demander un crédit par smartphone" : pas un bug - l'événement PRISON
remet déjà `curDebt`/`curInterest` à zéro (même mécanisme que BANKRUPT),
donc la règle "pas de redemande si déjà endetté" ne s'applique
objectivement pas à lui ; documenté comme point explicitement tranché.

**Fusion** : les trois commits (`ea7c0d3`, `0535960`, `a66ca52`)
cherry-pickés proprement (aucun conflit) dans la branche de travail du
dépôt principal. `mvn clean package` réel après fusion : vert, 101 tests
(96 + 5 nouveaux pour `CreditRequestServiceTest`). Rapports complets des
deux agents et captures d'écran conservés hors dépôt (livrables de
session, pas versionnés).

## 10 points du PDF "Retours - 20261024" (25/10/2026)

Après une vraie partie dette+smartphone (5 joueurs) suivie d'une reprise des
mêmes joueurs en libre+smartphone, l'utilisateur a envoyé un PDF de retours
de 10 pages + un log serveur brut (`20261024.txt`, principalement des
lignes de diagnostic `[DIAG achat]`/`[ERREUR 400] Solde insuffisant` déjà
cohérentes avec le comportement attendu, non actionnables en elles-mêmes).

**Méthode** : un premier agent (worktree isolé) a implémenté les 10 points
en 3 commits (`6b2d7a6`, `d70d5cb`, `c71a74c`), avec build/tests/i18n
vérifiés à chaque étape et des tests HTTP réels pour les points les plus
critiques (saisie/banqueroute/prison). Un deuxième agent ("contrôle") a
ensuite joué 3 parties dette+smartphone complètes (2/6/16 joueurs, 12
tours) avec une vérité terrain Python indépendante (réimplémentation de la
formule de cible et de l'algorithme de saisie), déclenchant délibérément 9
scénarios "ne peut pas payer" (3 par issue) pour garantir une couverture
complète sans dépendre du hasard des cartes distribuées - 90 vérifications,
0 écart trouvé. Un troisième agent ("audit"), n'ayant vu ni le raisonnement
ni les captures du second sans les revérifier lui-même, a mené sa propre
relecture de code + ses propres tests de concurrence réelle + sa propre
vérification visuelle Playwright du "Stop !" + l'ouverture et la comparaison
par checksum de CHAQUE capture laissée par l'agent de contrôle - c'est cette
dernière étape qui a révélé que deux captures "Prison" du second agent
étaient en réalité identiques (overlay bloquant resté ouvert, jamais la
bonne vue capturée), et c'est le test de concurrence qui a révélé le seul
vrai bug applicatif de ce chantier (voir ci-dessous) - exactement le type de
défaut qu'une relecture par le même agent n'aurait probablement pas
détecté, comme les précédents de ce projet (18/09/2026, 19/10/2026,
20/10/2026).

**Seul bug réel trouvé** : la route d'enregistrement d'un événement C/B/P
(`POST /events`) appelait `GameService.recordEvent` puis
`GameService.resolveCannotPaySeizure` sous DEUX acquisitions séparées de
`withGameLock`, laissant une fenêtre entre les deux où, pour PRISON,
`Player.prisonUntilTurn` était déjà posé mais les cartes du joueur pas
encore matériellement retirées de son inventaire - la vérification serveur
de la prison côté vendeur (20/10/2026) ne jouant qu'à la CRÉATION d'une
offre de vente, jamais à sa rédemption, l'achat d'une carte via une offre
créée AVANT la mise en prison pouvait en théorie aboutir pendant cette
fenêtre. Jamais observé en usage réel (fenêtre trop étroite en séquentiel)
- un vrai trou de conception, détecté uniquement grâce à un test de
concurrence réelle dédié (24 appels simultanés). Corrigé par fusion des deux
étapes sous un seul verrou (`GameService.recordEventAndResolveCannotPaySeizure`,
commit `015bea2`, cherry-pické proprement dans la branche principale).

**Fusion** : `015bea2` cherry-pické sans conflit. `mvn clean package`/`mvn
test` réels après fusion : vert, 108 tests. Script i18n : aucune clé
manquante. Rapports complets des trois agents et captures d'écran conservés
hors dépôt (livrables de session, pas versionnés) - voir `CLAUDE.md` pour le
détail point par point des 10 corrections.

## 31/12/2026-01/01/2027 - Assistant de démarrage (onboarding wizard) et
## pipeline de release multi-architecture (PR #1 et branche
## packaging/multi-arch-targets)

**Assistant de démarrage** (`openOnboardingWizard()` dans `app.js`, lancé
automatiquement à la première connexion - `ONBOARDING_DONE_KEY` dans
`localStorage` -, relançable à tout moment via `#btnRelaunchOnboarding` sur
l'écran "Nouvelle partie") : 4 étapes enchaînées dans la même `<dialog>`
(`openDialog()` rappelé depuis l'`onSubmit` de l'étape précédente, comme
`openPlayerQuitDialog` - voir l'entrée du 11/10/2026 sur `dlgOpenSeq`) :

1. Mode de jeu (classique/smartphone) - applique directement le réglage
   global (`AppSettings.gameMode`, ADMIN) ou la préférence personnelle de
   l'animateur (non-ADMIN).
2. Son (mute + volume) - même champs que l'écran Paramètres.
3. Type de monnaie (dette/libre/troc) - reprend EXACTEMENT les mêmes
   boutons `.money-choice` et le même tableau `mNewGamePlugins` que l'écran
   "Nouvelle partie" réel, dans un conteneur scopé (`#wizMoneyChoice`,
   jamais `wireMoneyChoiceClicks()` qui re-sélectionnerait tous les
   `.money-choice` du document y compris ceux déjà existants en arrière-
   plan).
4. Joueurs - nouveaux joueurs OU reprise des joueurs d'une partie
   existante (remonté par l'utilisateur le 31/12/2026 : "si les joueurs
   avaient fait une partie en monnaie dette, ils peuvent tout à fait venir
   tenter de faire à présent une partie en monnaie libre ou en troc [...]
   l'assistant doit leur proposer de pouvoir choisir une nouvelle partie en
   reprenant les mêmes joueurs"). Réutilise tel quel le mécanisme "Reprendre
   d'une partie existante" du 29/08/2026 (`#fPlayerSourceReuse`/
   `#fReuseGameSelect`/`#fReusePlayersList`, déjà lus par
   `btnNewGame.onclick`) : cette étape se contente d'appliquer le choix fait
   ici sur ces mêmes champs réels, jamais de dupliquer la logique de
   soumission.

**Pipeline de release multi-architecture** (`.github/workflows/
release.yml`, branche `packaging/multi-arch-targets`) : remonté par
l'utilisateur (01/01/2027), liste précise de paquets à couvrir - macOS
Apple Silicon/Intel séparés ; Linux x86_64/ARM64 en Debian/RPM/AppImage/
Flatpak/Tarball/Arch ; RISC-V 64 ; FreeBSD. Vérification de faisabilité
réelle AVANT implémentation (pas une relecture de surface) : GitHub n'a
aucun runner RISC-V ni FreeBSD hébergé, et jpackage ne supporte de toute
façon pas FreeBSD comme plateforme cible - présenté à l'utilisateur, qui a
choisi "faire le reste d'abord" (ces deux restent documentés comme non
couverts, pas abandonnés silencieusement).

Ajouté : job macOS scindé en deux (`macos-14`/Apple Silicon,
`macos-13`/Intel, plutôt que l'ambigu `macos-latest`) ; job Linux étendu à
`ubuntu-24.04-arm` (ARM64 natif, gratuit depuis 2025, jamais d'émulation
QEMU) avec les mêmes formats que x86_64 ; tarball Linux x86_64/ARM64
(réutilise l'app-image déjà construite pour l'AppImage) ; Flatpak ARM64 ;
paquet Arch Linux x86_64/ARM64 (nouveau, jpackage ne sachant produire ni
`.pkg.tar.zst` ni aucun équivalent pacman - PKGBUILD minimal écrit à la
main qui se contente de copier une app-image, jamais de compilation dans
le PKGBUILD lui-même).

**Deux vrais problèmes trouvés au premier run réel** (jamais détectables
sans déclencher le pipeline pour de vrai - le bac à sable de développement
local n'a pas d'accès réseau sortant depuis un conteneur Docker, ni de
runner ARM64 natif) :
- `arch-linux` (ARM64, image communautaire `menci/archlinuxarm:base` -
  Arch Linux lui-même n'existe QUE pour x86_64, il a fallu utiliser Arch
  Linux ARM, un projet FRÈRE mais DISTINCT) échouait avec "restricting
  filesystem access failed because the Landlock ruleset could not be
  applied" / "switching to sandbox user 'alpm' failed" - le sandboxing des
  téléchargements de pacman (Landlock + utilisateur non privilégié, pacman
  7+) est bloqué par le profil seccomp par défaut de Docker. Corrigé par
  `options: --privileged` sur ce job (même besoin que le job flatpak).
- `flatpak` (ARM64) échouait dès le `docker pull` de l'image
  (`bilelmoussaoui/flatpak-github-actions`, utilisée par l'action composite
  officielle flatpak-builder) : "no matching manifest for linux/arm64/v8" -
  cette image n'existe qu'en amd64, aucune variante ARM64 publiée.
  Impossible à corriger en changeant juste l'image (aucune équivalente
  n'existe) : scindé en job `flatpak` (x86_64, conteneur + action
  composite, inchangé) et nouveau job `flatpak-arm64` (runner ARM64 natif,
  SANS conteneur - `flatpak`/`flatpak-builder` installés via apt, runtime/
  SDK freedesktop + extension JDK 21 récupérés depuis Flathub pour cette
  architecture, `flatpak-builder`+`build-bundle` appelés directement en
  ligne de commande, reproduisant ce que fait l'action composite).

**Trois bugs réels remontés par l'utilisateur sur l'assistant et le
Flatpak, un seul reproduit et corrigé avec certitude** :
- Assistant, étape 2/4 (son) : "le réglage et le test du son ne
  fonctionne pas" - `playWhistle()` (bouton "Tester") lit
  `mAppSettings.soundMuted`/`soundVolume`, jamais l'état des champs de
  cette étape ; l'ancien code ne sauvegardait ces deux réglages qu'à la
  toute fin de l'étape (clic "Suivant") - décocher "Muet" puis tester
  AVANT de passer à l'étape suivante ne jouait donc jamais aucun son.
  Corrigé en sauvegardant chaque changement immédiatement (`onchange`),
  comme le fait déjà l'écran Paramètres pour les mêmes champs. Vérifié par
  un test Playwright dédié observant les appels réseau `PUT /api/settings`
  avant/après correctif (0 appel avant la fin de l'étape avant correctif,
  5 appels immédiats après, pour 3 interactions).
- Paquet Flatpak : "s'installe bien mais impossible de lancer en cliquant
  sur son icône" - `Terminal=true` dans
  `org.jegeco.Geconomicus.desktop` (présent depuis la création du paquet,
  26/12/2026, jamais revalidé par un clic réel dans un lanceur
  d'applications) demande au bureau d'ouvrir un émulateur de terminal pour
  lancer la commande, silencieusement sans effet si aucun terminal par
  défaut n'est configuré - et de toute façon incohérent avec les autres
  formats (jpackage ne pose jamais ce drapeau) pour un serveur web
  autonome. Corrigé en `Terminal=false`.
- Assistant, étape 1/4 : ajout d'une note ("⚠️ En mode smartphone,
  l'ordinateur de l'animateur et les smartphones des joueurs doivent tous
  être connectés au même réseau WIFI...") affichée dynamiquement en mode
  smartphone - cause la plus fréquente de "les joueurs n'arrivent pas à se
  connecter", déjà documentée ailleurs (écran "Diagnostic réseau") mais
  jamais mise en avant depuis l'assistant lui-même.
- Assistant, étape 3/4 ("le choix du type de partie [...] est incomplet et
  ne permet pas de choisir son type de partie à jouer") et bouton
  "Terminer et créer la partie" (sans effet visible) : d'abord non
  reproduits malgré plusieurs scénarios Playwright (serveur neuf, mode
  smartphone, reprise d'une partie existante, lancés tous via `mvn`/
  `java -jar` depuis la racine du dépôt) - relancé après une précision de
  l'utilisateur ("aucun choix ne s'affiche [...]", confirmé sur ordinateur/
  grand écran/navigateur classique, excluant un problème d'affichage) :
  **un seul et même bug réel trouvé, racine du packaging multi-architecture
  de ce même jour** (voir plus haut). `GecoServer.main()` chargeait les
  manifestes des 3 systèmes fournis par défaut (dette/libre/troc) depuis
  `"./plugins"` (chemin RELATIF au dossier de travail du processus) : valide
  uniquement quand `run.sh` force ce dossier de travail à la racine du dépôt
  (ce qui explique pourquoi jamais reproduit en environnement de
  développement) - jamais pour un paquet jpackage/Flatpak/Arch lancé depuis
  une icône graphique (dossier de travail imprévisible), ET de toute façon
  AUCUN format empaqueté ne copie jamais le dossier `plugins/` du dépôt dans
  son contenu installé (vérifié dans `.github/workflows/release.yml` : seul
  `geco-server.jar` est copié dans `dist-input`) - les 3 systèmes étaient
  donc introuvables dans TOUS les formats empaquetés, sans exception,
  depuis l'origine de cette fonctionnalité (jamais une régression de ce
  chantier de packaging lui-même). Conséquence en cascade : `mNewGamePlugins`
  vide → aucune carte affichée à l'étape 3/4 (malgré le garde-fou
  `if (mNewGamePlugins.length === 0) await renderMoneyTypeChoices();`, qui
  réinterroge bien le serveur mais reçoit une liste toujours vide) →
  `moneyChosen` reste `undefined` → l'étape 4/4 lève
  `TypeError: Cannot read properties of undefined (reading 'id')` sur
  `moneyChosen.id`, exception non rattrapée car levée APRÈS que `onSubmit`
  de l'étape 3/4 ait déjà resolved sans attendre `stepPlayers()` (JS
  "fire-and-forget" - jamais catché par le `try/catch` d'`openDialog()`,
  qui n'attend que la PREMIÈRE étape) → la boîte de dialogue ne se ferme
  jamais, symptôme "Terminer ne fait rien". Corrigé dans `GecoServer.java`
  (`resolvePluginsDirectory()`/`seedBuiltinPluginsIfMissing()`) : utilise
  `"./plugins"` tel quel s'il existe (dépôt source, inchangé), sinon bascule
  vers `~/.geconomicus-plugins` (stable, indépendant du dossier de travail)
  et y recopie une seule fois les 3 manifestes par défaut depuis des
  ressources désormais embarquées dans le jar
  (`geco-server/src/main/resources/builtin-plugins/`, simple copie de
  `plugins/` - fiable dans tous les formats, exactement comme `public/`
  l'est déjà pour le front). Vérifié en lançant RÉELLEMENT le jar packagé
  depuis un dossier de travail hors du dépôt (simulation d'un lancement par
  icône) : AVANT correctif, `GET /api/plugins` répondait `[]` ; APRÈS,
  "Plugins charges : 3" au démarrage, les 3 manifestes recopiés dans
  `~/.geconomicus-plugins/{dette,libre,troc}/`, et un parcours Playwright
  complet de l'assistant (3 choix affichés à l'étape 3/4, "Terminer" ferme
  la boîte et crée la partie) - confirmé aussi que ce correctif ne modifie
  rien en environnement de développement (dossier `./plugins` du dépôt
  toujours prioritaire, 108 tests toujours verts).

## 01/01/2027 - Assistant d'accueil complet (création réelle de la partie + QR auto) et correctif Flatpak/AppImage

Suite du retour utilisateur du 31/12/2026 ("on peut déjà tester réellement
les paquets") : test sur un vrai poste Zorin OS après publication de
`v1.0.11` - "Le .deb fonctionne parfaitement. Le .flatpak ne se lance
toujours pas. L'.AppImage ne se lance pas non plus." Plus une demande de
fond sur l'assistant d'accueil : poser plus de questions (options de la
partie selon le système monétaire), créer réellement la partie en fin de
parcours (au lieu de se contenter de préremplir le formulaire réel pour un
clic manuel), et afficher automatiquement le QR code d'inscription dans la
section Joueurs pour une nouvelle partie smartphone.

- **Auto-lancement de l'assistant après création du profil admin** : déjà
  satisfait par le code existant (`bindAuthForms()` → `initAppAfterAuth()`
  → `openOnboardingWizard()` si `ONBOARDING_DONE_KEY` absent) - vérifié
  empiriquement (serveur neuf, base H2 et `~/.geconomicus-plugins` effacés,
  Playwright) : l'étape 1/5 s'affiche bien immédiatement après soumission du
  formulaire de création de compte, sans action supplémentaire. Aucun
  correctif nécessaire sur ce point.
- **Nouvelle étape 4/5 "Options de la partie"** (`stepOptions()`,
  `app.js`) : insérée entre le choix du système monétaire (désormais 3/5) et
  l'étape joueurs (désormais 5/5) - reprend Nom/Lieu/Animateur/Durée de
  tour/Nombre de tours pour les trois systèmes, plus les champs spécifiques
  déjà existants sur l'écran "Nouvelle partie" (`#fMoneyCardsFactor` en
  dette, `#fTokenPenalty`/`#fStrictTrm`/`#fWeakCardValueInDU` en libre,
  `#fWeakCoinValue` hors troc), visibles/masqués selon le plugin choisi à
  l'étape précédente (`moneyChosen.id`). Recopiés vers les VRAIS champs du
  formulaire au passage à l'étape suivante (jamais de logique de création
  dupliquée) - `#fTurns`/`#fTurnDuration` recopiés via un `Event("change")`
  explicitement déclenché, pour que les écouteurs déjà existants
  (`state.newGame.turns`/`turnDuration`) s'appliquent normalement, une
  simple affectation `.value` ne déclenchant jamais cet événement.
- **L'étape finale (5/5, Joueurs) crée désormais réellement la partie** :
  extraction de l'ancien `btnNewGame.onclick` vers une fonction
  `createGameFromForm()` de PORTÉE GLOBALE (hors de `bindActions()`,
  jamais une fonction imbriquée) - partagée entre le clic manuel et
  l'assistant, sans dupliquer la logique de création (payload
  `Api.createGame`, gestion du PIN, reprise de joueurs, etc., strictement
  inchangés). Piège délibérément évité ici, déjà rencontré et corrigé une
  fois dans ce projet (20/10/2026, `getPlayerStatusBadge`) : une fonction
  définie comme closure à l'intérieur de `bindActions()` n'aurait pas été
  visible depuis `openOnboardingWizard()`, une fonction de portée globale
  distincte - `ReferenceError` systématique, silencieusement avalé par le
  même mécanisme de `onSubmit` fire-and-forget déjà documenté plus haut.
- **QR auto-affiché en mode smartphone + nouvelle partie** : le drapeau
  `state.onboardingGuideAddPlayer` (jusqu'ici un simple booléen) devient une
  chaîne ("qr"/"manual") ou `false` - posée par l'étape Joueurs juste avant
  d'appeler `createGameFromForm()`, selon le mode (`mAppSettings.gameMode`)
  ET le choix nouveaux/repris (`reuse` - jamais affichée/guidée pour une
  reprise, les joueurs étant déjà ajoutés). `createGameFromForm()`, après
  `renderGameDetail()`, clique l'onglet "Joueurs" puis appelle
  `renderInviteQr(game.id)` pour "qr", ou conserve l'ancien comportement
  `guideAnimatorToAddPlayer()` pour "manual" (mode classique, surlignage du
  bouton "+ Joueur"). Fonctionne aussi en dette+smartphone malgré l'onglet
  "Joueurs" masqué dans ce système (le panneau Joueurs, lui, reste affiché
  en permanence pour la dette - voir `renderGameDetail()` - seul le clic sur
  l'onglet, sans effet visible, est harmless).
- **Assistant renuméroté 1/5 à 5/5** dans les titres i18n
  (`wizard.step_*_title`, fr.po/en.po) - deux nouvelles clés ajoutées
  (`wizard.step_options_title`/`_intro`), script de vérification i18n
  toujours sans clé manquante.
- **Correctif Flatpak - `GecoServer.openBrowser()`** : `java.awt.Desktop.
  getDesktop().browse()` est désormais sauté ENTIÈREMENT quand `FLATPAK_ID`
  est présent, direct vers la liste de candidats (portail
  xdg-desktop-portal en premier, déjà présent depuis le 30/12/2026).
  Diagnostic (non vérifiable sur poste Flatpak réel dans cet environnement,
  raisonnement seul) : l'implémentation Linux de `Desktop.browse()`
  (GIO/GTK via JNI) shell-oute en interne vers des commandes similaires à
  xdg-open SANS vérifier leur succès réel - à l'intérieur du bac à sable
  Flatpak, cet appel interne peut échouer silencieusement tout en laissant
  `browse()` retourner SANS exception, empêchant alors le `return` précoce
  de laisser la main au repli gdbus/portail déjà écrit mais jamais atteint.
  Comportement hors Flatpak strictement inchangé (la condition ajoutée ne
  fait qu'exclure ce cas précis). **À confirmer par l'utilisateur sur sa
  prochaine installation Flatpak réelle** - seule vérification possible
  dans cet environnement : lecture de code + test du comportement identique
  hors Flatpak (repli sur `xdg-open`, absent ici, erreur journalisée
  proprement sans crash, inchangé).
- **AppImage qui ne se lance pas au double-clic** : pas un bug de ce
  dépôt - c'est le comportement universel de TOUT fichier `.AppImage`
  téléchargé depuis un navigateur (le "bit exécutable" n'est jamais
  conservé par un téléchargement, par sécurité du système) - nécessite un
  `chmod +x` ou la case "Autoriser l'exécution..." des propriétés du
  fichier avant le tout premier lancement. Documenté dans `README.md`
  (nouvelle note juste sous le tableau des téléchargements) plutôt que
  "corrigé" en code, puisqu'aucun changement de ce dépôt ne peut
  contourner ce comportement du système d'exploitation/navigateur de
  l'utilisateur.
- **Vérifié par un parcours Playwright complet des trois systèmes
  monétaires** (dette+smartphone, libre+smartphone, troc+classique) :
  assistant 1/5 à 5/5 jusqu'au bout pour chacun, partie réellement créée
  à chaque fois (vérifié par capture d'écran), dialogue fermé, atterrissage
  sur "Partie en cours", QR auto-affiché pour les deux systèmes
  smartphone (dette ET libre), bouton "+ Joueur" surligné pour le troc
  classique, 0 erreur JS/console dans les trois cas. Suite complète
  (113 tests geco-engine+geco-server) et script de vérification i18n
  toujours verts après ce chantier.

## 02/01/2027 - Flatpak qui ne se lance jamais : diagnostic en 3 étapes (jamais reproduit sans CI réelle) + garde-fou permanent

Remonté par l'utilisateur après test réel sur Zorin OS (confirmant au
passage que le correctif AppImage/README du 01/01/2027 avait bien
fonctionné - "AppImage fonctionne bien") : "le flatpak s'installe et se
désinstaller bien. Je le vois dans les logiciels sur zorin os. Mais
impossible de le lancer. Il semble ne pas s'exécuter, ou bien il s'exécute
et se ferme instantanément."

**Leçon centrale de cet épisode** : `flatpak-builder` réussissait sa
construction à CHAQUE tentative ci-dessous - un build vert ne prouve donc
jamais qu'un Flatpak se lance. Impossible de reproduire dans le bac à
sable de développement habituel de cette session (`flatpak install` échoue
avec un 403 réseau sur `flathub.org`, hôte non autorisé dans cet
environnement) - diagnostiqué uniquement via un job CI temporaire ajouté à
`release.yml` (`continue-on-error: true`, retiré une fois la cause
trouvée) qui installe et lance RÉELLEMENT le paquet tout juste construit
dans un conteneur avec accès réseau Flathub fonctionnel (celui déjà
utilisé par `flatpak-builder`), sous Xvfb + bus D-Bus de session.

Trois itérations, chacune confirmée par un VRAI log CI avant de passer à
la suivante (jamais une correction à l'aveugle) :

1. **`cp -r /usr/lib/sdk/openjdk21 /app/jdk`** (manifeste d'origine) :
   `/app/bin/geconomicus.sh: line 9: /app/jdk/bin/java: No such file or
   directory`, code de sortie 127 - exactement le symptôme "s'exécute et
   se ferme instantanément" remonté par l'utilisateur. Cause : `cp -r`
   (sans `-L`) copie les LIENS SYMBOLIQUES tels quels plutôt que le
   contenu réel qu'ils ciblent - `/usr/lib/sdk/openjdk21/bin/java` s'est
   avéré être un tel lien, valide uniquement pendant le build (extension
   SDK montée), orphelin une fois l'app exportée et réellement lancée
   (extension jamais montée au runtime).
2. **`cp -rL ...`** (déréférencement ajouté) : nouvelle erreur, différente
   de la précédente - `/app/jdk/bin/java: error while loading shared
   libraries: libjli.so: cannot open shared object file`. Diagnostic
   complémentaire (`ls -la /app/jdk`) : structure INATTENDUE
   (`ant bin enable.sh gradle install.sh installjdk.sh jvm manifest.json
   maven share`) - PAS un JDK plat bin/+lib/+conf/ comme supposé,
   `/app/jdk/lib` n'existe même pas à ce niveau.
3. **Cause racine réelle, confirmée par un second diagnostic
   complémentaire** (`find /app/jdk/jvm -maxdepth 3` + `ldd` sur le
   binaire trouvé) : le vrai JDK complet (bin/, lib/, conf/, jmods/...) de
   cette extension SDK est niché sous `/app/jdk/jvm/openjdk-21/`, le
   `bin/java` de tout premier niveau n'étant qu'un lien de commodité.
   `cp -rL` déréférence CE lien en un exécutable autonome, mais qui se
   retrouve alors à un niveau de répertoire différent de son vrai `lib/`
   voisin (resté dans `jvm/openjdk-21/lib/`, jamais copié au même niveau
   relatif) - `ldd /app/jdk/jvm/openjdk-21/bin/java` confirme que CE
   binaire-là, dans son contexte d'origine intact, résout correctement
   toutes ses bibliothèques (`libjli.so => .../bin/../lib/libjli.so`,
   recherche relative à son propre emplacement). Corrigé dans
   `flatpak/geconomicus.sh` : localise dynamiquement ce binaire via un
   glob (`ls /app/jdk/jvm/*/bin/java | head -1`, robuste à un futur
   changement de nom de sous-dossier/version), plutôt que d'invoquer le
   `bin/java` de haut niveau désormais orphelin. Le manifeste garde
   `cp -rL` tel quel (la copie complète de l'arborescence `jvm/` reste
   nécessaire et correcte) - seul le SCRIPT DE LANCEMENT devait changer de
   cible.

Confirmé par un ultime run CI montrant, dans le journal du paquet
réellement installé et lancé : démarrage normal du serveur ("Plugins
charges : 3", "Geconomicus Helper Server demarre sur..."), code de sortie
124 (coupé par le timeout de 20s du test, preuve qu'il tournait encore
normalement, jamais un plantage).

**Réponse à la question de l'utilisateur ("ce problème pourrait-il exister
sur les autres formats ?")** : non, par construction - ce bug est propre
au mécanisme Flatpak de copie manuelle depuis une extension SDK
(`org.freedesktop.Sdk.Extension.openjdk21`), dont la structure imbriquée
est spécifique à Flatpak. Les quatre autres formats (`.exe`/`.dmg`/`.deb`/
`.rpm`) sont produits DIRECTEMENT par un seul appel à `jpackage --type X`
(aucune étape de copie manuelle de JDK) ; l'AppImage et le paquet Arch
copient (`cp -r`, sans `-L`) le résultat déjà auto-cohérent d'un
`jpackage --type app-image` (jlink, pas d'extension SDK externe
impliquée) - mécanisme entièrement différent, jamais concerné par ce bug.
Confirmé par l'utilisateur lui-même : `.deb` et `.AppImage`, qui utilisent
déjà ce second mécanisme, fonctionnent parfaitement en usage réel.

**Garde-fou permanent ajouté suite à cet incident** (jamais seulement un
correctif ponctuel - décision explicite de l'utilisateur, "il faudrait
s'assurer d'apprendre de cette erreur en mettant en place un process...
de sorte qu'à l'avenir, les flatpaks soient toujours fonctionnels à la
livraison") : le diagnostic temporaire (`continue-on-error: true`) est
remplacé par un **test de fumée BLOQUANT**, permanent, dans les jobs
`flatpak` (x86_64) ET `flatpak-arm64`, qui tourne désormais à CHAQUE
construction (tag réel ou `workflow_dispatch` de test) : installe
réellement le paquet construit, vérifie qu'il tourne encore après 20s
(code 124) ET que son journal contient la preuve d'un démarrage réussi du
serveur web - fait échouer le job sinon, comme le ferait un test unitaire
rouge. Voir `docs/15-checklist-flatpak.md` (nouveau document) pour la
checklist complète (points à vérifier en amont d'une modification touchant
le Flatpak, à la livraison, et pendant la revue de PR), et `CLAUDE.md`
("Pièges déjà rencontrés") pour le résumé.
