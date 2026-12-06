# Raccorder une skill Alexa privée

Ce dépôt fournit le handler de la Lambda, pas une skill hébergée en commun. Chaque personne doit créer et déployer sa propre fonction et sa propre skill dans ses comptes Amazon/AWS. Le code actuel vise une seule installation domestique.

## Lambda

- Runtime recommandé au moment de la rédaction : `nodejs26.x`, qui fournit Node.js et l’AWS SDK for JavaScript v3. Les runtimes changent ; vérifiez toujours la liste officielle AWS avant un nouveau déploiement.
- Handler : `index.handler` après avoir placé `lambda/index.mjs` à la racine de l’archive de déploiement sous le nom `index.mjs`.
- Variable `BROKER_BASE_URL` : URL HTTPS, par exemple `https://api.example.net`.
- Paramètres optionnels : `SSM_REGION`, `BROKER_TIMEOUT_MS`, `BROKER_CLIENT_CERT_PARAMETER`, `BROKER_CLIENT_KEY_PARAMETER`, `BROKER_SERVER_CA_PARAMETER`, `ALEXA_TOKEN_PARAMETER`.
- Le code utilise le SDK SSM v3 du runtime Lambda. AWS recommande d’inclure les dépendances contrôlées dans le paquet quand une version stable doit être garantie ; voir les liens AWS ci-dessous.

Le jeton attendu pour l’installation est lu dans un paramètre `SecureString` (par défaut `/dio-homebox/alexa/token`). Les trois autres paramètres, aussi `SecureString`, contiennent le certificat client PEM, sa clé privée PEM et le certificat CA serveur PEM. Créez des jetons aléatoires propres à votre installation ; ne reprenez jamais une valeur trouvée dans une capture ou un dépôt.

Le rôle IAM doit autoriser `ssm:GetParameter` uniquement sur ces quatre paramètres. Si vous utilisez une clé KMS gérée par vous, ajoutez uniquement le droit `kms:Decrypt` nécessaire sur cette clé. Ne donnez pas `ssm:GetParametersByPath` sur tout le compte.

Exemple de fragment de policy (remplacez les champs entre chevrons) :

```json
{
  "Effect": "Allow",
  "Action": "ssm:GetParameter",
  "Resource": [
    "arn:aws:ssm:<region>:<account-id>:parameter/dio-homebox/mtls/client-cert",
    "arn:aws:ssm:<region>:<account-id>:parameter/dio-homebox/mtls/client-key",
    "arn:aws:ssm:<region>:<account-id>:parameter/dio-homebox/mtls/server-ca",
    "arn:aws:ssm:<region>:<account-id>:parameter/dio-homebox/alexa/token"
  ]
}
```

Ne collez jamais le contenu des certificats/jetons dans les journaux ou dans le dépôt. La Lambda renvoie des erreurs Alexa génériques afin de ne pas exposer les détails internes.

## Skill et modèle d’identité

Configurez votre skill Smart Home privée pour invoquer cette Lambda et fournir le bearer token que vous avez enregistré dans SSM. Le code appelle `Alexa.Authorization` et compare les autres directives au jeton configuré. Ce contrôle fixe convient au déploiement privé décrit ici, pas à une skill publique utilisée par plusieurs foyers. Pour plusieurs utilisateurs, il faut une vraie intégration OAuth/account linking, un jeton par utilisateur, une association entre chaque jeton et sa HomeBox, et une isolation des sessions/commandes.

## Contrôle mTLS indépendant

Depuis une machine protégée, vérifiez l’API avec le certificat client et l’autorité qui a signé le certificat serveur :

```sh
curl --cacert server-ca.crt --cert lambda-client.crt --key lambda-client.key \
  https://api.example.net/health
```

Ne publiez jamais ces fichiers. Pour la génération et le rangement, suivre [le guide OCI](deploy-oci.md).

## Références AWS

- [Runtimes AWS Lambda](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtimes.html)
- [Paquets Node.js et dépendances Lambda](https://docs.aws.amazon.com/lambda/latest/dg/nodejs-package.html)
- [Recommandations AWS pour l’AWS SDK dans Node.js Lambda](https://docs.aws.amazon.com/lambda/latest/dg/nodejs-handler.html#nodejs-handler-sdk)
