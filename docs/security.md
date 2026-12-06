# Modèle de sécurité

## Objectif

Réduire l’exposition de la HomeBox en gardant son interface HTTP locale (`api.cgi`) sur le LAN et en la faisant initier une connexion vers le broker. L’accès depuis Alexa passe ensuite par une API HTTPS exigeant un certificat client.

Cela réduit la surface directement joignable, mais ne rend pas QHNP sûr ou chiffré. Le protocole QHNP entre la HomeBox et le broker est en clair. Un attaquant capable d’observer ou modifier ce chemin TCP peut potentiellement lire ou injecter des données. Cette solution n’est adaptée qu’à une personne qui accepte explicitement ce risque résiduel.

## Contrôles inclus

- `QHNP_ALLOWED_CIDRS` doit être configuré ; sans allowlist valide le broker refuse de démarrer.
- OCI NSG et pare-feu système limitent TCP/2408 et UDP/TCP/53 à l’adresse publique de la connexion domestique.
- CoreDNS a une ACL et ne doit jamais devenir un résolveur DNS ouvert.
- Le broker vérifie la MAC annoncée dans `CONNECT`, puis vérifie la cohérence du `Message-ID` des messages de session.
- Le port HTTP du broker n’est pas publié par Compose ; seul Caddy y accède sur le réseau Docker.
- Caddy exige un certificat client mTLS. Le certificat serveur est validé par la Lambda avec une autorité de confiance configurée.
- Les certificats et le jeton Alexa sont stockés comme paramètres AWS SSM `SecureString`. Le rôle IAM Lambda n’obtient que `ssm:GetParameter` sur les paramètres de cette installation.
- Les conteneurs tournent sans privilèges, avec capacités supprimées, système de fichiers en lecture seule et limites de ressources.

## Ce que ces contrôles ne font pas

- Une adresse IP n’est pas une identité durable : elle peut changer ou être partagée via CGNAT.
- La MAC et le `Message-ID` sont transmis par la HomeBox en clair et ne sont pas des preuves cryptographiques ; ils peuvent être observés ou usurpés par un attaquant déjà sur le chemin.
- mTLS protège l’accès HTTPS Lambda → Caddy. Il ne chiffre ni n’authentifie cryptographiquement le flux QHNP HomeBox → broker.
- Un administrateur ayant accès à la VM, aux règles réseau ou aux certificats peut contourner ces protections.
- Cette version est conçue pour une seule installation privée. Le contrôle par un jeton Alexa stocké dans SSM n’est pas un système OAuth multi-utilisateur. Ne publiez pas une skill mutualisée avec un jeton partagé.

## Règles opérationnelles

1. Ne transférez pas TCP/80, TCP/8080 ou `api.cgi` depuis Internet vers la HomeBox.
2. N’ouvrez pas 2408 ou DNS à `0.0.0.0/0`; les exemples de documentation ne sont pas des règles de production.
3. Ouvrez 443 seulement si nécessaire ; mTLS doit rester activé même si une règle réseau est ajoutée.
4. N’ajoutez jamais `.env`, `secrets/`, clés, certificats clients, tokens, logs bruts, pcap ou identifiants d’appareils à Git.
5. Renouvelez les certificats avant expiration et révoquez/remplacez immédiatement un certificat client compromis.
6. Gardez le système OCI à jour et sauvegardez la procédure de récupération, pas les clés privées dans le dépôt.
7. Traitez les journaux comme des données sensibles : ils peuvent inclure des adresses IP de source et les erreurs réseau.

Avant toute utilisation exposée à Internet, faites examiner l’architecture et le code par une personne compétente en sécurité IoT. Le dépôt n’est pas certifié ni audité.
