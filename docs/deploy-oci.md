# Déploiement OCI

Ce guide décrit un déploiement individuel sur une VM Linux disposant d’une IPv4 publique. Les commandes de pare-feu dépendent de la distribution ; les règles OCI et le pare-feu système doivent tous deux être configurés.

## 1. Prérequis réseau

- Une VM à jour, Docker Engine et Docker Compose v2.
- Une IPv4 publique de VM stable.
- Une IPv4 publique domestique stable et dédiée. Une adresse dynamique casse l’allowlist lors de son changement ; un CGNAT peut rendre l’allowlist non spécifique. Cette version ne met pas automatiquement à jour les règles OCI.
- Un nom DNS contrôlé pour l’API HTTPS, par exemple `api.example.net`, avec un enregistrement A vers la VM.
- La possibilité de faire utiliser à la HomeBox le résolveur DNS CoreDNS, directement ou via le DNS distribué par le routeur.

Le service de remplacement ne modifie pas les DNS publics de DiO. La HomeBox doit interroger le résolveur configuré dans ce projet pour obtenir l’adresse de remplacement.

## 2. Règles d’entrée

Configurez l’OCI NSG/Security List et le pare-feu de l’OS. Les règles OCI s’additionnent : vérifiez toutes celles qui sont attachées à la VNIC.

| Port | Protocole | Source recommandée |
| --- | --- | --- |
| 22 | TCP | IP d’administration seulement |
| 2408 | TCP | IPv4 publique de la maison `/32` seulement |
| 53 | UDP et TCP | IPv4 publique de la maison `/32` seulement |
| 443 | TCP | IP egress Lambda si fixe ; sinon ouvert à Internet avec mTLS obligatoire dans Caddy |

N’exposez jamais 8080. Ne publiez pas 80, sauf si vous l’utilisez temporairement pour une méthode de validation ACME que vous comprenez. Le serveur DNS n’est pas un résolveur public ; les ACL CoreDNS sont une défense supplémentaire, pas un remplacement du firewall.

La VM a besoin d’une sortie TCP/853 vers Cloudflare pour le DNS-over-TLS. Le broker et Caddy n’ont pas besoin d’être joignables en entrée sur d’autres ports.

## 3. Certificats séparés

Créez deux autorités privées distinctes sur une machine d’administration protégée. Ne copiez jamais leurs clés privées CA sur la VM, dans Lambda, ni dans Git. Exemple d’atelier OpenSSL sous Bash :

```sh
umask 077
mkdir -p dio-certs
cd dio-certs

# CA dont le certificat public sera donné à la Lambda pour vérifier le serveur.
openssl genrsa -out server-ca.key 3072
openssl req -x509 -new -sha256 -days 3650 -key server-ca.key \
  -out server-ca.crt -subj "/CN=DiO Bridge Server CA" \
  -addext "basicConstraints=critical,CA:TRUE" \
  -addext "keyUsage=critical,keyCertSign,cRLSign"

# Certificat serveur : le SAN doit correspondre exactement à API_DOMAIN.
openssl genrsa -out server.key 2048
openssl req -new -key server.key -out server.csr \
  -subj "/CN=api.example.net"
cat > server.ext <<'EOF'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:api.example.net
EOF
openssl x509 -req -in server.csr -CA server-ca.crt -CAkey server-ca.key \
  -CAcreateserial -out server.crt -days 365 -sha256 -extfile server.ext

# CA distincte que Caddy utilise pour valider le certificat de la Lambda.
openssl genrsa -out lambda-client-ca.key 3072
openssl req -x509 -new -sha256 -days 3650 -key lambda-client-ca.key \
  -out lambda-client-ca.crt -subj "/CN=DiO Bridge Lambda Client CA" \
  -addext "basicConstraints=critical,CA:TRUE" \
  -addext "keyUsage=critical,keyCertSign,cRLSign"

openssl genrsa -out lambda-client.key 2048
openssl req -new -key lambda-client.key -out lambda-client.csr \
  -subj "/CN=dio-homebox-lambda"
cat > lambda-client.ext <<'EOF'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=clientAuth
EOF
openssl x509 -req -in lambda-client.csr -CA lambda-client-ca.crt \
  -CAkey lambda-client-ca.key -CAcreateserial -out lambda-client.crt \
  -days 365 -sha256 -extfile lambda-client.ext
```

Remplacez `api.example.net` dans `server.ext`, `-subj` et `.env` par votre vrai nom. Contrôlez le certificat avant installation :

```sh
openssl verify -CAfile server-ca.crt -purpose sslserver server.crt
openssl verify -CAfile lambda-client-ca.crt -purpose sslclient lambda-client.crt
openssl x509 -in server.crt -noout -subject -ext subjectAltName
```

Copiez sur la VM uniquement `server.crt`, `server.key` et `lambda-client-ca.crt`. Dans SSM `SecureString`, stockez pour Lambda `lambda-client.crt`, `lambda-client.key`, `server-ca.crt` et un jeton Alexa aléatoire propre à cette installation. La clé `lambda-client.key` est sans phrase secrète afin que Node puisse l’utiliser ; protégez-la strictement dans SSM, IAM et vos sauvegardes. Les clés des deux CA restent hors ligne. Renouvelez les certificats avant leur expiration et répétez la signature avec la CA correspondante.

Pour un essai à courte durée de vie sans nom DNS propre, un nom de type `IP.sslip.io` peut fonctionner si son enregistrement et le SAN du certificat correspondent. Ce service DNS tiers n’est pas une dépendance recommandée à long terme.

## 4. Configurer les fichiers

Clonez le dépôt sur la VM, puis :

```sh
cp .env.example .env
chmod 600 .env
mkdir -m 700 secrets
```

Renseignez `.env` avec les adresses réelles, le nom DNS de l’API, la MAC de la HomeBox et les chemins des trois fichiers installés dans `secrets/`. Ce fichier est ignoré par Git. Ne copiez pas le `.env` dans un ticket ou une capture.

La MAC attendue se lit dans l’en-tête `MAC` du `CONNECT` QHNP. Elle reste une vérification déclarative : le champ n’est pas signé par la HomeBox.

Vérifiez que le nom public de l’API résout vers la VM, que le SAN serveur correspond au nom et que les certificats client sont signés par la CA montée dans Caddy.

## 5. Démarrer et vérifier

```sh
docker compose config --quiet
docker compose build --pull
docker compose up -d
docker compose ps
docker compose logs --tail=80
```

Ne partagez pas les logs bruts. Vérifiez la résolution DNS depuis la maison :

```sh
dig @<IP-PUBLIQUE-VM> getdio.me A
dig @<IP-PUBLIQUE-VM> connect.getdio.me A
dig @<IP-PUBLIQUE-VM> example.org A
```

Les deux noms DiO doivent répondre avec l’IPv4 publique de la VM ; les noms ordinaires doivent être relayés. Les requêtes AAAA pour les deux noms DiO renvoient NOERROR sans adresse, afin de ne pas contourner l’override par IPv6.

Validez le mTLS depuis une machine d’administration protégée :

```sh
curl --cacert server-ca.crt --cert lambda-client.crt --key lambda-client.key \
  https://api.example.net/health
```

La réponse attendue ressemble à `{"connected":false}` avant la connexion de la HomeBox et devient `true` après un `CONNECT` accepté. Si le test sans certificat client réussit, arrêtez le déploiement et corrigez la configuration mTLS.

Configurez ensuite la HomeBox/le DNS de la maison pour résoudre ses noms cloud via CoreDNS. Une fois la box connectée, `/devices` doit renvoyer l’inventaire. Ne transférez pas le port 2408 de la box vers Internet ; c’est le broker qui reçoit la connexion sortante de la box.

## 6. Dépannage et rotation

- `CONNECT refused`: vérifier l’IPv4 source, la règle OCI/OS et la MAC attendue.
- DNS expiré: vérifier port 53 UDP **et** TCP, ACL CoreDNS, l’adresse publique domestique et que la HomeBox interroge bien ce résolveur.
- échec TLS: vérifier le nom d’hôte/SNI, le SAN du certificat, la CA, l’heure système, les permissions et la chaîne mTLS.
- `HomeBox disconnected`: vérifier les keep-alive QHNP et le fait qu’une seule session soit active.
- IPv4 domestique changée: mettre à jour `.env`, les ACL/firewall OCI et OS, puis recréer les services. Le projet n’automatise pas cette mise à jour.

Pour renouveler : créer de nouveaux certificats, remplacer les fichiers/paramètres, vérifier les chaînes, redémarrer les services concernés, valider mTLS et supprimer les anciennes clés de façon sûre. Ne mettez jamais les certificats privés dans un commit Git.
