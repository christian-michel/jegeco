#!/bin/sh
# Lanceur Flatpak - le JDK est copié dans /app/jdk au moment du build (voir
# le manifeste), plutôt que dépendre d'une extension runtime, pour que le
# paquet final soit autonome et ne nécessite aucun téléchargement de plus
# au premier lancement.
# -DGECO_RELEASE_BUILD=true (31/12/2026) : désactive le mode debug par
# défaut pour ce paquet, comme les autres formats produits par la CI (voir
# GecoServer.RELEASE_BUILD) - reste réactivable depuis Paramètres.
exec /app/jdk/bin/java -DGECO_RELEASE_BUILD=true -jar /app/bin/geco-server.jar "$@"
