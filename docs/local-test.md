# Test local avec une HomeBox simulée

Ce test valide le framing QHNP et l’API sans contacter une vraie HomeBox ni une prise. Le profil écoute uniquement sur `127.0.0.1` et utilise une MAC/ID synthétiques. Ne réutilisez jamais ce profil en production.

Prérequis : Docker Engine avec Compose v2 et PowerShell.

Depuis la racine du dépôt :

```powershell
docker compose -f compose.local.yaml up --build -d
docker compose -f compose.local.yaml ps
pwsh -File .\scripts\local-smoke.ps1
docker compose -f compose.local.yaml down
```

Le smoke test simule `CONNECT`, la demande `getalldev`, `KEEP-ALIVE` et deux commandes d’alimentation. Les identifiants sont fictifs. L’API locale du test est publiée uniquement sur `127.0.0.1:8080`.

Si PowerShell bloque l’exécution du fichier, ne modifiez pas la politique globale d’exécution pour ce projet ; lancez-le depuis une session temporaire autorisée ou adaptez les consignes à votre environnement.

Ce profil ne teste ni CoreDNS, ni TLS/mTLS, ni le firmware réel. Pour la validation avec une HomeBox, utilisez un réseau isolé et suivez le déploiement documenté. N’utilisez pas les profils LAN spécifiques à un poste personnel qui ne sont pas publiés dans ce dépôt.
