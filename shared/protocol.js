// Wire protocol. Every message is a JSON object with a `t` field (its type).
// Human players speak it over a WebSocket at /ws; bots speak it in-process with the same objects.
//
// Players are identified by `id` (a short string, unique in the room). Each also has a `slot`
// (1..6), which is the number key rivals press to target them.
//
// ── Client → server ─────────────────────────────────────────────────────────────────────────────
//   { t:'join', name, room }        first message. room is a short room name; default 'party'.
//   { t:'chat', text }
//   { t:'settings', patch }         host, lobby only. patch = subset of DEFAULT_SETTINGS.
//   { t:'addBot', level }           host, lobby only. level 1 (sleepy) .. 5 (ruthless).
//   { t:'kick', id }                host. Removes a bot or a player.
//   { t:'start' }                   host, lobby only.
//   { t:'stop' }                    host. Ends the round with no winner.
//   Round messages (the five below) also carry r: the `round` number from 'start'. The server
//   drops any whose r is not the current round.
//   { t:'field', f, g }             your whole field, as a ROWS*COLS character string. g is your
//                                   field generation: 0 at the start, then whatever the last swap
//                                   told you. The server drops fields with an old g.
//   { t:'piece', p }                your piece in play: [type, rot, x, y], or null. Cosmetic.
//   { t:'lines', n }                you cleared n rows with one piece.
//   { t:'item', code, target }      you used the item `code` on player id `target` (may be you).
//   { t:'dead' }                    your stack reached the top.
//
// ── Server → client ─────────────────────────────────────────────────────────────────────────────
//   { t:'welcome', id }             answer to 'join'. A 'room' message always follows.
//   { t:'room', room }              the room changed. room = {
//                                     name, state: 'lobby' | 'playing', hostId, settings,
//                                     players: [{ id, slot, name, bot, level, alive, wins }] }
//                                   level is the bot level (0 for humans). alive is only
//                                   meaningful while playing; people who join mid-round watch.
//   { t:'chat', id, name, text }
//   { t:'sys', key, params }        a system notice, as a translation key. Keys:
//                                     'joined' {name}, 'left' {name}, 'host' {name},
//                                     'stopped' {name}, 'pressure' {} (the landslide began)
//   { t:'start', round, seed, settings, startsIn }   a round begins in startsIn ms. Build a Game with
//                                   { seed, salt: your slot, settings } and start() it then.
//                                   Each slot gets its own piece order from that seed.
//   { t:'field', id, f }            someone else's field.
//   { t:'piece', id, p }            someone else's piece in play.
//   { t:'lines', id, n, sent }      someone cleared n rows; `sent` garbage rows went to the others.
//   { t:'garbage', from, n }        to you only: add n garbage rows.
//   { t:'item', from, target, code, blocked, f, g }
//                                   to everyone. If you are `target` and it is not `blocked`,
//                                   apply it. `f` is only present on a swap, and only for the two
//                                   players involved: the field you must take, with g, your
//                                   new field generation.
//   { t:'dead', id, place }         someone is out. place = finishing position (1 = winner).
//   { t:'over', winner, ranking }   round over. winner = id or null; ranking = ids, best first.
//                                   A 'room' message with state 'lobby' follows.
//   { t:'error', key }              'full' | 'badName' | 'notHost' | 'busy'
//
// Rules the server owns:
//   - Garbage: on 'lines' with n >= 2, garbageFor(n) rows go to every other living player.
//   - Shield: when item 'h' lands on a player, the server shields them for its duration. Attack
//     items and garbage aimed at a shielded player are dropped (items are still broadcast, with
//     blocked: true). Boost items always land.
//   - Swap: the server attaches the last field it has from each side. A swap on yourself does
//     nothing.
//   - Landslide: PRESSURE_AFTER_MS into a round of 2+ players, every living player starts getting
//     one garbage row (from: null) at a shrinking interval, shields or not, so rounds always end.
//   - A round ends when one player is left (or none, if it started with a single player).

export const DEFAULT_ROOM = 'party';
export const NAME_MAX = 16;
export const CHAT_MAX = 200;
export const BOT_LEVELS = [1, 2, 3, 4, 5];
export const WS_PATH = '/ws';

export function cleanName(name) {
  if (typeof name !== 'string') return '';
  return name.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, NAME_MAX);
}

export function cleanRoom(room) {
  if (typeof room !== 'string') return DEFAULT_ROOM;
  const r = room.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24);
  return r || DEFAULT_ROOM;
}
