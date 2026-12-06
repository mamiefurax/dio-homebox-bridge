# Architecture et cycle d’une commande

## Composants

```text
                 Internet
                    │
HomeBox ── TCP/2408 QHNP en clair ──► Node.js broker ◄── HTTP privé ── Caddy
   │                                        │                             ▲
   └── DNS/53 vers CoreDNS ─────────────────┘                             │
                                                                          │ HTTPS/443
Alexa ◄──► AWS Lambda ── mTLS ───────────────────────────────────────────┘
```

- **HomeBox** ouvre une connexion TCP sortante vers l’adresse configurée dans son service cloud. Le DNS de la HomeBox doit résoudre `getdio.me` et `connect.getdio.me` vers l’adresse publique du broker.
- **CoreDNS** ne sert que les requêtes provenant de l’IPv4 publique autorisée. Il renvoie l’adresse du broker pour ces deux noms et relaie les autres recherches vers des résolveurs publics avec DNS-over-TLS.
- **Broker** accepte une session à la fois, applique une allowlist d’adresses IP, vérifie la MAC annoncée lors de `CONNECT`, puis conserve la socket pour les requêtes ultérieures.
- **Caddy** termine TLS sur le port public 443. Il exige un certificat client signé par l’autorité configurée et relaie les requêtes vers l’API privée du broker.
- **Lambda** récupère les certificats mTLS et le jeton Alexa dans AWS Systems Manager Parameter Store (paramètres SecureString), puis appelle l’API du broker.

## Flux d’inventaire

1. La HomeBox envoie `QHNP/1.0 CONNECT` avec ses en-têtes.
2. Le broker refuse la socket si l’adresse source n’est pas autorisée, si la MAC n’est pas celle configurée ou si le `Message-ID` est absent/invalide.
3. Le broker répond `QHNP/1.0 OK`, puis envoie `do=getalldev&level=front` dans un `API-REQUEST`.
4. La HomeBox renvoie un `API-RESPONSE`; le broker conserve l’inventaire pour `GET /devices`.
5. Alexa Discovery transforme les lignes `RAW$` de DiO en endpoints Alexa.

## Flux marche/arrêt

1. Alexa envoie une directive à la Lambda.
2. La Lambda valide le jeton associé à l’installation et vérifie l’API broker avec mTLS.
3. Elle appelle `POST /device/power` avec un identifiant d’appareil et `state: on|off`.
4. Le broker sérialise la commande sur la session HomeBox avec `do=sendcmd&devid=...&cmd=1|2&level=front`.
5. `cmd=1` correspond à marche et `cmd=2` à arrêt dans les essais réalisés. La réponse de la HomeBox est renvoyée à la Lambda.

Le broker ne maintient qu’une session et une commande en attente. Il n’est pas conçu comme un service multi-foyers partagé.
