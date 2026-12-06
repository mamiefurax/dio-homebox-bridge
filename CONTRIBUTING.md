# Contribuer

Les contributions sont bienvenues : corrections de documentation, compatibilité avec d’autres firmwares, amélioration du parseur QHNP ou durcissement de la sécurité.

## Avant de proposer un changement

1. Ouvrez une issue avec le modèle, la version de firmware, le comportement attendu et le résultat observé.
2. N’attachez pas de firmware, d’export Ghidra propriétaire, de pcap brut, de MAC, de numéro de série, de Message-ID, de X-Token, d’identifiant d’appareil ou de journal non expurgé.
3. Pour une question de sécurité, suivez `SECURITY.md` et ne publiez pas d’exploit exploitable dans une issue publique.
4. Gardez les changements limités et expliquez les hypothèses qui viennent de reverse engineering.

## Modifications de protocole

Documentez séparément :

- l’observation directe (trame ou résultat de test) ;
- l’interprétation du code/firmware ;
- l’inférence ou l’hypothèse ;
- le modèle et la version testés.

Une chaîne repérée dans Ghidra ne prouve pas à elle seule qu’une branche du firmware l’utilise. Un segment TCP n’est pas nécessairement une trame complète. Ne transformez pas une hypothèse non vérifiée en contrat universel.

## Vérification locale

Exécutez le profil synthétique documenté dans `docs/local-test.md` et décrivez les vérifications faites. Ne testez pas sur des équipements ou réseaux qui ne vous appartiennent pas. Ne rendez jamais publique une API HTTP sans authentification.

## Style

- Node.js ESM, dépendances minimales.
- Pas de secret, adresse réelle ou identifiant personnel en dur.
- Les erreurs et logs ne doivent jamais imprimer token, MAC, numéro de série, corps d’API ou clé.
- Conservez les limites de taille, les délais et la validation stricte des entrées.
- Toute modification d’authentification, de firewall, de TLS ou de session QHNP doit inclure son modèle de menace et sa conséquence opérationnelle.
