# PluginDeep 0.7.38

Chat indépendant pour DeepAI Code dans la barre latérale de VS Code et VSCodium sous Windows. Le panneau communique avec le serveur local de Desktop. Aucun onglet web ne s’ouvre au démarrage.

## Installation et démarrage

1. Installez DeepAI Code Desktop et configurez votre compte ou votre fournisseur de modèles. Le CLI fourni avec Desktop suffit. Sa présence dans le PATH est facultative.
2. Dans **Extensions → … → Installer à partir d’un VSIX…**, choisissez `plugin-deep-0.7.38.vsix`. Si vous utilisiez la version 0.4, fermez toutes les fenêtres de l’éditeur et rouvrez-le pour que le serveur démarre avec le moteur Pi inclus dans Desktop.
3. Ouvrez un dossier de confiance dans une fenêtre Windows locale et cliquez sur **PluginDeep** dans la barre d’activité.

Le panneau détecte le serveur ou le démarre sans fenêtre, avec le profil `~/.deepai-code` ou `T3CODE_HOME`. Il retrouve le projet correspondant au dossier de travail et reprend le fil mémorisé ou la conversation active la plus récente. Si le dossier est nouveau, le premier envoi crée le projet et la conversation. L’ouverture seule n’envoie ni message ni extrait de code.

## Utilisation

- **Nouveau fil sans historique**, `/new` et le **+** de la barre de titre utilisent le modèle, ses options de réflexion et les autorisations définis dans DeepAI Desktop. Les valeurs propres au projet priment sur les valeurs globales. Si DeepAI ne fournit pas de réglage, PluginDeep reprend les choix compatibles du fil précédent ou du dossier. Un choix manuel reste prioritaire dans le brouillon. Le fournisseur peut toujours utiliser ses outils. Une lecture via `thread_read` apparaît sous **Historique consulté**.

- PluginDeep suit la langue de VS Code ou VSCodium. Une interface française active le français. Les autres langues utilisent l’anglais américain. Les messages, fichiers et descriptions des agents restent dans leur langue d’origine.
- Les points animés indiquent que la tâche est en cours. Dans la liste dépliée, un anneau marque l’étape active. Le panneau respecte la réduction des animations de l’éditeur et du système.
- Le bouton bleu **■** met la tâche en pause et devient **▶** pour la reprendre. Les objectifs DeepAI utilisent leur pause native.
- Pour une tâche ordinaire, **■** interrompt la génération du tour courant. **▶** envoie une courte consigne de continuation dans le même fil, ce qui peut consommer du quota. Les actions déjà effectuées et le brouillon sont conservés.
- Les messages intermédiaires d’une même tâche peuvent être repliés pendant le travail. Une fois la réponse terminée, le panneau les regroupe automatiquement avec les étapes. Cliquez sur le compteur pour les relire.
- Changez de projet avec le bouton de dossier. L’horloge et le titre ouvrent les conversations du projet. Cliquez sur la corbeille puis sur **✓** pour supprimer définitivement le fil dans DeepAI et ses différences locales. **×** ou **Échap** annule la demande. La corbeille est désactivée pendant le travail du fil. Le bouton **+** prépare un nouveau fil.
- Sous vos messages, cliquez sur **Copier le message** pour copier le texte et ses mentions. **Modifier à partir de ce message** revient au point de restauration précédent et remet la demande dans la saisie, avec ses mentions et son image. Cette action retire le message et les échanges suivants du fil après confirmation. Vous pouvez conserver les fichiers ou les restaurer si DeepAI le permet et que les fichiers ouverts sont enregistrés. Le retour est indisponible pendant une tâche ou avec des messages en attente.
- Choisissez le modèle, la réflexion et les autorisations du prochain message, même pendant une tâche. Le panneau **En cours** conserve les réglages de la tâche active. Le changement s’applique lors de l’envoi suivant.
- Tapez `@` puis une partie du chemin pour choisir un fichier ou un dossier du projet ouvert. Les dossiers sont issus des chemins des fichiers indexés. Cliquez sur une mention de dossier pour le retrouver dans l’explorateur. La recherche porte sur les 30 000 premiers fichiers retournés par l’éditeur. Le panneau écarte notamment les fichiers `.env`, les clés privées usuelles et les dépendances Node.
- Une mention comme `@rpc.js` devient un lien Markdown avec un chemin absolu tel que `D:/PluginDeep/rpc.js`. Le libellé affiche le nom du fichier et le survol révèle son chemin Windows. Le plugin n’ajoute ni contenu du fichier ni consigne de lecture. Le modèle choisit les outils à utiliser selon les autorisations du fil.
- Pour une demande avec des mentions de fichiers seules, PluginDeep prépare la revue locale des fichiers mentionnés. Les copies de départ restent locales.
- Tapez `/` pour filtrer les Skills et les commandes du fournisseur. `/skills` affiche les Skills, `/model` les modèles et `/think` les niveaux de réflexion disponibles. Le bouton **+** dans la zone de saisie donne aussi accès aux fichiers, aux Skills et à MCP.
- Utilisez **↑**, **↓**, **Entrée** ou **Tab** pour choisir une suggestion et **Échap** pour fermer. Vérifiez le brouillon avant de l’envoyer.
- Les fichiers et Skills sélectionnés apparaissent en bleu dans le brouillon. Après l’envoi, cliquez sur leur nom pour ouvrir le fichier du projet ou le `SKILL.md` disponible localement. Les Skills se recherchent par nom affiché ou identifiant. Pour les Skills locaux, le panneau utilise le nom déclaré ou le titre du document lorsqu’il permet de remplacer un nom de dossier.
- Sous chaque réponse, le récapitulatif regroupe les fichiers modifiés signalés par DeepAI. Les compteurs utilisent le bilan de DeepAI ou, à défaut, les opérations disponibles. Cliquez sur un fichier pour l’ouvrir ou sur **Voir les modifications** pour consulter les différences disponibles en lecture seule.
- Dans **PluginDeep · Modifications**, affichez le code **Côte à côte** ou **En ligne**. Le bouton de gauche masque la liste des fichiers. Les flèches parcourent les blocs et un clic sur un titre replie le fichier. Les lignes inchangées absentes du patch sont indiquées par leur nombre. Les différences non reconnues ou dépassant 3 500 lignes ou 600 000 caractères restent consultables en texte brut.
- Sans Git, à chaque envoi, le panneau garde en mémoire une copie de départ des fichiers source et texte admissibles du projet de confiance ouvert dans l’éditeur (1 000 candidats, 512 Kio par fichier, 12 Mio au total). Seules les modifications signalées par DeepAI pendant le suivi du fil servent à calculer les différences. L’état local de l’espace de travail conserve les différences récentes, qui peuvent contenir du code, dans la limite de 200 entrées et 2 Mio. Les versions manquantes des anciens échanges ne sont pas reconstituées.
- **Annuler** demande confirmation et s’applique uniquement à la dernière réponse avec un point de restauration exploitable ou une comparaison locale complète. Le panneau vérifie le contenu avant et après chaque modification de texte. Les créations, suppressions, renommages ou fichiers retouchés empêchent l’annulation du lot. Le résultat reste dans les éditeurs à enregistrer.
- `/mcp` permet de réutiliser les noms des outils MCP vus dans les événements récents du fil. **Lister les outils MCP** prépare une demande à envoyer au fournisseur. Les actions **Éditeur**, si disponibles, ouvrent les serveurs et les ressources MCP de VS Code. La configuration des extensions MCP de DeepAI reste dans Desktop.
- Le menu **+ → Joindre la sélection** et la commande **Joindre la sélection au chat** ajoutent un extrait, son nom de fichier et les numéros de ligne. Retirez-le avec la croix si nécessaire. Le texte et la sélection sont transmis au fournisseur choisi au moment de l’envoi.
- **Ctrl + V** joint une image PNG, JPEG, WebP ou GIF de 10 Mo maximum. Le plugin ajoute au message une consigne de lecture directe, visible au survol de la miniature et dans Desktop. Cette consigne ne bloque pas les outils. Le modèle doit accepter les images. Cliquez sur la miniature avant l’envoi pour la retirer.
- Après l’envoi, cliquez sur la miniature dans le message pour l’agrandir. Cliquez à nouveau ou appuyez sur **Échap** pour fermer. Si DeepAI ne retrouve plus l’image, son nom reste affiché.
- **Entrée** envoie le message et **Maj + Entrée** insère une ligne. Le carré interrompt la tâche en cours.
- Pendant une tâche, **Entrée** met le message en file (**Queue**). **Ctrl + Entrée** guide la tâche active (**Steer**) avec ses réglages actuels. La corbeille retire uniquement le message en attente. **… → Modifier le message** le retire de la file et le remet dans le champ de saisie. Il repart comme un nouveau message quand vous l’envoyez.
- Quand la mise en file est désactivée, **Entrée** guide directement la tâche active. Les messages déjà en attente gardent leur position. Pour réactiver la file, ouvrez **+ → Activer la mise en file**.
- DeepAI conserve la file ordinaire. Si un message change les autorisations, PluginDeep garde ce message et les suivants en mémoire jusqu’à la fin du tour, dans le fil ouvert. Après une interruption, la reprise de cette file est manuelle. Fermer ou reconnecter le panneau peut perdre ces messages locaux.
- Les réponses Markdown conservent les sauts de ligne, les listes de tâches en lecture seule, les citations et les encadrés comme `> [!TIP]`. Les tableaux larges défilent horizontalement. Le bouton à droite du nom du modèle copie toute la réponse en Markdown.
- Les liens vers les titres naviguent dans la réponse. Les fichiers du projet reconnus dans le texte et le code en ligne s’affichent comme vos mentions, avec leur icône et leur nom. Le survol révèle le chemin complet. Un clic ouvre le fichier à la ligne indiquée, par exemple la ligne 42 pour `./chat.js#L42`. Les URL HTTP et HTTPS sont cliquables.
- Les blocs de code affichent leur langage ou **Texte brut**. La coloration locale s’applique à la fin de la réponse pour les langages reconnus et les blocs de 50 000 caractères maximum. Utilisez la flèche pour insérer le bloc au curseur dans l’éditeur du projet ou les deux carrés pour le copier. Sans éditeur de projet actif, la flèche ouvre un document sans titre.
- Pendant le travail, le panneau au-dessus de la saisie indique la dernière action et le niveau de réflexion. Cliquez sur **En cours** pour déplier les étapes. La liste suit chaque nouvel outil. Les icônes distinguent notamment les lectures, modifications, recherches et commandes. Le chevron à droite d’une action affiche ses détails. À la fin, cliquez sur le nombre d’étapes sous votre message pour retrouver le suivi.
- Le reflet anime chaque outil actif et reste sur la dernière ligne pendant l’attente de la réponse. Dépliez une lecture terminée (`Read` ou `read_file`) pour voir le texte renvoyé par DeepAI pour un fichier du projet, dans la limite de 65 536 caractères. Si le résultat manque dans l’historique, le plugin le demande à DeepAI sans relire le fichier sur le disque. Si le résultat reste indisponible, les arguments restent affichés.
- Le **bouclier** et `/permissions` ouvrent les autorisations. Si Desktop définit **Accès complet** par défaut et que le fournisseur le prend en charge, les nouveaux fils autorisent les commandes, les modifications de fichiers et l’accès réseau sans validation individuelle. Pour rétablir les validations, choisissez **Demander**. Les fils existants gardent leurs réglages.
- Quand le fournisseur attend votre accord, cliquez sur **Examiner**. Vérifiez la demande dans la fenêtre de l’éditeur avant de choisir **Autoriser une fois** ou **Refuser**. Pour les autres demandes, le panneau propose le client officiel.
- La durée apparaît au-dessus de la réponse finale une fois la tâche terminée. Dépliez **En cours** pour voir le statut actif. Le reflet passe de **Outils** à **Attente** lorsque le dernier outil termine et que la réponse est attendue. Après 45 secondes sans activité reçue, **Actualiser le fil** relit les messages sans interrompre ni relancer le travail. Après une interruption, **Reprendre le message** remplit le brouillon.

## Connexion et confidentialité

Le CLI local émet une autorisation d’une heure réservée à la lecture et au pilotage des conversations. L’hôte de l’extension l’utilise pour ouvrir le flux local. Les identifiants restent hors de la vue de chat. PluginDeep mémorise le port et les identifiants du projet et du fil, sans enregistrer de jeton ni de copie du contenu des conversations.

**En ligne** indique que le serveur local est connecté. Le compte du fournisseur doit aussi être actif pour générer une réponse. En cas de coupure, utilisez **… → Se reconnecter au serveur local**. Les commandes du client web restent disponibles à la demande. Le jumelage web utilise un lien à usage unique valable une minute. Ne partagez pas ce lien.

Si Pi est introuvable, fermez l’ancienne instance du serveur local et rouvrez l’éditeur. PluginDeep utilise le moteur livré avec Desktop. Après un échec, **Reprendre le message** remet la dernière demande dans le brouillon. Seul un nouvel envoi relance la tâche.

La recherche de fichiers et l’actualisation des Skills s’effectuent pour le projet ouvert dans l’éditeur. Sur Pi, si le fournisseur ne déclare aucun Skill, le panneau repère les sous-dossiers contenant un `SKILL.md` dans les répertoires de Skills de Pi et de `.agents` du projet et de l’utilisateur. Les suggestions locales ne garantissent pas que le moteur a chargé le Skill.

**Déconnecter le panneau** ferme son flux sans arrêter les tâches ni révoquer les autres clients. Les accès se gèrent dans **Settings → Connections** de DeepAI Code.

## Compatibilité et tests

Testé avec DeepAI Code 0.3.59 et VSCodium 1.143 sous Windows, dans un profil isolé. L’hôte doit disposer de WebSocket natif. Le protocole local peut évoluer avec Desktop. L’historique chargé par fil est limité aux messages récents fournis par le serveur.

Exécutez `node --test` à la racine. Les tests ne sollicitent aucun modèle payant.

---

— Signature : DeepAI Code (assistant de codage)
