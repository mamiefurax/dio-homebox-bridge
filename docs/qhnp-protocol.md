# Ce que nous savons du protocole QHNP

Cette implémentation vient d’une analyse empirique d’un firmware DiO 2.4.3 et de captures TCP sur le port 2408. Ce document décrit uniquement les éléments corroborés par les chaînes du firmware, les trames observées et les essais sur la HomeBox. Ce n’est pas une spécification complète du protocole d’origine.

## Recherche dans Ghidra

Le firmware a été chargé et désassemblé dans Ghidra en architecture MIPS. Les chaînes de protocole et leurs références ont fourni des points d’entrée plus solides que les noms automatiques de fonctions. L’export contenait notamment les noms `CONNECT`, `KEEP-ALIVE`, `API-REQUEST`, `API-RESPONSE`, `QUERY`, `ANSWER`, `OK` et `ERROR`, ainsi que les en-têtes `Message-ID`, `X-Token` et `Content-Length`.

Une chaîne indiquant un message de la forme `QHNP/1.0 %s` ne prouve pas à elle seule toute la grammaire. Nous avons suivi ses références, examiné les valeurs passées aux fonctions MIPS, puis comparé les hypothèses aux données de Wireshark. Une adresse qui avait des références entrantes mais ne formait pas du code MIPS cohérent n’a pas été déclarée arbitrairement « parseur QHNP » : les exports peuvent mêler code, tables et données.

## Analyse avec Wireshark

Filtres utiles :

```text
tcp.port == 2408
tcp.port == 2408 && tcp.len > 0
tcp.stream eq <numero-du-flux>
```

`Follow → TCP Stream` rassemble les deux sens du flux ; la vue hexadécimale permet de vérifier les octets et les CRLF. Un ACK TCP n’est pas une réponse QHNP. Une sonde TCP Keep-Alive est également différente du message applicatif `QHNP/1.0 KEEP-ALIVE`. Les messages applicatifs observés revenaient environ toutes les 25 secondes.

TCP est un flux d’octets : une lecture ou un paquet ne correspond pas nécessairement à une trame complète. Le parseur accumule donc les octets jusqu’à obtenir les en-têtes et le nombre d’octets de corps annoncé par `Content-Length`.

## Forme observée

Exemple illustratif, sans valeur réelle :

```text
QHNP/1.0 API-REQUEST\r\n
Message-ID: <id-de-session>\r\n
X-Token: <valeur-de-session>\r\n
Content-Length: 24\r\n
\r\n
do=getalldev&level=front
```

La requête d’inventaire testée était `do=getalldev&level=front`, sans CRLF ajouté au corps. Les requêtes d’alimentation utilisent `do=sendcmd&devid=...&cmd=1|2&level=front`.

La réponse d’inventaire observée est un JSON dont `data.devices` contient une chaîne `RAW$` : un schéma de colonnes suivi des appareils. Les caractères de certains noms sont encodés en UTF-8 dans le corps.

## Limites de l’observation

- Les essais ont été faits avec une version matérielle/logicielle précise ; le comportement peut varier.
- L’égalité entre `Message-ID` et `X-Token` a été acceptée dans ces essais. Rien ne montre que cette valeur soit une signature ou une clé cryptographique.
- Ni l’authenticité cryptographique ni la confidentialité de QHNP ne sont établies. La connexion est en clair.
- Les données originales du firmware, les exports HTML Ghidra et les pcap ne sont pas inclus dans le dépôt afin de ne pas redistribuer de fichiers propriétaires ou des identifiants personnels.
