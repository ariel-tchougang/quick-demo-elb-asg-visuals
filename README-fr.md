# Le Coffee Shop à l’heure de pointe — Elastic Load Balancing et Auto Scaling en animation

*English version: [README.md](./README.md)*

**En ligne :** <https://ariel-tchougang.github.io/quick-demo-elb-asg-visuals/?lang=fr> (GitHub Pages, la même page ; une copie locale marche aussi hors ligne).

Une page web animée qui explique la **répartition de charge (Elastic Load Balancing)** et
**Amazon EC2 Auto Scaling** avec un café à l’heure de pointe. Un chef de salle confie chaque
commande à un barista, pendant que l’équipe grandit et rétrécit avec l’affluence.

Elle s’adresse à un public qui découvre ces services, dans un cours d’introduction ou un meetup.
Tout se pilote avec des boutons et des curseurs : vous déclenchez l’heure de pointe, changez
l’algorithme de répartition ou rendez un barista malade au moment précis où vous en parlez.

> [!WARNING]
> **C’est une animation, pas un client AWS.** La page n’appelle aucun service AWS, ne demande aucun
> compte et ne crée rien. Les comportements affichés suivent le comportement documenté d’Elastic
> Load Balancing et d’Amazon EC2 Auto Scaling, avec les simplifications listées dans
> [Quelle fidélité ?](#quelle-fidélité-).

| Mode jour | Mode nuit |
|---|---|
| ![Scène ELB](docs/elb-scene.png) | ![Scène ELB, mode nuit](docs/elb-scene-dark.png) |

C’est la seconde moitié d’une paire. La démo compagnon
[Amazon SQS et Amazon SNS](https://ariel-tchougang.github.io/quick-demo-sqs-sns-visuals/?lang=fr) ([dépôt](https://github.com/ariel-tchougang/quick-demo-sqs-sns-visuals)) montre
le même café avec une file des commandes. Montrez-la d’abord : la leçon d’ici, *un répartiteur ne
met pas en file*, s’appuie dessus.

---

## Lancer la page

Ouvrez [`index.html`](./index.html) dans un navigateur récent (Edge, Chrome, Firefox ou Safari).
C’est tout : pas d’installation, pas de build, pas de serveur, et la page fonctionne hors ligne.
Double-cliquez sur le fichier, ou publiez le dossier avec GitHub Pages ou n’importe quel hébergement
statique.

Adresses utiles (à ajouter à l’URL de la page) :

| Adresse | Ouvre |
|---|---|
| `?lang=fr` / `?lang=en` | la page en français ou en anglais (le bouton en haut à droite bascule aussi) |
| `?theme=dark` / `?theme=light` | le mode nuit ou jour, sans le retenir (pour des captures) |
| `?auto=1` | la scène toute seule : calme, heure de pointe en tour à tour puis en moins de commandes en cours, retour au calme, un barista malade, en boucle |

La page démarre dans le thème clair ou sombre du système. Le bouton 🌙/☀️ en haut à droite bascule
entre le mode jour (salle lumineuse, projecteur faible) et le mode nuit, et retient le choix. La page
suit aussi le réglage *réduire les animations* : dans ce cas, les éléments changent de place sans
traverser l’écran.

---

## La scène : l’heure de pointe

Le même café, mais sans file des commandes. Un chef de salle se tient au milieu et confie chaque
commande directement à un barista. L’équipe s’ajuste toute seule à l’affluence.

| À l’écran | Dans AWS |
|---|---|
| Les caisses et l’appli mobile (ouvertes avec − / + ; l’heure de pointe les ouvre toutes et accélère le rythme) | le **trafic** entrant |
| Le chef de salle | **Elastic Load Balancing** (un Application Load Balancer) |
| *Tour à tour* / *Moins de commandes en cours* | l’algorithme de routage du groupe de cibles (`round_robin`, par défaut, ou `least_outstanding_requests`) |
| Un barista à 2, 3 ou 4 postes, tiré au hasard : autant de boissons à la fois, plus une place d’attente | une instance d’une taille donnée dans une **flotte mixte** de types d’instances |
| Les commandes sur le comptoir d’un barista | les requêtes en cours sur une **cible** |
| L’équipe, avec min / souhaité / max | un **groupe Auto Scaling** |
| « Viser 15 commandes par barista et par minute », en comptant toutes les commandes, refus compris | une politique **target tracking** sur les requêtes par cible (`ALBRequestCountPerTarget`) |
| 🚶 Un barista qui arrive et enfile son tablier | lancement de l’instance et **warm-up** : pas encore de commandes |
| 👋 Un barista qui part après avoir fini son comptoir | scale-in avec **deregistration delay** (draining) |
| 🤒 Un barista malade, écarté après des contrôles échoués, puis remplacé | **health checks** et remplacement |
| 😞 Plus de place en caisse, ⌛ délai dépassé sur l’appli : un client refusé, affiché en taux sur les 30 dernières secondes | une erreur renvoyée au client quand la capacité manque |
| Les commandes du comptoir d’un barista malade passent aux *Commandes à revoir*, et les clients attendent un peu plus | les requêtes en cours sur une instance défaillante : elles échouent, sauf si le travail était gardé là où on peut le rejouer, par exemple dans une file |
| *Commandes à revoir* | une **file SQS** où l’application dépose les commandes en échec |

**La leçon : un répartiteur ne met pas en file.** Dans la [démo SQS](https://ariel-tchougang.github.io/quick-demo-sqs-sns-visuals/?lang=fr), un coup de feu ne fait
qu’allonger la file, et rien n’est perdu. Ici, chaque commande part directement vers un comptoir, et
quand tous les comptoirs sont pleins, le client est refusé. Pendant l’heure de pointe, la politique
appelle plusieurs baristas d’un coup, mais chacun a besoin d’un warm-up : quelques clients sont
refusés avant que la capacité rattrape. Le graphique le montre en direct : la zone de capacité suit
la charge avec retard, et des barres rouges marquent les clients refusés. Puis elle redescend plus
lentement, un barista à la fois.

### Déroulé en 5 minutes

1. **Calme.** Une caisse, deux baristas. Le chef de salle distribue à tour de rôle.
2. **Heure de pointe.** La caisse 2 et l’appli ouvrent. La demande bondit, et comme la politique
   compte toutes les commandes, la capacité souhaitée bondit avec elle, d’un seul coup. De nouveaux
   baristas arrivent… et pendant qu’ils enfilent leur tablier, des clients sont refusés : le taux
   monte vers un quart. *« Voilà pourquoi on fixe un minimum, et pourquoi le warm-up compte. »*
   Rejouez avec Min à 4 : beaucoup moins de refus.
3. **Rattrapage.** Le taux sur les 30 dernières secondes retombe à 0 % : la capacité a rattrapé la
   demande.
4. **Retour au calme.** L’équipe rétrécit d’un barista à la fois, et chacun finit son comptoir avant
   de partir. *« On paie ce qu’on utilise. »*
5. **Un barista tombe malade.** Il reçoit encore des commandes jusqu’à ce que deux contrôles de santé
   échouent. Le chef de salle cesse alors de lui en envoyer, et le groupe lance un remplaçant, avec un
   nouveau numéro. On ne dit pas à un client attablé que sa commande est perdue : les commandes de son
   comptoir passent aux *Commandes à revoir* (🤒), et le responsable les repasse avec ♻️. *« C’est la
   file qui permet de rejouer le travail au lieu de le perdre. »*
6. **Auto Scaling désactivé**, puis heure de pointe : l’équipe reste telle quelle, et les clients
   refusés s’accumulent. C’est le scaling manuel de la démo SQS, sans la file pour absorber le pic.

### Que veut dire « équilibré » ? (3 minutes de plus)

Les baristas n’ont pas tous la même taille : 2, 3 ou 4 postes, tirés au hasard à l’arrivée de
chacun. Lancez une heure de pointe en **tour à tour**, l’algorithme par défaut d’un Application Load
Balancer, et attendez que l’équipe soit au complet. Des clients sont encore refusés, et le panneau
indique combien l’ont été *alors qu’un autre barista avait de la place*. Le graphique le confirme :
la capacité réelle dépasse la demande, et pourtant les barres rouges continuent. Le tour à tour
envoie **le même nombre** de commandes à chacun : les baristas à 2 postes débordent pendant que ceux
à 4 postes ont des postes libres.

Passez en **moins de commandes en cours** : chaque commande va au barista qui en a le moins en cours,
et le compteur des refus cesse de grimper. *« Équilibré ne veut pas dire le même nombre de requêtes
pour tout le monde. Ça veut dire une charge adaptée à chacun. »*

Pour aller plus loin : la politique de scaling a le même angle mort. Sa cible (« 15 commandes par
barista et par minute ») est le bon débit pour un barista moyen, pas pour un petit ni pour un grand.
Pour une flotte mixte, un groupe Auto Scaling peut compter la capacité en unités grâce aux **poids
d’instances** : une grosse instance compte pour plusieurs unités de la capacité souhaitée.

## Quelle fidélité ?

La page simplifie volontairement. Voici ce qu’il faut garder en tête avant de transposer à un vrai
système :

| Dans l’animation | En réalité |
|---|---|
| Comptoirs pleins : le client est refusé tout de suite. | Un load balancer transmet quand même la requête. Une cible saturée ralentit, et le client reçoit une erreur ou un délai dépassé. Un 503 renvoyé directement par le load balancer signifie en général « aucune cible saine ». |
| En *moins de commandes en cours*, le chef de salle écarte les comptoirs pleins, puis choisit le barista qui a le moins de commandes en cours. | Un load balancer ne connaît pas la capacité d’une cible : il compte les requêtes en cours. Une cible saturée, plus lente à répondre, les accumule, et reçoit donc moins de nouvelles requêtes. Un comptoir plein représente ce phénomène ici. |
| En tour à tour, le chef de salle envoie vers un comptoir plein, et le client est refusé tout de suite. | Le round robin ne regarde pas non plus la charge d’une cible ; la cible surchargée ralentit, et ses clients reçoivent des erreurs ou des délais dépassés. |
| Les commandes d’un barista malade attendent au tableau. | Quand une instance tombe, ses requêtes en cours échouent. Elles ne sont sauvées que si le client réessaie (idéalement sur une opération idempotente) ou si le travail était déjà dans une file. |
| *Commandes à revoir* se comporte comme une dead-letter queue. | Un load balancer n’a pas de DLQ. Ici, c’est l’application qui dépose les commandes en échec dans une file SQS, et il n’y a pas de `maxReceiveCount`, puisque personne ne consomme de file en amont. Motif légitime, mais pas une redrive policy. |
| Le scaling réagit en quelques secondes ; un warm-up dure 6 secondes. | Les politiques travaillent sur des métriques CloudWatch agrégées sur une minute ou plus (requêtes par cible, CPU moyen, etc.), et une instance EC2 met une minute ou plus à être prête. |

> [!WARNING]
> Les valeurs à l’écran (temps de préparation, rythme des commandes, warm-up, postes par barista)
> sont choisies pour la lisibilité, pas tirées des quotas AWS. Pour les vraies limites, consultez
> les pages [quotas des Application Load Balancers](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-limits.html)
> et [quotas d’Amazon EC2 Auto Scaling](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-quotas.html).

---

## Sous le capot

```text
quick-demo-elb-asg-visuals/
├── index.html          la page (pas de build, scripts classiques, fonctionne en file://)
├── css/style.css       thèmes clair et sombre
├── js/
│   ├── i18n.js         textes anglais et français
│   ├── autoscaler.js   la politique target tracking (sans DOM)
│   ├── sim-elb.js      la simulation load balancer + Auto Scaling (sans DOM)
│   ├── ui-common.js    utilitaires DOM et animations
│   ├── ui-elb.js       la scène
│   └── app.js          navigation, langue, habillage de la page
├── tests/              tests de la simulation et de la politique de scaling
└── docs/               captures d’écran pour ce README (jour et nuit)
```

La simulation est du JavaScript pur, indépendant de la page : son comportement est testé à part.
Avec Node.js 18 ou plus récent :

```bash
node --test
```

---

## Licence

MIT, voir [LICENSE](./LICENSE).
