Notes de version : V1.3.0

Principaux changements

* Ajout d'un troisième mode d'ouverture : la barre latérale droite
* Ajout d'une barre latérale dessinée par le plugin, commutable à tout moment, avec affichage arborescent des dossiers
* Ajout d'un guide de prise en main à la première utilisation
* Ajout d'une forme « carte » pour la colonne de détail, déplaçable et redimensionnable
* Quelques corrections de compatibilité pour la version 0.3.0-rc.1, tout en conservant la prise en charge de l'ancienne version 0.2.2

Détails

Nouveautés

* Ancrage dans la barre latérale droite (Paramètres → Mode d'ouverture → Barre latérale droite)
* Barre latérale avec l'arborescence des sessions : la session courante et ses parents sont signalés par des fonds clairs et foncés, les espaces de travail et les dossiers épinglés ont chacun leur icône ; l'en-tête de l'arbre conserve le bouton de retour à la barre latérale native, ainsi que le menu d'affichage propre à l'hôte (arborescence des sessions / liste plate, archivées masquées / toutes / archivées uniquement)
* Guide en six étapes à la première utilisation : bienvenue, mode d'ouverture par défaut, emplacement de l'entrée, barre latérale, comment basculer
* Deux états pour la colonne de détail : colonne et carte. La carte est déplaçable et redimensionnable, sa position et sa taille sont écrites dans layout

Améliorations

* « Localiser dans l'explorateur » ne démarre plus powershell à froid chaque fois : il passe désormais par un processus résident déjà préchauffé
* La dépendance du plugin à l'hôte s'assouplit : seuls slots, locale, uiWorkspace et uiSession restent des services obligatoires, tandis que shortcuts, sessions, hostBridge, sidebarRight et autres sont désormais sondés

Corrections

* Le renommage d'une session renvoyait systématiquement 400 : « assertStandalone is not defined »
* Le déplacement d'une session signalait move-rollback-failed
* Les sessions restaurées depuis la corbeille perdaient leur nom
* La fenêtre autonome ne s'ouvrait pas : la route est désormais déclarée comme anonyme
* Les dossiers à numéro en double utilisaient le «（1）» pleine chasse, incongru dans l'interface anglaise ; ils sont maintenant uniformisés en ASCII " (1)"
