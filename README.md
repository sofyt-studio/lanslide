# LANslide

A block battle for up to six players, in the browser. Clear rows, collect the items hidden in
them and use them on your rivals. One link, nothing to install. The game itself is in Spanish and
English, with bots at five levels for when your friends are late.

**Play now: [lanslide.sofyt.mx](https://lanslide.sofyt.mx)** · made by [Sofyt](https://sofyt.mx)

[![A six-player round of LANslide: your field in the middle under a Fog attack, five rivals on the right, your items below](docs/screenshot.jpg)](https://lanslide.sofyt.mx)

## Play on your own network

One person runs the server (needs [Node.js](https://nodejs.org) 20+):

```sh
npm install
npm start
```

The server prints its LAN address, for example `http://192.168.1.20:7777`. Everyone else opens
that address in a browser on Windows, Mac, Linux or a phone. Nobody installs anything.

- **Another port:** `PORT=8080 npm start`
- **Several rooms:** add a room name to the address, as in `http://…:7777/?room=kitchen`. On a
  LAN everyone lands in the same room by default; on a public host each visitor gets a room of
  their own and brings friends in with the invite link.
- **Over the internet:** with the server running, `npm run tunnel` in another terminal (needs
  [cloudflared](https://github.com/cloudflare/cloudflared)). It prints a public
  `https://….trycloudflare.com` address to share. The address lasts while the command stays open
  and changes every time.
- **Container:** `docker build -t lanslide . && docker run -p 7777:7777 lanslide`

## Controls

| Key | Action |
|---|---|
| ← → | Move |
| ↑ or X | Rotate |
| Z or Ctrl | Rotate back |
| ↓ | Soft drop |
| Space | Hard drop |
| 1 … 6, then a letter | Use an item: the player's number, then the item's letter. `4 S` swaps fields with player 4. |
| Same number twice | Fire your oldest item at that player (`4 4`) |
| D | Discard the selected item |
| T or Enter | Chat |
| Esc | Cancel the player you picked |

With the mouse or on a phone: tap the item, then tap a field. Phones get on-screen buttons for
moving, rotating and dropping.

## Rules

- Clearing 2, 3 or 4 rows at once sends 1, 2 or 4 rows of rubble to everyone else.
- Clearing rows plants white item blocks in your own field. Clear the row an item sits in to bank
  it. You can hold up to 18.
- Every player gets their own piece order.
- **Landslide:** after 2.5 minutes rubble starts rising for everyone, faster and faster, so no
  round lasts forever.
- Last player standing wins.

### Items

| Letter | Item | What it does to the player it lands on |
|---|---|---|
| R | Rubble | Adds a row of rubble |
| T | Termites | Eats 10 blocks at random |
| M | Magnet | Pulls every row to one side |
| F | Fog | Hides the field for 10 s |
| U | Turbo | Pieces fall 4× faster for 10 s |
| K | Jam | No rotating for 6 s |
| S | Swap | Trades fields with you |
| C | Sweep | Removes the bottom row |
| D | Drill | Clears the tallest column |
| G | Gravity | Everything falls and the holes close |
| H | Shield | Blocks attacks and rubble for 12 s |

The first seven are attacks. The last four are boosts: use them on yourself with your own number,
or hand one to somebody else.

## Code

```
shared/   game engine and protocol, used by the browser, the server and the bots
server/   HTTP + WebSocket server, rooms, bots
client/   the interface: plain HTML, CSS and ES modules, no build step
test/     npm test
```

Each browser runs its own field and reports it to the server, which relays it and owns the rooms,
the rubble, shields, swaps and the end of the round. That keeps the game responsive on a LAN; it
also means a determined player can cheat, so play with people you like.

## License

MIT. See [LICENSE](LICENSE).

A project by **[Sofyt](https://sofyt.mx)**, a small studio that ships what it builds.
