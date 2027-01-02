# jegeco

📍 **Nouveau sur ce projet ? Commencez par `docs/00-vue-ensemble.md`** — structure
du dépôt, comment lancer l'app, où trouver quoi.

Outil d'aide à l'animation des parties de **Ğeconomicus**, le jeu de société qui fait
vivre à ses joueurs, en quelques dizaines de minutes, l'équivalent d'une vie
économique entière — une fois en monnaie dette, une fois en monnaie libre — afin
d'en comparer concrètement les effets.

📖 **Règles officielles du jeu** : https://geconomicus.glibre.org/rules.html
📖 **Théorie Relative de la Monnaie (TRM)** : https://trm.creationmonetaire.info/

## Aperçu — prise en main en 7 étapes

Ce qui suit montre le parcours d'un animateur qui lance l'application **pour
la toute première fois**, de l'écran de connexion jusqu'au rapport de fin de
partie, en passant par ce que voient les joueurs sur leur propre smartphone.

### 1. Première connexion : créez votre compte animateur

Au tout premier lancement, aucun compte n'existe encore sur le serveur —
l'application vous invite à créer le compte administrateur (identifiant, nom
affiché, mot de passe). Ce compte hérite automatiquement de toutes les
parties déjà présentes sur ce serveur, s'il y en a.

![Création du compte animateur](docs/images/parcours-animateur/01-creation-profil-animateur.png)

### 2. L'assistant de démarrage vous guide pas à pas

Une fois connecté, le bouton **« Assistant de démarrage »** (en haut de
l'écran « Nouvelle partie ») ouvre un petit questionnaire qui choisit pour
vous des réglages cohérents (type de monnaie, nombre de joueurs, durée de la
partie...) sans avoir à comprendre tous les paramètres avancés dès le
premier essai.

![Bouton de l'assistant de démarrage](docs/images/parcours-animateur/02-assistant-accueil.png)

### 3. Les joueurs rejoignent la partie par QR code

Une fois la partie créée, le panneau **« Inviter »** affiche un QR code et un
lien. Chaque joueur le scanne avec son propre téléphone pour rejoindre la
partie — aucune application à installer, tout se passe dans le navigateur.

![QR code d'invitation à une partie](docs/images/parcours-animateur/03-qr-connexion.png)

### 4. Inscription du joueur : prénom et avatar

Sur son téléphone, chaque joueur choisit son prénom puis un avatar parmi une
vraie galerie d'illustrations (filtrable par genre, âge, teint) — aucune
photo personnelle requise, et chacun garde son avatar pour toute la partie.

![Écran d'inscription d'un joueur avec choix d'avatar](docs/images/parcours-animateur/04-inscription-joueur-avatar.png)

### 5. Les échanges entre joueurs se font en scannant un QR code

Pour vendre/échanger une carte, un joueur la retourne sur son téléphone : un
QR code apparaît au dos. L'autre joueur n'a qu'à ouvrir son propre scanner
(icône caméra de la barre de navigation) et viser ce code pour que l'échange
se conclue automatiquement, sans jamais passer par l'animateur.

![Écran de scan d'un QR code d'échange entre joueurs](docs/images/parcours-animateur/05-scan-carte-echange.png)

### 6. Un rapport de statistiques complet à la fin de la partie

Dès la partie terminée, l'animateur accède à un rapport détaillé : richesse
finale par joueur, évolution de la masse monétaire, indicateurs de
répartition (indice de Gini, seuil de pauvreté...), historique des échanges —
exportable en JSON pour une analyse plus poussée.

![Rapport de statistiques de fin de partie](docs/images/parcours-animateur/06-statistiques-fin-partie.png)

### 7. Le « module Galilée » : comparer la richesse des joueurs dans le temps

En monnaie libre, ce graphique montre comment la richesse de chaque joueur
évolue par rapport à la moyenne du groupe, tour après tour — le nom donné par
les créateurs du jeu à cette observation de la (non-)concentration des
richesses selon le système monétaire choisi.

![Courbes du module Galilée (richesse relative des joueurs dans le temps)](docs/images/parcours-animateur/07-module-galilee.png)

## Téléchargements

Pas envie de compiler ? Des paquets prêts à l'emploi sont publiés **automatiquement
à chaque fusion sur `main`** sur la page **[Releases](https://github.com/christian-michel/jegeco/releases)**
(numéro de version incrémenté tout seul, aucune manipulation manuelle requise) :

| Système | Paquet |
|---|---|
| Windows | `.exe` (installeur) |
| macOS | `.dmg` |
| Linux (Debian/Ubuntu) | `.deb` |
| Linux (Fedora/openSUSE/RHEL) | `.rpm` |
| Linux (toutes distributions) | `.AppImage` (portable, aucune installation requise) ou `.flatpak` |
| Java 21 LTS déjà installé (tous systèmes) | `.jar` (`java -jar Geconomicus-*.jar`) - seul format sans JVM embarquée |

👉 **[Dernière version](https://github.com/christian-michel/jegeco/releases/latest)**
— les versions candidates (ex. `v1.0.0-rc1`) sont marquées comme pré-version.

> **`.AppImage` téléchargé et le double-clic ne lance rien ?** C'est normal et
> propre à TOUS les fichiers `.AppImage` (pas spécifique à ce projet) :
> les navigateurs et GitHub ne conservent jamais le "bit exécutable" d'un
> fichier téléchargé, par sécurité. Avant le tout premier lancement, une
> seule fois : clic droit sur le fichier → Propriétés → onglet Permissions →
> cocher "Autoriser l'exécution du fichier comme un programme" (ou, en
> terminal : `chmod +x Geconomicus-*.AppImage`).



## Fonctionnalités

- **Trois systèmes d'échange jouables** : monnaie dette, monnaie libre (avec un
  mode "strict TRM" optionnel), et troc — via une architecture à plugins,
  conçue pour en accueillir d'autres.
- **Jeu sur smartphone** (en plus du mode classique animateur-seul, au choix
  dans les réglages) pour les trois systèmes : chaque joueur a son téléphone,
  ses cartes/jetons réels sont suivis avec précision, une même pioche/
  mécanique de carré partagée par les trois systèmes. La monnaie libre suit
  un Dividende Universel calculé selon la vraie formule de la Théorie
  Relative de la Monnaie ; la dette collecte ses crédits/remboursements
  directement sur le téléphone du joueur ; le troc propose un échange direct
  carte-contre-carte par QR code (même valeur, réciprocité vérifiée).
- **Assistant d'entre-deux-tours** qui guide l'animateur pas à pas (gestion des
  crédits, morts/renaissances, distribution du DU, contrôles de cohérence en
  temps réel), avec des champs préremplis depuis le vrai solde/inventaire du
  téléphone en mode smartphone.
- **Statistiques complètes** : histogrammes de richesse, historique de la masse
  monétaire, comparaison entre parties, export JSON.
- **Multilingue** (français/anglais intégrés), avec import/export de langues
  personnalisées depuis l'interface.
- **Sauvegarde et export** : sauvegarde complète de la base, export d'une
  partie individuelle.
- **Comptes animateurs multi-session** : chaque animateur a son propre compte
  (identifiant + mot de passe) et ne voit/gère que ses propres parties ; un
  rôle ADMIN gère les réglages partagés du serveur (catalogues, plugins,
  langues, comptes) — pose les bases d'un serveur partagé par plusieurs
  animateurs indépendants, au-delà d'un simple poste local.
- **Protection optionnelle par code** : code PIN par partie pour l'animateur
  (en plus du compte ci-dessus, pour partager une partie précise sans exposer
  les autres), jeton d'accès individuel par joueur — désactivée par défaut.
- **Suite de tests automatisés** sur la logique métier des trois systèmes.

## Origine de ce projet

Ce projet **reprend le code de jytou dans l'état où il se trouvait**, et le fait
évoluer depuis :

🔗 **Projet original : https://gitlab.com/jytou/geconomicus_helper**

La base — moteur de jeu, calculs de la monnaie dette et de la monnaie libre, gestion
des tours, des morts/renaissances — vient de ce projet original. Depuis, l'étape 2
a fait évoluer une partie de cette logique (voir ci-dessous : ajout d'un troisième
système d'échange — le troc —, corrections de plusieurs formules après vérification
avec l'auteur du projet actuel, nouveau mode "strict TRM" en monnaie libre), en plus
de la modernisation technique et de l'interface détaillée plus bas.

## Démarrage rapide

**Le plus simple** : lancez le script correspondant à votre système, à la racine du
projet — il installe automatiquement ce qui manque (Java, Maven), compile, puis
lance le jeu, sans commande à taper :

- Linux → double-clic sur `run.sh` (ou clic droit → « Exécuter dans un terminal »)
- macOS → double-clic sur `run.command`
- Windows → double-clic sur `run.bat`

Ou, si vous préférez la ligne de commande :

```bash
mvn clean package
java -jar geco-app/target/gecohelper.jar
```

👉 Voir **[docs/02-installation.md](docs/02-installation.md)** pour le guide complet
(prérequis, détail des scripts, dépannage).

## Documentation

| Document | Contenu |
|---|---|
| **[docs/01-le-jeu-et-ses-regles.md](docs/01-le-jeu-et-ses-regles.md)** | Comprendre le jeu, ses règles, et les écrans de l'application (avec captures) |
| **[docs/02-installation.md](docs/02-installation.md)** | Installer et lancer le logiciel, étape par étape |
| **[docs/03-architecture-technique.md](docs/03-architecture-technique.md)** | Les choix techniques de cette mise à jour, pour les contributeurs |
| **[docs/10-etape-plugins-troc.md](docs/10-etape-plugins-troc.md)** | Le troc comme premier plugin tiers : conception et règles |
| **[docs/11-plugin-api-contrat.md](docs/11-plugin-api-contrat.md)** | Le contrat d'API que doit respecter un plugin de système d'échange |
| **[docs/12-guide-creer-systeme-echange.md](docs/12-guide-creer-systeme-echange.md)** | Guide pas à pas pour créer un nouveau système d'échange |
| **[docs/13-etape3-etat-et-feuille-de-route.md](docs/13-etape3-etat-et-feuille-de-route.md)** | État d'avancement à jour de l'étape 3 (jeu sur smartphone) et ce qu'il reste à faire |
| **[CAHIER_DES_CHARGES_ETAPE3.md](CAHIER_DES_CHARGES_ETAPE3.md)** | Vision et périmètre d'origine de l'étape 3 (jeu sur smartphone) |
| **[CLAUDE.md](CLAUDE.md)** | Conventions condensées à destination d'une session Claude Code |

## Organisation du code

```
geco-parent/            (pom.xml racine, multi-module)
├── run.sh / run.command / run.bat   Scripts de lancement automatisé (voir ci-dessus)
├── geco-engine/         Moteur métier pur (Game/Player/Event, persistance JPA/H2)
├── geco-app/             Interface Swing historique + CLI
├── geco-server/          Serveur web (API REST + WebSocket) et nouveau front HTML/CSS/JS
└── docs/                Documentation (ce que vous lisez actuellement)
```

## État d'avancement

- ✅ **Étape 1** — Migration technique vers Java 21 / Jakarta EE.
- ✅ **Étape 2** — Interface web moderne, trois systèmes d'échange jouables
  (dette, libre, troc), assistant complet, statistiques, i18n, sauvegarde/
  export, protection par code optionnelle, tests automatisés.
- 🚧 **Étape 3** (en cours, cœur fonctionnel construit) — jeu sur smartphone
  en complément du mode classique (cartes/jetons physiques), au choix de
  l'animateur. Les trois systèmes d'échange sont désormais jouables sur
  smartphone : cartes numériques identifiables et pioche partagée, profils
  et avatars, transactions individuelles entre joueurs (achat par QR en
  dette/libre, échange direct carte-contre-carte en troc), gestion complète
  des crédits en dette, calcul du DU conforme à la Théorie Relative de la
  Monnaie en libre. **Comptes animateurs multi-session, PIN par partie,
  isolation WebSocket par partie et limitation de débit** sont également en
  place — la sécurité applicative pour un hébergement au-delà d'un simple
  réseau local d'atelier est posée, mais un vrai déploiement accessible
  depuis internet demande encore un empaquetage dédié (Docker + reverse
  proxy Caddy pour un certificat TLS reconnu — le certificat auto-signé
  actuel ne convient qu'au réseau local) et une relecture des choix faits
  pour un usage LAN (sessions en mémoire sans expiration, dimensionnement du
  hachage de mot de passe). Reste aussi à faire : écran animateur dédié pour
  traiter les demandes de crédit, statistiques plus fines (module Galilée) —
  voir
  **[docs/13-etape3-etat-et-feuille-de-route.md](docs/13-etape3-etat-et-feuille-de-route.md)**
  pour l'état d'avancement détaillé et à jour.

Voir **[CAHIER_DES_CHARGES_ETAPE3.md](CAHIER_DES_CHARGES_ETAPE3.md)** pour le
détail complet de cette feuille de route.
