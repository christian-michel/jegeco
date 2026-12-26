#!/bin/sh
# Lanceur Flatpak - le JDK est copié dans /app/jdk au moment du build (voir
# le manifeste), plutôt que dépendre d'une extension runtime, pour que le
# paquet final soit autonome et ne nécessite aucun téléchargement de plus
# au premier lancement.
exec /app/jdk/bin/java -jar /app/bin/geco-server.jar "$@"
