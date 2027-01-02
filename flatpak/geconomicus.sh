#!/bin/sh
# Lanceur Flatpak - le JDK est copié dans /app/jdk au moment du build (voir
# le manifeste), plutôt que dépendre d'une extension runtime, pour que le
# paquet final soit autonome et ne nécessite aucun téléchargement de plus
# au premier lancement.
# -DGECO_RELEASE_BUILD=true (31/12/2026) : désactive le mode debug par
# défaut pour ce paquet, comme les autres formats produits par la CI (voir
# GecoServer.RELEASE_BUILD) - reste réactivable depuis Paramètres.
#
# BUG TROUVÉ ET CORRIGÉ (02/01/2027, remonté par l'utilisateur sur un vrai
# poste Zorin OS - "le Flatpak s'installe bien mais impossible de le lancer,
# il semble s'exécuter et se fermer instantanément") : l'extension SDK
# org.freedesktop.Sdk.Extension.openjdk21 n'a PAS la structure plate
# bin/+lib/ attendue à la racine de /usr/lib/sdk/openjdk21 - son vrai JDK
# complet (bin/, lib/, conf/, jmods/...) est niché sous
# /usr/lib/sdk/openjdk21/jvm/openjdk-21/, le "bin/java" de plus haut niveau
# n'étant qu'un lien de commodité. Une fois copié avec `cp -rL` (voir le
# manifeste), ce lien de haut niveau se retrouve déréférencé en un exécutable
# autonome mais orphelin de son répertoire lib/ voisin réel (resté dans
# jvm/openjdk-21/lib/, jamais copié au même niveau) : "/app/jdk/bin/java:
# error while loading shared libraries: libjli.so: cannot open shared object
# file" (confirmé en CI, paquet réellement installé et lancé dans un
# diagnostic temporaire, voir release.yml). Confirmé par `ldd` sur le
# binaire niché (/app/jdk/jvm/openjdk-21/bin/java) : toutes ses bibliothèques
# se résolvent correctement (recherche relative à son propre répertoire,
# $ORIGIN/../lib) - c'est donc CE binaire, dans son contexte d'origine
# intact, qu'il faut invoquer, jamais le bin/java de haut niveau. Glob
# (plutôt qu'un chemin codé en dur "openjdk-21") pour rester robuste si une
# future mise à jour de l'extension SDK change ce nom de sous-dossier.
JAVA_BIN=$(ls /app/jdk/jvm/*/bin/java 2>/dev/null | head -1)
if [ -z "$JAVA_BIN" ]; then
	echo "Erreur : binaire java introuvable sous /app/jdk/jvm/*/bin/java (voir ce script)." >&2
	JAVA_BIN=/app/jdk/bin/java
fi
exec "$JAVA_BIN" -DGECO_RELEASE_BUILD=true -jar /app/bin/geco-server.jar "$@"
