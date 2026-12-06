# DiO HomeBox Bridge

Projet communautaire pour conserver le contrôle à distance d’une DiO HomeBox lorsque le service cloud d’origine n’est plus disponible. Le dépôt fournit un broker QHNP, un résolveur DNS ciblé, un frontal HTTPS mTLS, un gestionnaire AWS Lambda pour Alexa et un profil de test local.

> **À lire avant de commencer :** QHNP n’est pas chiffré. L’allowlist IP et la vérification de l’en-tête MAC réduisent l’exposition mais ne remplacent pas une authentification cryptographique. Ce projet ne chiffre pas la connexion HomeBox–broker. N’ouvrez jamais `api.cgi` ou le port HTTP interne du broker directement sur Internet. Consultez [le modèle de sécurité](docs/security.md) avant tout déploiement.

Ce logiciel indépendant n’est ni affilié à DiO, Chacon, VEOM, Amazon ni Oracle, ni approuvé par ces entreprises. Il a été testé sur une HomeBox DiO 1208A avec firmware 2.4.3 ; d’autres modèles ou versions peuvent se comporter différemment.

## Architecture

```text
HomeBox ── TCP QHNP/2408 en clair ──► broker auto-hébergé
   │                                      ▲
   └─ DNS ciblé : getdio.me ─► CoreDNS   │ API HTTP privée
                                          │
Alexa ─► AWS Lambda ── HTTPS + mTLS ─► Caddy
```

CoreDNS répond aux requêtes `getdio.me` et `connect.getdio.me` pour la HomeBox, puis relaie les autres noms vers Cloudflare en DNS-over-TLS. Le broker conserve la session TCP sortante de la box. Caddy n’expose que les routes HTTP du broker et exige un certificat client. Le port HTTP interne n’est pas publié.

## Parcours conseillé

1. [Essayer le broker localement avec une HomeBox simulée](docs/local-test.md).
2. Lire [le fonctionnement de QHNP](docs/qhnp-protocol.md) et [l’architecture](docs/architecture.md).
3. Évaluer les risques avec [le modèle de sécurité](docs/security.md).
4. Suivre le [déploiement sur OCI](docs/deploy-oci.md) et le [raccordement de la Lambda Alexa](docs/alexa-lambda.md).
5. Pour proposer une amélioration, lire [CONTRIBUTING.md](CONTRIBUTING.md).

## Contenu

- `broker/` : listener TCP QHNP et API HTTP interne en Node.js.
- `dns/` : CoreDNS, réponses DNS ciblées et relais DNS-over-TLS.
- `https/` : Caddy avec authentification TLS mutuelle obligatoire.
- `lambda/` : code source de la fonction AWS Lambda pour Alexa Smart Home.
- `scripts/local-smoke.ps1` et `compose.local.yaml` : test sans HomeBox réelle, avec des identifiants synthétiques.
- `docs/` : protocole observé, sécurité, test local, architecture et déploiement.

Le firmware, les exports Ghidra, les captures réseau, les identifiants d’appareils et les clés privées ne sont pas distribués. Les exemples utilisent des valeurs fictives.

## API interne

L’API est destinée à la Lambda et doit rester accessible uniquement à travers Caddy avec mTLS :

| Méthode et route | Fonction |
| --- | --- |
| `GET /health` | État de la session QHNP |
| `GET /devices` | Dernier inventaire reçu de la HomeBox |
| `POST /device/power` | Envoi d’une commande marche/arrêt |

Exemple de corps de commande, à utiliser seulement dans un environnement protégé :

```json
{"deviceId":"<identifiant-de-ton-appareil>","state":"off"}
```

La valeur `state` est `on` ou `off`. Le broker traduit la demande en `sendcmd` QHNP et attend la réponse de la box.

## Licence

Le code de ce dépôt est publié sous licence MIT. Cette licence ne s’étend pas aux marques, firmwares ou services DiO/Chacon, ni aux logiciels tiers référencés.

