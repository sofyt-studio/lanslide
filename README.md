# LANslide

Batalla de bloques para LAN parties, en el navegador. Hasta 6 jugadores por sala, ítems para
fastidiar a tus rivales, bots de 5 niveles, español e inglés.

*A block battle for LAN parties, in the browser. Up to 6 players per room, items to mess with your
rivals, bots at 5 levels, Spanish and English.*

**Juega ya / Play now: [lanslide.sofyt.mx](https://lanslide.sofyt.mx)** · hecho por / made by [Sofyt](https://sofyt.mx)

## Jugar en tu red / Play on your own network

Una sola persona levanta el servidor (necesita [Node.js](https://nodejs.org) 20+):

*One person runs the server (needs Node.js 20+):*

```sh
npm install
npm start
```

El servidor imprime la dirección de la red local (por ejemplo `http://192.168.1.20:7777`). Todos
los demás solo abren esa dirección en su navegador: Windows, Mac, Linux, lo que sea. Nadie instala
nada.

*The server prints its LAN address. Everyone else just opens it in a browser. Nobody installs
anything.*

- Otro puerto / another port: `PORT=8080 npm start`
- Por internet / over the internet: con el servidor corriendo, `npm run tunnel` en otra terminal
  (necesita `brew install cloudflared`). Imprime una dirección `https://….trycloudflare.com` para
  compartir; vale mientras el comando siga abierto y cambia cada vez.
  *With the server running, `npm run tunnel` prints a public address to share; it lasts while the
  command stays open and changes every time.*
- Varias salas / several rooms: `http://…:7777/?room=cocina`
- Contenedor / container: `docker build -t lanslide . && docker run -p 7777:7777 lanslide`

## Controles / Controls

| Tecla / Key | |
|---|---|
| ← → | Mover / Move |
| ↑ (o X) | Girar / Rotate |
| Z (o Ctrl) | Girar al revés / Rotate back |
| ↓ | Bajar / Soft drop |
| Espacio / Space | Soltar / Hard drop |
| 1 … 6 + letra | Número del jugador y luego la letra del ítem: `4 S` = Trueque al 4 / *Player number, then the item letter: `4 S` = Swap on player 4* |
| 4 4 | El mismo número dos veces lanza tu ítem más viejo / *Same number twice fires your oldest item* |
| D | Tirar el ítem / Discard the item |
| T | Chat |

Con el ratón: clic en el ítem y clic en el campo del rival.
*With the mouse: click the item, then a rival's field.*

## Reglas / Rules

- Borrar 2, 3 o 4 filas de un golpe manda 1, 2 o 4 filas de escombro a todos los demás.
- Al borrar filas aparecen bloques blancos (ítems) en tu campo. Borra la fila donde están para
  guardarlos. Cada ítem tiene su letra.
- Cada jugador recibe su propio orden de piezas.
- Ataques: Escombro, Termitas, Imán, Niebla, Turbo, Traba, Trueque.
  Ayudas: Barrido, Taladro, Gravedad, Escudo.
- El **derrumbe**: a los 2.5 minutos empieza a subir escombro para todos, cada vez más rápido.
- Gana quien quede en pie.

## Código / Code

```
shared/   motor del juego y protocolo (lo usan navegador, servidor y bots)
server/   servidor HTTP + WebSocket, salas, bots
client/   la interfaz (sin build: HTML, CSS y módulos ES)
test/     npm test
```

## Licencia / License

MIT — ver / see [LICENSE](LICENSE).

Un proyecto de **[Sofyt](https://sofyt.mx)**, un estudio pequeño que publica lo que construye.
*A project by [Sofyt](https://sofyt.mx), a small studio that ships what it builds.*
