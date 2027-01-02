# Checklist Flatpak — ne jamais reproduire le bug du 02/01/2027

Ce document existe suite à un incident réel (remonté par l'utilisateur le
02/01/2027, sur un vrai poste Zorin OS) : le paquet Flatpak s'installait et
se désinstallait normalement, visible dans le gestionnaire de logiciels,
mais ne se lançait jamais ("il semble s'exécuter et se fermer
instantanément"). Trois causes successives ont dû être diagnostiquées,
chacune masquée par le fait que `flatpak-builder` **réussissait** sa
construction à chaque fois :

1. `cp -r /usr/lib/sdk/openjdk21 /app/jdk` copiait un lien symbolique cassé
   (`bin/java`) tel quel → `No such file or directory` à l'exécution.
2. `cp -rL ...` (déréférencement) copiait bien un exécutable réel, mais
   orphelin de son répertoire `lib/` voisin (resté ailleurs) →
   `error while loading shared libraries: libjli.so`.
3. La structure réelle de l'extension SDK `org.freedesktop.Sdk.Extension.
   openjdk21` s'est révélée imbriquée (`jvm/openjdk-21/{bin,lib,conf,...}`),
   le `bin/java` de premier niveau n'étant qu'un raccourci — jamais visible
   en lisant seulement le manifeste, seulement en inspectant le contenu
   réellement installé.

**Leçon centrale, à ne jamais oublier** : un `flatpak-builder` vert prouve
seulement que le paquet se **construit** — jamais qu'il se **lance**. Le
bug a été diagnostiqué et corrigé uniquement en installant et en exécutant
*réellement* le paquet produit dans un environnement avec accès réseau
Flathub (un conteneur CI, faute d'accès réseau Flathub dans le bac à sable
de développement habituel de ce projet) — jamais en relisant le YAML ou en
devinant. Voir `docs/03-architecture-technique.md`, entrée du 02/01/2027,
pour le détail complet du diagnostic.

## Ce qui est désormais en place (automatique, permanent)

`release.yml` contient, dans les jobs `flatpak` (x86_64) et `flatpak-arm64`,
une étape **"Test de fumée"** qui s'exécute à **chaque** construction
(tag réel ET `workflow_dispatch` de test) :
- installe réellement le `.flatpak` tout juste construit ;
- le lance dans un environnement Xvfb + bus D-Bus de session (se rapproche
  d'un vrai bureau sans en nécessiter un) ;
- vérifie que le processus tourne encore après 20 secondes (code de sortie
  124 = coupé par le timeout, preuve qu'il n'a pas planté) ;
- vérifie que le journal contient la chaîne `"Geconomicus Helper Server
  demarre sur"` (preuve que le serveur web a réellement démarré, pas
  seulement qu'un processus existe) ;
- **fait échouer le job** (pas de `continue-on-error`) si l'une de ces
  deux conditions n'est pas remplie.

Ce test est un vrai garde-fou CI, au même titre que la suite de tests
unitaires `mvn test` — un Flatpak qui ne se lance plus bloque désormais la
release, automatiquement, sans intervention humaine.

## À vérifier EN AMONT de toute modification touchant le Flatpak

Avant de toucher `flatpak/org.jegeco.Geconomicus.yml`, `flatpak/
geconomicus.sh`, ou de changer la version de l'extension SDK JDK
(ex. `openjdk21` → `openjdk22` un jour) :

- [ ] **Ne jamais supposer la structure interne d'une extension SDK.** Si le
      manifeste copie quoi que ce soit depuis `/usr/lib/sdk/<extension>`,
      inspecter d'abord RÉELLEMENT son contenu construit (voir la méthode
      de diagnostic ci-dessous) avant d'écrire la commande de copie -
      jamais en extrapolant depuis un JDK standard téléchargé à la main.
- [ ] Si la copie implique des liens symboliques (`cp`), toujours se
      demander explicitement : *ce lien reste-t-il valide une fois copié
      à cet endroit précis, dans ce contexte précis ?* - un lien relatif
      copié depuis un endroit mais dont la cible n'est pas copiée au même
      niveau relatif est le piège exact de cet incident.
- [ ] Après toute modification du manifeste ou du script de lancement,
      **ne jamais se contenter du succès de `flatpak-builder`** comme
      preuve de bon fonctionnement - toujours attendre/vérifier le test de
      fumée (voir plus bas) avant de considérer le travail terminé.
- [ ] Si un changement de version d'extension SDK est fait, s'attendre à ce
      que sa structure interne change aussi (comme observé ici) - retester
      le test de fumée en particulier à cette occasion, ne jamais supposer
      qu'une version plus récente garde la même disposition de dossiers.

## À vérifier À LA LIVRAISON du Flatpak (avant de publier/fusionner)

- [ ] Le job `flatpak` (x86_64) est **vert**, y compris son étape "Test de
      fumée" (pas seulement la construction du bundle).
- [ ] Le job `flatpak-arm64` est **vert**, y compris son étape "Test de
      fumée" - les deux architectures sont publiées, une seule ne suffit
      pas.
- [ ] En cas d'échec du test de fumée, télécharger l'artefact
      `flatpak-smoke-test-log` (ou `flatpak-arm64-smoke-test-log`) et lire
      le VRAI journal avant de corriger quoi que ce soit - ne jamais
      deviner la cause à partir du seul message d'erreur du job GitHub
      Actions, toujours le contenu réel du log.
- [ ] Ne **jamais** contourner un test de fumée rouge en le rendant
      `continue-on-error: true` ou en le supprimant pour "faire passer" une
      release - c'est exactement le garde-fou que ce document demande de
      ne jamais affaiblir.

## À surveiller PENDANT le processus de fusion (revue de PR)

- [ ] Toute PR qui touche `flatpak/` (manifeste, script de lancement,
      icône, fichier `.desktop`) doit être validée par un
      `workflow_dispatch` manuel de `release.yml` sur sa branche AVANT la
      fusion - jamais se fier uniquement à une relecture du diff, même pour
      un changement qui semble mineur (ce bug est né d'un changement qui,
      sur le papier, semblait anodin : "copier le JDK pour rendre le paquet
      autonome").
- [ ] Vérifier explicitement, dans les checks de la PR, que l'étape "Test
      de fumée" des deux jobs Flatpak est présente et verte - pas
      seulement que le job global `flatpak`/`flatpak-arm64` affiche un
      succès (un `continue-on-error` mal placé masquerait un échec réel
      tout en affichant le job comme vert).
- [ ] Documenter tout nouveau diagnostic/correctif Flatpak dans
      `docs/03-architecture-technique.md` (convention déjà systématique de
      ce projet) - et mettre à jour CE document si la méthode de
      diagnostic ou le test de fumée lui-même doivent évoluer.

## Méthode de diagnostic manuelle (si le test de fumée échoue et que le log seul ne suffit pas)

Reproduire à la main dans un environnement avec accès réseau Flathub (un
job CI, jamais le bac à sable de développement habituel de ce projet, qui
n'a pas cet accès réseau) :

```sh
flatpak install --user -y --bundle Geconomicus-X.Y.Z-x86_64.flatpak
xvfb-run -a dbus-run-session -- timeout 20 flatpak run --user org.jegeco.Geconomicus
# Pour inspecter l'intérieur du paquet installé (structure réelle, pas supposée) :
flatpak run --user --command=sh org.jegeco.Geconomicus -c "find /app/jdk -maxdepth 4"
flatpak run --user --command=sh org.jegeco.Geconomicus -c "ldd /app/jdk/bin/java"
```

`ldd` sur le binaire final est le signal le plus fiable : toute ligne
`=> not found` est un vrai problème de bibliothèque manquante, à corriger
avant de considérer le Flatpak fonctionnel - ne jamais se contenter de
vérifier qu'un fichier existe (`ls`/`file`), toujours vérifier que ses
dépendances se résolvent depuis son emplacement final réel.

## Limite connue de ce garde-fou

Le test de fumée tourne dans un conteneur CI sans vrai bureau (Xvfb +
bus D-Bus minimal) - il couvre le démarrage du serveur lui-même, mais pas
forcément toutes les spécificités d'un vrai bureau utilisateur (portails
de bureau complets, gestionnaire de fenêtres réel, etc.). Une confirmation
occasionnelle sur un vrai poste (Zorin OS ou une autre distribution) reste
utile après un changement significatif touchant `flatpak/`, mais n'est
plus indispensable à chaque release grâce à ce garde-fou automatique.
