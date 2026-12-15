Notes de version : V1.3.1

Principaux changements

* La conversation dispose désormais d’une barre d’onglets au-dessus ; elle fonctionne au départ comme des onglets de navigateur, ce qui facilite le passage d’une session à l’autre et indique aussi si une session est en cours

* Le panneau superposé peut être redimensionné en faisant glisser ses bords et ses coins, et agrandi d’un clic

* La recherche de la barre latérale trouve désormais les dossiers et les espaces de travail, pas seulement les sessions

* Les lignes des dossiers et des espaces de travail affichent l’heure de leur session la plus récente

* La visite guidée de première utilisation comporte une nouvelle section sur la barre d’onglets

* Les fonds d’écran de la fenêtre indépendante peuvent désormais lire directement les fonds Wallpaper Engine présents sur cet ordinateur, et leur lecture a bénéficié de plusieurs optimisations

* « Taille sur le disque » comporte désormais une barre segmentée colorée et une légende par type, et le nettoyage du cache ainsi que la migration des données ont été améliorés

Détails

Nouveautés

* Barre d’onglets (désactivée par défaut) : affiche les sessions utilisées récemment (mode « Utilisées récemment ») ou celles ouvertes dans cette fenêtre (mode « Ouvertes dans cette fenêtre ») ; un point qui pulse lentement indique une session en cours, un clignotement orange rapide une attente d’approbation, et le vert une session terminée

* La visite guidée de première utilisation comporte une étape sur la barre d’onglets, où vous pouvez l’activer directement ; les personnes ayant terminé la visite de 1.3.0 sont amenées à cette étape

* Redimensionnement manuel du panneau : les huit bords et coins sont déplaçables, la barre de titre déplace le panneau et son bouton l’agrandit ; un double-clic rétablit la taille par défaut, et un double-clic une fois agrandi rétablit la taille précédente

* La recherche de la barre latérale couvre désormais les dossiers, les espaces de travail et les raccourcis : les dossiers et les espaces de travail correspondent par nom ou par chemin, un raccourci par sa cible, et une session trouvée conserve ses dossiers parents dans les résultats

* Source de fonds Wallpaper Engine : ne dépend plus de l’extension dsh-plugin-wallpaper-engine ; sous Windows, lit directement la bibliothèque locale de Wallpaper Engine. Suit par défaut le fond actuellement affiché par l’application, et reste librement sélectionnable dans la barre de sélection des réglages ; prend en charge les vidéos, les scènes et les pages web

* Accélération du démarrage : lorsque l’interrupteur des fonds et l’Accélération du démarrage sont activés et qu’un fond est réellement appliqué, l’extension préchauffe la fenêtre indépendante en arrière-plan au démarrage et conserve le processus d’arrière-plan après la fermeture de la fenêtre

* « Taille sur le disque » gagne une barre de catégories colorée et une légende en dessous, indiquant la taille de six catégories : Environnement d’exécution, Cache, Fichiers essentiels, Corbeille, Fonds d’écran et Autres

* Lors du vidage du cache, si la fenêtre indépendante est ouverte ou en cours de préchauffage, il est possible de cliquer sur « Fermer Electron et vider » pour quitter le processus de la fenêtre indépendante, puis supprimer ce cache

* Ajout de l’environnement d’exécution WebWallGL en option, du réglage « Limite de fréquence d’images » et de l’option « Pause sur batterie »

Améliorations

* À l’ouverture de la recherche de la barre latérale, le curseur se place directement dans le champ

* Les lignes des dossiers et des espaces de travail affichent l’heure de leur session la plus récente

* Le panneau perd les préréglages fixes Petit, Moyen, Grand, Très grand et 50 %–100 %, et les anciens préréglages ne sont plus lus : vous dessinez le rectangle voulu à la souris, et « Fixe / Pourcentage » dans les réglages décide seulement comment ce rectangle suit la fenêtre

* Les nouvelles valeurs par défaut sont flou 0, givre 40 et assombrissement 0, plus nettes que les précédentes givre 60 et assombrissement 10 ; les valeurs enregistrées restent inchangées

* La ligne de confirmation pour migrer / restaurer le dossier de données se trouve désormais au-dessus de « Taille sur le disque », pour un accès plus direct

* « Rechercher des mises à jour » interroge désormais en arrière-plan la dernière version publiée sur le registre officiel npm, sans subir les quotas de l’API GitHub

Corrections

* L’ouverture du panneau superposé ne clignote plus pendant la correction de sa position et de sa taille

* Corrige le retour arrière avec EBUSY lors de la migration du dossier de données lorsque Chromium retient des fichiers tels que Cookies

* En cas d’échec de la migration, l’annulation supprime désormais ce que cette tentative a déjà copié vers la destination, sans laisser de copie partielle
