# game-base

Archivos que la app descarga e inyecta en el juego (`index.html`, `fixes.js`,
`fixes.css`, `keymaster2.js`, `regex.json`). La app lee `manifest.json` desde la
rama `main` de este repositorio:

```
https://raw.githubusercontent.com/Diego-munoz-hormazabal/emulador_game/main/game-base/manifest.json
```

Origen: [zenoxs/lindo-game-base](https://github.com/zenoxs/lindo-game-base)
(rama `popup`, commit `0327e69`), GPL-3.0 (ver `LICENSE`). Se quitaron el chequeo
oculto que contactaba a lindo-app.com y los popups promocionales.

## Cómo publicar un cambio

1. Edita el archivo en esta carpeta.
2. Sube su `version` en `manifest.json` (la app solo vuelve a descargar los
   archivos cuya versión cambió).
3. Haz commit y push a `main`. Los clientes lo descargan en el próximo inicio.
