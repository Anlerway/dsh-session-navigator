Notes de version : V1.5.0

Assurez-vous que DSH est en version 0.4.0-rc.1 ou supérieure. Forcer l’installation sur une version antérieure de DSH peut provoquer des dysfonctionnements.

Principaux changements

* La recherche évolue nettement et affiche des résultats plus clairs : dans la barre latérale, les correspondances dans le contenu des sessions peuvent désormais sauter directement à l’endroit voulu. La recherche mixte couvre maintenant les dossiers, les espaces de travail, le contenu des sessions, les titres de session, les notes, les tags et les chemins des espaces de travail ; le contenu des sessions utilise désormais l’index officiel de DSH (nécessite DSH 0.4.0-rc.1 ou supérieur)
* La suppression ajoute « Supprimer directement » pour sauter la corbeille ; la suppression définitive passe par l’API officielle de DSH (nécessite 0.4.1-alpha.2 ou supérieur ; la prise en charge est déjà en place et la version 0.4.0 reste compatible)
* Ajustements d’interface à plusieurs endroits pour s’aligner sur le style officiel
* Certaines interfaces passent par les appels officiels, avec suppression de la compatibilité avec les anciennes versions

Détails

Nouveautés

* La boîte de confirmation de suppression ajoute une case à cocher « Supprimer directement »
* Paramètres › Menu contextuel de session ajoute l’option “Masquer le bouton « Supprimer » officiel de DSH”, activée par défaut (nécessite DSH 0.4.1-alpha.2 ou supérieur) ; elle masque le bouton Supprimer officiel dans le menu contextuel des sessions de DSH
* Les résultats de recherche des sessions affichent désormais des cartes dans la barre latérale, permettant de sauter à un endroit précis de la session et de le signaler par un clignotement
* Les entrées du plugin « Afficher dans l’explorateur » et « Supprimer » dans le menu contextuel des sessions de DSH passent aux entrées natives de l’hôte, placées après « Archiver » et reprenant les styles et la navigation au clavier de l’hôte ; les versions antérieures de DSH reviennent aux emplacements d’origine
* Les confirmations et avis de suppression passent aux boîtes de dialogue natives Modal / confirmation de risque de DSH, avec les boîtes du plugin en repli lorsque l’hôte ne les fournit pas

Améliorations

* La recherche de contenu est fournie par l’index officiel de DSH : les extraits et les surlignages s’affichent, et pendant la complétion de l’index les résultats existants apparaissent d’abord avec une relance automatique ; l’ancien interrupteur d’index, les actions de reconstruction et d’effacement dans les paramètres ainsi que le cache d’index de contenu du plugin sont supprimés en conséquence
* Ouvrir un dossier, un espace de travail ou un raccourci de dossier depuis la recherche du panneau flottant efface la requête et va directement à cet emplacement
* Cliquer sur un résultat de dossier ou d’espace de travail dans la recherche de la barre latérale revient à l’arbre, déplie le chemin et cible l’élément
* Le déplacement entre espaces de travail ne change que l’appartenance à l’espace de travail et laisse le fichier de session sur place ; la copie crée une nouvelle session via l’interface officielle de duplication et reprend les annotations du plugin dans la nouvelle session
* Les résultats de la suppression par lot et du vidage de la corbeille détaillent l’erreur de chaque session en échec et signalent séparément les notes ou raccourcis du plugin qui n’ont pas pu être nettoyés
* Le catalogue de modèles pour les champs IA est désormais lu depuis le service LLM public de DSH, ce qui supprime la dépendance à plusieurs interfaces privées de l’hôte

Corrections

* Correction du rafraîchissement différé après l’épinglage ou l’archivage depuis la barre latérale
* Correction de l’impossibilité de déplacer des sessions entre différents espaces de travail ayant le même chemin
